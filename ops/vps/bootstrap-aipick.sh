#!/usr/bin/env bash
# =============================================================================
# AI Pick & Report (aipick.shop) — Hetzner VPS 1회 설치 스크립트
#
#   · 전용 계정 aipick · /opt/aipick-site/{repo,releases,state}
#   · systemd 유닛 설치 + enable (aipick-web.service · aipick-autodeploy.timer)
#   · /usr/local/sbin/aipick-deploy 설치 · nginx 프록시 스니펫 설치
#   · /opt/aipick-site/.env 템플릿 생성(값 없음 — 직접 채운다)
#
#   하지 않는 것: .env 값 입력, 방화벽 변경, Nginx sites-enabled 등록, DNS 변경, 서비스 시작.
#   (Nginx 등록·인증서·DNS 순서는 ops/vps/VPS_CUTOVER_RUNBOOK.md)
#
# 실행: sudo bash /opt/aipick-site/repo/ops/vps/bootstrap-aipick.sh
# 다시 실행해도 안전(멱등) — 기존 .env·릴리스·상태는 덮지 않는다.
# =============================================================================
set -Eeuo pipefail
umask 022
export PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:${PATH:-}"
export GIT_TERMINAL_PROMPT=0
export DEBIAN_FRONTEND=noninteractive

AIPICK_ROOT="${AIPICK_ROOT:-/opt/aipick-site}"
REPO_DIR="$AIPICK_ROOT/repo"
REPO_URL="${AIPICK_REPO_URL:-https://github.com/cooozro/my-affiliate-site.git}"
BRANCH="${AIPICK_BRANCH:-main}"
INSTALLED_BIN="${AIPICK_INSTALLED_BIN:-/usr/local/sbin/aipick-deploy}"
SERVICE_USER="aipick"

log() { printf '[aipick-bootstrap] %s\n' "$*"; }
die() { printf '[aipick-bootstrap] ERROR: %s\n' "$*" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || die "root로 실행하세요 (sudo)."

# --- 0) 사전 점검 -------------------------------------------------------------
for c in git curl flock systemctl tar; do
  command -v "$c" >/dev/null 2>&1 || die "필수 명령이 없습니다: $c"
done
NODE_BIN="$(command -v node || true)"
NPM_BIN="$(command -v npm || true)"
if [ -z "$NODE_BIN" ] || [ -z "$NPM_BIN" ]; then
  cat >&2 <<'EOF'
[aipick-bootstrap] ERROR: Node.js 22 LTS 가 필요합니다 (Next 16은 Node 20.9+ 필요).
  Ubuntu/Debian 설치 예:
    curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
    sudo apt-get install -y nodejs
  설치 후 다시 실행: sudo bash /opt/aipick-site/repo/ops/vps/bootstrap-aipick.sh
EOF
  exit 1
fi
NODE_MAJOR="$("$NODE_BIN" -p 'process.versions.node.split(".")[0]')"
[ "$NODE_MAJOR" -ge 20 ] || die "Node $(node -v) 가 낮습니다 (Next 16은 Node 20.9+ 필요). 위 안내대로 Node 22 설치 후 재실행."
log "node $("$NODE_BIN" -v) · npm $("$NPM_BIN" -v) · host $(hostname) · 가용 RAM $(awk '/^MemAvailable:/ {print int($2/1024)}' /proc/meminfo)MB"

# --- 1) 전용 계정 -------------------------------------------------------------
if ! id -u "$SERVICE_USER" >/dev/null 2>&1; then
  useradd --system --home-dir "$AIPICK_ROOT" --no-create-home --shell /usr/sbin/nologin "$SERVICE_USER"
  log "시스템 계정 생성: $SERVICE_USER"
else
  log "계정 존재: $SERVICE_USER"
fi

# --- 2) 디렉터리 --------------------------------------------------------------
install -d -m 0755 "$AIPICK_ROOT" "$AIPICK_ROOT/releases" "$AIPICK_ROOT/state"
install -d -m 0755 /etc/nginx/snippets /var/www/certbot

# --- 3) 저장소 ----------------------------------------------------------------
if [ ! -d "$REPO_DIR/.git" ]; then
  log "저장소 클론: $REPO_URL → $REPO_DIR"
  git clone --quiet --branch "$BRANCH" "$REPO_URL" "$REPO_DIR" || die "git clone 실패"
else
  log "저장소 존재: $REPO_DIR (fetch만)"
  git -C "$REPO_DIR" fetch --quiet origin "+refs/heads/$BRANCH:refs/remotes/origin/$BRANCH" || true
fi

# --- 4) systemd 유닛 + 배포 스크립트 ------------------------------------------
install -m 0644 "$REPO_DIR/ops/vps/aipick-web.service" /etc/systemd/system/aipick-web.service
install -m 0644 "$REPO_DIR/ops/vps/aipick-autodeploy.service" /etc/systemd/system/aipick-autodeploy.service
install -m 0644 "$REPO_DIR/ops/vps/aipick-autodeploy.timer" /etc/systemd/system/aipick-autodeploy.timer
install -m 0755 "$REPO_DIR/ops/vps/deploy-aipick.sh" "$INSTALLED_BIN"
install -m 0644 "$REPO_DIR/ops/vps/nginx-aipick-proxy.conf" /etc/nginx/snippets/aipick-proxy.conf
systemctl daemon-reload
systemctl enable aipick-web.service >/dev/null
systemctl enable aipick-autodeploy.timer >/dev/null
log "유닛 설치·enable 완료 (aipick-web.service, aipick-autodeploy.timer — 아직 시작 안 함)"

# --- 5) .env 템플릿 ------------------------------------------------------------
ENV_FILE="$AIPICK_ROOT/.env"
if [ ! -f "$ENV_FILE" ]; then
  install -m 0600 "$REPO_DIR/ops/vps/env.example" "$ENV_FILE"
  log "환경변수 템플릿 생성: $ENV_FILE (0600 root)"
  ENV_CREATED=1
else
  chmod 0600 "$ENV_FILE"
  log "기존 .env 유지: $ENV_FILE"
  ENV_CREATED=0
fi

cat <<EOF

[aipick-bootstrap] 설치 완료. 다음 순서 (자세한 명령은 VPS_CUTOVER_RUNBOOK.md):
EOF
if [ "$ENV_CREATED" = "1" ]; then
  cat <<EOF
  1) sudo nano $ENV_FILE   ← 빈 값 채우기 (GITHUB_TOKEN, ADMIN_SECRET, CONTACT_EMAIL 등 · 값은 서버에만)
EOF
fi
cat <<EOF
  2) sudo /usr/local/sbin/aipick-deploy          # 첫 빌드 + aipick-web 시작 + 로컬 헬스체크
  3) Nginx 설정 설치(HTTP) → DNS 전환(형님) → certbot 인증서 → TLS 설정 교체
  4) sudo systemctl start aipick-autodeploy.timer   # 2분 폴링 자동 배포 시작
EOF
exit 0
