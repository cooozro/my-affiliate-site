#!/usr/bin/env bash
# =============================================================================
# AI Pick & Report (aipick.shop) — Hetzner VPS 무중단 배포 스크립트
#
#   git fetch origin main → 바뀐 커밋 확인 → 빌드(standalone) → 릴리스 원자 교체
#   → aipick-web.service 재시작 → 헬스체크(실패 시 이전 릴리스로 자동 롤백)
#
# 실행:
#   sudo /usr/local/sbin/aipick-deploy            # timer가 2분마다 호출 (aipick-autodeploy.timer)
#   sudo bash ops/vps/deploy-aipick.sh            # 수동 1회
#   sudo AIPICK_FORCE=1 /usr/local/sbin/aipick-deploy   # 같은 커밋이어도 강제 재빌드
#
# 동작 규칙
#   · content/posts·public·app·lib·components·scripts·messages·next.config.js·
#     package*.json 이 바뀐 커밋만 빌드한다. data/automation/state.json 전용 커밋
#     (publish-slot이 15분마다 쓰는 카운터 등)·docs·.github 전용 커밋은 건너뛴다.
#   · 가용 RAM이 AIPICK_MIN_AVAIL_MB(기본 1300MB) 미만이면 빌드를 다음 주기로 미룬다(exit 75).
#   · 빌드 실패·헬스체크 실패는 이전 릴리스로 되돌리고, 같은 실패 커밋은 자동 재시도하지 않는다
#     (state/failed.sha — 새 커밋이 올라오면 다시 시도, 수동 재시도는 AIPICK_FORCE=1).
#   · .env 값(시크릿)은 읽지도 출력하지도 않는다 — services/aipick-web.service가 직접 로드한다.
#
# 환경변수(기본값): AIPICK_ROOT=/opt/aipick-site · AIPICK_SERVICE=aipick-web.service ·
#   AIPICK_HEALTH_URL=http://127.0.0.1:3200 · AIPICK_MIN_AVAIL_MB=1300 · AIPICK_FORCE=0
# =============================================================================
set -Eeuo pipefail
umask 022
export PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:${PATH:-}"
export GIT_TERMINAL_PROMPT=0
export NEXT_TELEMETRY_DISABLED=1
export NPM_CONFIG_UPDATE_NOTIFIER=false

AIPICK_ROOT="${AIPICK_ROOT:-/opt/aipick-site}"
REPO_DIR="$AIPICK_ROOT/repo"
RELEASES_DIR="$AIPICK_ROOT/releases"
CURRENT_LINK="$AIPICK_ROOT/current"
PREVIOUS_LINK="$AIPICK_ROOT/previous"
STATE_DIR="$AIPICK_ROOT/state"
STATE_FILE="$STATE_DIR/deployed.sha"
FAILED_FILE="$STATE_DIR/failed.sha"
REPO_URL="${AIPICK_REPO_URL:-https://github.com/cooozro/my-affiliate-site.git}"
BRANCH="${AIPICK_BRANCH:-main}"
SERVICE="${AIPICK_SERVICE:-aipick-web.service}"
HEALTH_URL="${AIPICK_HEALTH_URL:-http://127.0.0.1:3200}"
KEEP_EXTRA="${AIPICK_KEEP_EXTRA:-1}"
MIN_AVAIL_MB="${AIPICK_MIN_AVAIL_MB:-1300}"
FORCE="${AIPICK_FORCE:-0}"
SITE_URL="${AIPICK_SITE_URL:-https://www.aipick.shop}"
INSTALLED_BIN="${AIPICK_INSTALLED_BIN:-/usr/local/sbin/aipick-deploy}"
LOCK_FILE="${AIPICK_LOCK_FILE:-/run/lock/aipick-deploy.lock}"

log() { printf '[aipick-deploy] %s %s\n' "$(date -u +%FT%TZ)" "$*"; }
die() { log "ERROR: $*"; exit 1; }

[ "$(id -u)" -eq 0 ] || die "root로 실행하세요 (sudo)."
[ -d "$AIPICK_ROOT" ] || die "$AIPICK_ROOT 가 없습니다 — 먼저 ops/vps/bootstrap-aipick.sh 를 실행하세요."

mkdir -p "$RELEASES_DIR" "$STATE_DIR" "$(dirname "$LOCK_FILE")"

# 동시 실행 방지 (timer + 수동 실행이 겹쳐도 하나만)
exec 9>"$LOCK_FILE"
flock -n 9 || { log "이미 다른 배포가 실행 중 — 이번 주기는 건너뜁니다."; exit 0; }

NODE_BIN="${AIPICK_NODE_BIN:-$(command -v node || true)}"
[ -n "$NODE_BIN" ] || die "node 가 없습니다. Node.js 22 LTS 설치 후 다시 시도하세요."
NODE_MAJOR="$("$NODE_BIN" -p 'process.versions.node.split(".")[0]')"
[ "$NODE_MAJOR" -ge 20 ] || die "Node $(node -v) 는 너무 낮습니다 (Next 16은 Node 20.9+ 필요)."
NPM_BIN="${AIPICK_NPM_BIN:-$(command -v npm || true)}"
[ -n "$NPM_BIN" ] || die "npm 이 없습니다."

# --- 1) 저장소 가져오기 ------------------------------------------------------
if [ ! -d "$REPO_DIR/.git" ]; then
  log "저장소 클론: $REPO_URL → $REPO_DIR"
  git clone --quiet --branch "$BRANCH" "$REPO_URL" "$REPO_DIR"
fi

git -C "$REPO_DIR" fetch --quiet --prune origin "+refs/heads/$BRANCH:refs/remotes/origin/$BRANCH" \
  || die "git fetch 실패 (네트워크 확인)"
TARGET="$(git -C "$REPO_DIR" rev-parse "origin/$BRANCH")"
SHORT="${TARGET:0:12}"

DEPLOYED="$(cat "$STATE_FILE" 2>/dev/null || true)"
if [ -z "$DEPLOYED" ] && [ -L "$CURRENT_LINK" ]; then
  # state 파일이 없으면 current 심링크 이름(releases/<sha>)에서 복원
  cur="$(readlink -f "$CURRENT_LINK" || true)"
  [ -n "$cur" ] && DEPLOYED="$(basename "$cur")"
fi

if [ "$TARGET" = "$DEPLOYED" ] && [ "$FORCE" != "1" ]; then
  log "변경 없음 (${SHORT} 이미 배포됨)."
  exit 0
fi

if [ "$FORCE" != "1" ] && [ -f "$FAILED_FILE" ] && [ "$(cat "$FAILED_FILE" 2>/dev/null || true)" = "$TARGET" ]; then
  log "같은 커밋(${SHORT})이 직전에 실패해 자동 재시도하지 않습니다 — 새 커밋 대기 (강제: AIPICK_FORCE=1)."
  exit 0
fi

# --- 2) 빌드가 필요한 변경인지 경로 필터 -------------------------------------
RELEVANT_RE='^(app/|lib/|components/|scripts/|messages/|public/|content/posts/|data/affiliate/|next\.config\.js$|package\.json$|package-lock\.json$|postcss\.config\.mjs$|tsconfig\.json$|proxy\.ts$)'
NEED_BUILD=1
if [ -n "$DEPLOYED" ] && git -C "$REPO_DIR" cat-file -e "${DEPLOYED}^{commit}" 2>/dev/null; then
  CHANGED="$(git -C "$REPO_DIR" diff --name-only "$DEPLOYED" "$TARGET")"
  if [ -z "$CHANGED" ]; then
    log "커밋 차이는 있으나 파일 변경 0 — 빌드 없이 상태만 갱신."
    NEED_BUILD=0
  elif ! printf '%s\n' "$CHANGED" | grep -Eq "$RELEVANT_RE"; then
    log "빌드 대상 아님(문서·상태 JSON 전용 커밋): $(printf '%s\n' "$CHANGED" | head -5 | tr '\n' ' ')"
    NEED_BUILD=0
  fi
  LOCK_CHANGED=0
  if printf '%s\n' "$CHANGED" | grep -Eq '^(package-lock\.json|package\.json)$'; then LOCK_CHANGED=1; fi
else
  CHANGED="(전체 — 최초 배포/기준 커밋 없음)"
  LOCK_CHANGED=1
fi

if [ "$NEED_BUILD" = "0" ]; then
  printf '%s\n' "$TARGET" > "${STATE_FILE}.tmp" && mv -f "${STATE_FILE}.tmp" "$STATE_FILE"
  exit 0
fi

# --- 3) 메모리 가드 (가용 2.0Gi 환경 보호) -----------------------------------
AVAIL_MB="$(awk '/^MemAvailable:/ {print int($2/1024)}' /proc/meminfo 2>/dev/null || true)"
AVAIL_MB="${AVAIL_MB:-9999}"
if [ "${AIPICK_SKIP_MEMGUARD:-0}" != "1" ] && [ "$AVAIL_MB" -lt "$MIN_AVAIL_MB" ]; then
  log "가용 RAM ${AVAIL_MB}MB < ${MIN_AVAIL_MB}MB — 빌드를 다음 주기로 미룹니다(exit 75)."
  exit 75
fi
log "배포 시작: ${DEPLOYED:0:12} → ${SHORT} (가용 RAM ${AVAIL_MB}MB)"

# --- 4) 체크아웃 -------------------------------------------------------------
git -C "$REPO_DIR" -c advice.detachedHead=false checkout --quiet --force "$TARGET" \
  || die "checkout 실패 ($SHORT)"
git -C "$REPO_DIR" clean -fdq

# --- 5) 의존성 설치 (lock 변경 또는 node_modules 없음) -----------------------
if [ ! -d "$REPO_DIR/node_modules" ] || [ "${LOCK_CHANGED:-1}" = "1" ]; then
  log "npm ci (package-lock 변경 또는 최초 설치)"
  ( cd "$REPO_DIR" && \
    NPM_CONFIG_CACHE="$AIPICK_ROOT/.npm-cache" \
    nice -n 10 ionice -c3 "$NPM_BIN" ci --no-audit --no-fund --loglevel=error ) \
    || die "npm ci 실패"
fi

# --- 6) 빌드 (standalone) ----------------------------------------------------
log "next build (standalone, NEXT_PUBLIC_SITE_URL=$SITE_URL)"
rm -rf "$REPO_DIR/.next"
( cd "$REPO_DIR" && \
  env -u VERCEL -u VERCEL_ENV -u CF_PAGES \
      NEXT_PUBLIC_SITE_URL="$SITE_URL" \
      NODE_OPTIONS="--max-old-space-size=${AIPICK_BUILD_HEAP_MB:-1536}" \
      AIPICK_BUILD_TARGET=vps \
      nice -n 10 ionice -c3 "$NPM_BIN" run build ) \
  || { log "BUILD_FAILED $SHORT"; printf '%s\n' "$TARGET" > "$FAILED_FILE"; exit 1; }

[ -f "$REPO_DIR/.next/standalone/server.js" ] || { log "빌드 산출 누락: .next/standalone/server.js"; printf '%s\n' "$TARGET" > "$FAILED_FILE"; exit 1; }
[ -f "$REPO_DIR/.next/standalone/.next/server/app/ko.html" ] || { log "빌드 산출 누락: .next/server/app/ko.html (SSG HTML)"; printf '%s\n' "$TARGET" > "$FAILED_FILE"; exit 1; }

# --- 7) 릴리스 조립 (.next/standalone + .next/static) ------------------------
REL="$RELEASES_DIR/$TARGET"
TMP="$RELEASES_DIR/.tmp-${SHORT}-$$"
rm -rf "$TMP"
mkdir -p "$TMP"
cp -a "$REPO_DIR/.next/standalone/." "$TMP"/
rm -rf "$TMP/.next/static"
mkdir -p "$TMP/.next"
cp -a "$REPO_DIR/.next/static" "$TMP/.next/static"
# standalone 번들의 public/ 은 outputFileTracingExcludes("./data/**") 때문에 public/data/* 같은
# 파일이 빠져 있을 수 있다 — $TMP/public 존재 여부와 무관하게 repo public/ 전체를 덮어쓴다 (#780).
mkdir -p "$TMP/public"
cp -a "$REPO_DIR/public/." "$TMP/public/"
{
  printf 'sha=%s\n' "$TARGET"
  printf 'builtAt=%s\n' "$(date -u +%FT%TZ)"
  printf 'node=%s\n' "$("$NODE_BIN" -v)"
} > "$TMP/RELEASE"
chown -R root:root "$TMP"
chmod -R a+rX,go-w "$TMP"
rm -rf "$REL"
mv "$TMP" "$REL"
log "릴리스 조립 완료: $REL ($(du -sh "$REL" | cut -f1))"

# --- 8) 원자적 전환 + 재시작 --------------------------------------------------
OLD_REL="$(readlink -f "$CURRENT_LINK" 2>/dev/null || true)"
ln -sfn "$REL" "$AIPICK_ROOT/.current.new"
mv -Tf "$AIPICK_ROOT/.current.new" "$CURRENT_LINK"
if [ -n "$OLD_REL" ] && [ -d "$OLD_REL" ] && [ "$OLD_REL" != "$REL" ]; then
  ln -sfn "$OLD_REL" "$AIPICK_ROOT/.previous.new"
  mv -Tf "$AIPICK_ROOT/.previous.new" "$PREVIOUS_LINK"
fi
systemctl restart "$SERVICE" || die "systemctl restart $SERVICE 실패"

# --- 9) 헬스체크 (실패 시 롤백) ----------------------------------------------
health_ok() {
  local i code
  for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15; do
    code="$(curl -s -o /dev/null -m 4 -w '%{http_code}' "$HEALTH_URL/ko" || true)"
    if [ "$code" = "200" ] \
      && [ "$(curl -s -o /dev/null -m 4 -w '%{http_code}' "$HEALTH_URL/en" || true)" = "200" ] \
      && [ "$(curl -s -o /dev/null -m 6 -w '%{http_code}' "$HEALTH_URL/api/search-index/ko" || true)" = "200" ]; then
      return 0
    fi
    sleep 1
  done
  return 1
}

if ! health_ok; then
  log "HEALTHCHECK_FAILED $SHORT"
  if [ -n "$OLD_REL" ] && [ -d "$OLD_REL" ] && [ "$OLD_REL" != "$REL" ]; then
    ln -sfn "$OLD_REL" "$AIPICK_ROOT/.current.new"
    mv -Tf "$AIPICK_ROOT/.current.new" "$CURRENT_LINK"
    systemctl restart "$SERVICE" || true
    if health_ok; then
      log "ROLLED_BACK → $(basename "$OLD_REL") (서비스 정상)"
    else
      log "ROLLBACK_HEALTHCHECK_FAILED — 수동 점검 필요: journalctl -u $SERVICE -n 100"
    fi
  else
    log "되돌릴 이전 릴리스 없음 — 수동 점검 필요: journalctl -u $SERVICE -n 100"
  fi
  printf '%s\n' "$TARGET" > "$FAILED_FILE"
  exit 1
fi

# --- 10) 성공 기록 + 정리 -----------------------------------------------------
printf '%s\n' "$TARGET" > "${STATE_FILE}.tmp" && mv -f "${STATE_FILE}.tmp" "$STATE_FILE"
rm -f "$FAILED_FILE"
log "배포 성공: ${SHORT} (헬스체크 OK)"

# 오래된 릴리스 정리 — current·previous + 최신 KEEP_EXTRA개(기본 1)만 유지
KEEP_CUR="$(readlink -f "$CURRENT_LINK" 2>/dev/null || true)"
KEEP_PREV="$(readlink -f "$PREVIOUS_LINK" 2>/dev/null || true)"
kept_extra=0
while IFS= read -r dir; do
  [ -n "$dir" ] || continue
  if [ "$dir" = "$KEEP_CUR" ] || [ "$dir" = "$KEEP_PREV" ]; then continue; fi
  kept_extra=$((kept_extra + 1))
  if [ "$kept_extra" -gt "$KEEP_EXTRA" ]; then
    rm -rf "$dir" && log "정리: 오래된 릴리스 삭제 $(basename "$dir")"
  fi
done < <(ls -1dt "$RELEASES_DIR"/*/ 2>/dev/null | sed 's#/$##')

# --- 11) 선택: ops/vps 설정이 바뀌었으면 반영 (nginx는 이미 설치된 경우만) ------
sync_nginx() {
  local src dst snippet_src snippet_dst backup
  snippet_src="$REPO_DIR/ops/vps/nginx-aipick-proxy.conf"
  snippet_dst="/etc/nginx/snippets/aipick-proxy.conf"
  if [ -f "$snippet_src" ] && [ -d /etc/nginx/snippets ] && ! cmp -s "$snippet_src" "$snippet_dst"; then
    install -m 0644 "$snippet_src" "$snippet_dst" && log "snippets/aipick-proxy.conf 갱신"
  fi
  src="$REPO_DIR/ops/vps/nginx-aipick.conf"
  dst="/etc/nginx/sites-available/aipick.conf"
  if [ -f "$src" ] && [ -f "$dst" ] && ! cmp -s "$src" "$dst" && command -v nginx >/dev/null 2>&1; then
    backup="$dst.bak-$(date -u +%Y%m%d%H%M%S)"
    cp -a "$dst" "$backup"
    install -m 0644 "$src" "$dst"
    if nginx -t >/dev/null 2>&1; then
      systemctl reload nginx && log "nginx-aipick.conf 갱신 + reload"
    else
      cp -a "$backup" "$dst"
      log "nginx -t 실패 — 기존 aipick.conf 로 되돌림 ($backup)"
    fi
  fi
}
sync_nginx || true

# --- 12) 설치본 스크립트 자가 갱신 (고정 사본으로 실행 중일 때) ----------------
SELF="$(readlink -f "$0" 2>/dev/null || true)"
if [ "$SELF" = "$INSTALLED_BIN" ] && [ -f "$REPO_DIR/ops/vps/deploy-aipick.sh" ] && ! cmp -s "$REPO_DIR/ops/vps/deploy-aipick.sh" "$SELF"; then
  if install -m 0755 "$REPO_DIR/ops/vps/deploy-aipick.sh" "${INSTALLED_BIN}.new"; then
    mv -f "${INSTALLED_BIN}.new" "$INSTALLED_BIN" && log "deploy 스크립트 자가 갱신"
  fi
fi

exit 0
