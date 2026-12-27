# 에픽(`aipick.shop`) SSG + Hetzner VPS 전환 런북 (#780)

- 대상 서버: Hetzner VPS `blogger-factory` · `167.233.21.73` · nginx **1.28.3** · 가용 RAM **2.0Gi** · 디스크 여유 11.2GB
- 앱: Next.js 16 **standalone** (`127.0.0.1:3200`, `aipick-web.service`) + Nginx 정적 직서빙 + 2분 폴링 자동 배포(`aipick-autodeploy.timer`)
- 기준: `cooozro/my-affiliate-site` `ops/vps/` (PR 본문의 PR-A/B/C)
- ⚠ 이 문서의 모든 명령은 VPS에 **root(sudo)** 로 실행합니다. **`.env` 값·토큰·비밀번호는 이 문서·이슈·채팅·저장소에 절대 적지 않습니다.** 값은 VPS의 `/opt/aipick-site/.env`(0600 root)에만 입력합니다.
- 기존 `selahim.com`·`blogger-v2.service`·`selahim-app` docker·`/opt/aipick`(selahim 자동화용 클론)은 **건드리지 않습니다.** 새 전용 루트 `/opt/aipick-site`를 따로 만듭니다.

---

## 0. 한눈에 보기 — 실행 순서

| 단계 | 누가 | 하는 일 | DNS 영향 |
| --- | --- | --- | --- |
| STEP 1 | VPS(root) | 저장소 클론 + `bootstrap-aipick.sh` (계정·유닛·스크립트·`.env` 템플릿) | 없음 |
| STEP 2 | VPS(root) | `/opt/aipick-site/.env`에 값 입력 (서버에만) | 없음 |
| STEP 3 | VPS(root) | 첫 빌드 + `aipick-web` 시작 + **로컬 검증**(127.0.0.1:3200) | 없음 |
| STEP 4 | VPS(root) | Nginx **HTTP(80) 임시 설정** 설치 + `nginx -t`/reload + 로컬 검증 | 없음 |
| **STEP 5** | **형님 (가비아 로그인 1회)** | **가비아 DNS A/CNAME 변경** — 아래 표 그대로 | **전환 시작** |
| STEP 6 | VPS(root) | DNS 전파 확인 → `certbot`(webroot) 인증서 발급 → **TLS 설정** 교체 | 전파 후 |
| STEP 7 | VPS(root) | 자동 배포 타이머 시작 + 라이브 curl 체크리스트 + 발행 슬롯 확인 | — |

> **형님이 하실 일은 STEP 5 한 번뿐입니다.** STEP 1~4(로컬 검증까지)가 끝난 뒤 STEP 5를 하시면 됩니다. STEP 5~6 사이(보통 1~3분)는 HTTP로는 바로 서비스되고 HTTPS 인증서만 잠깐 없습니다. STEP 6까지 마치면 `https://www.aipick.shop` 정상.

---

## STEP 1 — 저장소 클론 + 1회 설치 (VPS root)

```bash
# Node 확인 (없거나 20 미만이면 설치)
node -v || true

# 없을 때만:
# curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
# sudo apt-get install -y nodejs

sudo mkdir -p /opt/aipick-site
sudo git clone --branch main https://github.com/cooozro/my-affiliate-site.git /opt/aipick-site/repo
sudo bash /opt/aipick-site/repo/ops/vps/bootstrap-aipick.sh
```

- 저장소는 **public**이라 자격증명 없이 https 클론됩니다.
- `bootstrap-aipick.sh`가 하는 일: 시스템 계정 `aipick` 생성, `/opt/aipick-site/{releases,state}` 생성, systemd 유닛 3개(`aipick-web.service`, `aipick-autodeploy.service`, `aipick-autodeploy.timer`) 설치 + enable, `/usr/local/sbin/aipick-deploy` 설치, `/etc/nginx/snippets/aipick-proxy.conf` 설치, `/opt/aipick-site/.env` 템플릿(값 없음) 생성. **서비스 시작·Nginx 등록·DNS 변경은 하지 않습니다.**
- 이미 클론이 있으면: `sudo git -C /opt/aipick-site/repo fetch origin main && sudo bash /opt/aipick-site/repo/ops/vps/bootstrap-aipick.sh`

---

## STEP 2 — `/opt/aipick-site/.env` 값 입력 (VPS root · 서버에만)

```bash
sudo nano /opt/aipick-site/.env
```

채워야 할 키(값은 Vercel 프로젝트 환경변수·형님 보관 값을 서버에서만 옮겨 적습니다):

| 키 | 필수 | 용도 |
| --- | --- | --- |
| `NEXT_PUBLIC_SITE_URL=https://www.aipick.shop` | 템플릿에 있음 | canonical·sitemap |
| `POST_STORE=github` | 템플릿에 있음 (필수) | 관리자 쓰기를 릴리스 디스크가 아니라 GitHub 커밋으로 |
| `GITHUB_REPO=cooozro/my-affiliate-site` | 템플릿에 있음 | 같은 이름 |
| `GITHUB_TOKEN` | **필수** | GitHub PAT (fine-grained, Contents read+write) — 관리자 읽기/쓰기 + `/api/media` GitHub 폴백 |
| `ADMIN_SECRET` | **필수** | `/admin` 로그인 세션 쿠키(HMAC) 서명 |
| `CONTACT_EMAIL` | 권장 | 문의 수신 메일 |
| `WEB3FORMS_ACCESS_KEY` 또는 `SMTP_HOST`/`SMTP_PORT`/`SMTP_USER`/`SMTP_PASS` | 선택 | `/api/contact` 발송 (없어도 FormSubmit 폴백) |
| `GA4_PROPERTY_ID`, `GOOGLE_SERVICE_ACCOUNT_JSON` | 선택 | 관리자 대시보드 지표 |
| `ADMIN_ALLOWED_IPS` | 선택 | 관리자 접근 IP 제한(쉼표 구분) |

> 빌드 타임에 인라인되는 값(`NEXT_PUBLIC_SITE_URL`·GA `G-EBRFDG46GW`·AdSense `ca-pub-9630508246667414`)은 코드 기본값이 그대로 쓰이므로 빌드는 `.env`를 읽지 않습니다(`deploy-aipick.sh`).
> 파일 권한 확인: `sudo stat -c '%a %U:%G' /opt/aipick-site/.env` → `600 root:root`

---

## STEP 3 — 첫 빌드 + 서비스 시작 + 로컬 검증 (VPS root)

```bash
sudo /usr/local/sbin/aipick-deploy
```

- 하는 일: `git fetch` → `npm ci`(최초, 수 분) → `next build`(standalone, 수십 초~수 분) → `/opt/aipick-site/releases/<sha>/` 조립 → `current` 심링크 교체 → `aipick-web.service` 재시작 → 로컬 헬스체크(`/ko`, `/en`, `/api/search-index/ko` = 200).
- 가용 RAM이 1300MB 미만이면 `exit 75`로 이번 주기를 미룹니다 — 잠시 후 다시 실행(또는 다음 타이머 주기).
- 빌드 실측: 페이지 241p · 컴파일 ~9s + 정적 생성 ~9s(로컬 4vCPU) → VPS에서 수십 초~수 분 예상. 빌드 피크 메모리 ≈ 1.5~1.9GB.
- 진행 로그: `sudo journalctl -u aipick-web -n 50 --no-pager` · 배포 요약은 명령 출력 `[aipick-deploy] ... 배포 성공: <sha>`

**로컬 검증(DNS 전, Node 3200 직접):**

```bash
systemctl is-active aipick-web.service
for p in /ko /en /ko/about /en/blog/2026-action-cameras-buying-guide /api/search-index/ko /ko/feed.xml /en/feed.xml /sitemap.xml /robots.txt; do
  printf "%-48s %s\n" "$p" "$(curl -s -o /dev/null -m 6 -w '%{http_code}' http://127.0.0.1:3200$p)"
done
# 기대: 전부 200 (feed.xml=rss, search-index=json) · /admin 은 307(→/admin/login), /api/admin/posts 는 401
curl -s -o /dev/null -w '/admin %{http_code}\n' http://127.0.0.1:3200/admin
curl -s -o /dev/null -w '/api/admin/posts %{http_code}\n' http://127.0.0.1:3200/api/admin/posts
curl -s http://127.0.0.1:3200/ko | grep -o '<title>[^<]*</title>' | head -1
```

**standalone 동작 확인 포인트**: 공개 페이지는 `.next/server/app/*.html` 정적 산출이 200, `/api/**`·`/admin/**`는 Node 라우트가 그대로 응답(위 307/401), `/images/posts/...` 는 `public/images/posts` 정적 파일이 200.

---

## STEP 4 — Nginx HTTP(80) 임시 설정 (VPS root · 인증서 발급 전)

```bash
sudo install -m 0644 /opt/aipick-site/repo/ops/vps/nginx-aipick-proxy.conf /etc/nginx/snippets/aipick-proxy.conf
sudo install -m 0644 /opt/aipick-site/repo/ops/vps/nginx-aipick-http.conf /etc/nginx/sites-available/aipick-http.conf
sudo ln -sfn /etc/nginx/sites-available/aipick-http.conf /etc/nginx/sites-enabled/aipick-http.conf
sudo nginx -t && sudo systemctl reload nginx
```

**검증 (DNS 전이라 Host 헤더로):**

```bash
curl -s -o /dev/null -w 'nginx http /ko (Host www.aipick.shop) %{http_code}\n' -H 'Host: www.aipick.shop' http://127.0.0.1/ko
curl -s -o /dev/null -w 'selahim.com %{http_code}\n' https://selahim.com
```

- 기대: `200`, `selahim.com`은 그대로 200 (기존 사이트 무영향).
- ACME challenge 경로: `curl -s -o /dev/null -w '%{http_code}\n' -H 'Host: www.aipick.shop' http://127.0.0.1/.well-known/acme-challenge/x` → 404 (경로는 열려 있음, 파일만 없음).

✅ **여기까지 끝났으면 형님께 STEP 5(가비아 DNS 변경)를 요청합니다.**

---

## STEP 5 — 가비아 DNS 변경 (형님 1회 · 가비아 로그인)

- 경로: **My가비아(my.gabia.com) 로그인 → 도메인 관리 → `aipick.shop` → DNS 관리 → DNS 레코드 수정**
- 아래 **3개 레코드만** 바꿉니다. 다른 레코드(NS·TXT 등)는 건드리지 마세요.

| 호스트 | 타입 | 현재 값 (변경 전) | **변경 후** | TTL |
| --- | --- | --- | --- | --- |
| `@` (`aipick.shop`) | A | `216.198.79.1` (Vercel) | **`167.233.21.73`** | 300~600 |
| `www` | CNAME | `a84a8269f315e990.vercel-dns-017.com` | **삭제 → `www` A 레코드 추가: `167.233.21.73`** (또는 `www` CNAME → `aipick.shop`) | 300~600 |
| `@`/`www` | AAAA | (없음) | **추가하지 않음** | — |

- 가비아 화면에서 `www` CNAME을 지우고 같은 이름 `www`로 A 레코드 `167.233.21.73`을 추가하는 것이 가장 단순합니다. (CNAME과 같은 이름의 A는 공존할 수 없으므로 CNAME을 먼저 삭제)
- 저장 후 반영까지 보통 **5~10분**(가비아 TTL 기준).
- ⚠ **전환 전에 확인**: 위 STEP 4의 로컬 검증 결과가 200인지. 200이 아니면 DNS를 바꾸지 마세요.

**전파 확인(어디서든):**

```bash
dig +short A www.aipick.shop @8.8.8.8     # → 167.233.21.73
dig +short A aipick.shop @8.8.8.8         # → 167.233.21.73
```

---

## STEP 6 — Let's Encrypt 인증서 + TLS 설정 교체 (VPS root · DNS 전파 확인 후)

```bash
# 1) DNS가 이 VPS를 가리키는지 먼저 확인 (167.233.21.73 이 나와야 진행)
getent ahostsv4 www.aipick.shop | head -1
getent ahostsv4 aipick.shop | head -1

# 2) webroot 인증서 발급 (nginx 80의 /.well-known/acme-challenge → /var/www/certbot)
#    -d 순서 중요: 첫 도메인이 인증서 이름(aipick.shop)이 됩니다 → /etc/letsencrypt/live/aipick.shop/
sudo certbot certonly --webroot -w /var/www/certbot \
  -d aipick.shop -d www.aipick.shop \
  --non-interactive --agree-tos -m cooozro@gmail.com \
  --deploy-hook "systemctl reload nginx"

# 3) 인증서 파일 확인
sudo ls -l /etc/letsencrypt/live/aipick.shop/

# 4) TLS 설정으로 교체 (HTTP 임시 설정 제거)
sudo install -m 0644 /opt/aipick-site/repo/ops/vps/nginx-aipick.conf /etc/nginx/sites-available/aipick.conf
sudo install -m 0644 /opt/aipick-site/repo/ops/vps/nginx-aipick-proxy.conf /etc/nginx/snippets/aipick-proxy.conf
sudo ln -sfn /etc/nginx/sites-available/aipick.conf /etc/nginx/sites-enabled/aipick.conf
sudo rm -f /etc/nginx/sites-enabled/aipick-http.conf
sudo nginx -t && sudo systemctl reload nginx
```

- `nginx -t`가 실패하면: `aipick-http.conf` 링크가 남아 upstream이 중복된 경우가 대부분입니다(`sudo rm -f /etc/nginx/sites-enabled/aipick-http.conf` 후 `nginx -t`).
- `/etc/letsencrypt/options-ssl-nginx.conf`·`ssl-dhparams.pem`은 selahim 인증서 때 이미 생성돼 있습니다(없으면 `sudo apt-get install -y python3-certbot-nginx` 후 certbot 재실행).
- 인증서 자동 갱신: certbot.timer가 갱신하며 `--deploy-hook "systemctl reload nginx"`가 저장돼 있습니다. 확인: `sudo certbot renew --dry-run`

---

## STEP 7 — 자동 배포 시작 + 라이브 검증 체크리스트

```bash
sudo systemctl start aipick-autodeploy.timer
systemctl list-timers aipick-autodeploy.timer --no-pager
```

자동 배포: 2분마다 `git fetch origin main` → 빌드 대상 경로(`content/posts`·`public`·`app`·`lib`·`components`·`scripts`·`messages`·`data/affiliate`·`next.config.js`·`package*.json`·`proxy.ts`)가 바뀐 커밋이면 빌드 → 릴리스 교체 → 재시작 → 헬스체크(실패 시 자동 롤백). `data/automation/state.json` 전용 커밋은 건너뜁니다.
`publish-slot`이 `content/posts`+`state.json`을 같이 커밋하므로 **새 글은 발행 커밋 후 약 2~5분 내 반영**됩니다.

### 라이브 검증 (전환 후 아무 곳에서나)

```bash
echo "== HTTP→HTTPS / www 정규화"
curl -sI http://aipick.shop/ko | grep -i '^HTTP/\|^location'
#   301 → https://www.aipick.shop/ko
curl -sI https://aipick.shop/ko | grep -i '^HTTP/\|^location'
#   301 → https://www.aipick.shop/ko
curl -sI -H 'Accept-Language: ko-KR,ko;q=0.9' https://www.aipick.shop/ | grep -i '^HTTP/\|^location'
#   308 → /ko
curl -sI https://www.aipick.shop/ | grep -i '^HTTP/\|^location'
#   308 → /en

echo "== 공개 페이지 200"
for u in /ko /en /ko/about /en/about /ko/contact /en/privacy \
         /ko/blog/2026-action-cameras-buying-guide /en/blog/2026-action-cameras-buying-guide \
         /ko/feed.xml /en/feed.xml /sitemap.xml /robots.txt /ads.txt /api/search-index/ko; do
  printf "%-58s %s\n" "$u" "$(curl -s -o /dev/null -m 10 -w '%{http_code} %{content_type}' https://www.aipick.shop$u)"
done
#   기대: 전부 200. feed.xml=application/rss+xml, search-index=application/json

echo "== 관리자 / API (Node standalone)"
curl -s -o /dev/null -w '/admin            %{http_code} (307 → /admin/login)\n' https://www.aipick.shop/admin
curl -s -o /dev/null -w '/admin/login      %{http_code}\n' https://www.aipick.shop/admin/login
curl -s -o /dev/null -w '/api/admin/posts  %{http_code} (401 = 세션 없음, 정상)\n' https://www.aipick.shop/api/admin/posts
curl -s -o /dev/null -w 'POST /api/contact %{http_code} (400 = 빈 본문 거부, 정상)\n' -X POST -H 'Content-Type: application/json' -d '{}' https://www.aipick.shop/api/contact

echo "== RSC(클라이언트 내비게이션)는 Node로 우회하는지"
curl -s -D - -o /dev/null -H 'RSC: 1' https://www.aipick.shop/ko | grep -i '^HTTP/\|^location\|^content-type'
#   307 location: /ko?_rsc=... (정적 HTML이 아니라 Next가 만든 RSC 리다이렉트임을 확인)

echo "== 정적 자산 캐시 헤더"
curl -s -o /dev/null -D - https://www.aipick.shop/ko | grep -i '^HTTP/\|^cache-control\|^x-content-type-options\|^strict-transport-security\|^x-frame-options'
#   200 · cache-control: public, max-age=0, must-revalidate · 보안 헤더 5종
ASSET=$(curl -s https://www.aipick.shop/ko | grep -oE '/_next/static/[^"]+\.js' | head -1)
curl -s -o /dev/null -D - "https://www.aipick.shop$ASSET" | grep -i '^HTTP/\|^cache-control'
#   200 · cache-control: public, max-age=31536000, immutable

echo "== 이미지 직서빙"
IMG=$(curl -s https://www.aipick.shop/en/blog/2026-action-cameras-buying-guide | grep -oE '/images/posts/[^"]+\.(jpg|jpeg|png|webp)' | head -1)
curl -s -o /dev/null -w "$IMG → %{http_code} %{content_type}\n" "https://www.aipick.shop$IMG"
#   200 image/*

echo "== 기존 사이트 무영향"
curl -s -o /dev/null -w 'selahim.com %{http_code}\n' https://selahim.com
```

- `/sitemap.xml`의 URL이 전부 `https://www.aipick.shop/...`인지: `curl -s https://www.aipick.shop/sitemap.xml | grep -o 'https://[^<]*' | head -3`
- 새 글 반영 확인(자동 배포): `sudo journalctl -u aipick-autodeploy -n 40 --no-pager` → `배포 성공: <sha>` 로그가 보이면 정상. 다음 `publish-slot` 커밋(15분 주기) 후 새 슬러그 `/ko/blog/<slug>` 200 확인.
- 에픽 발행 슬롯은 GitHub Actions(`blog-publish-slot.yml`)가 git 커밋으로 계속 돌고, 그 커밋을 타이머가 약 2~5분 뒤 반영합니다(별도 배포 훅 불필요).
- 워크플로별로 어떤 커밋이 빌드를 유발하는지는 `ops/vps/AUTOMATION_HOOKS.md` 표 참고.

---

## 롤백

```bash
# 1) 앱만 이전 릴리스로 되돌리기
ls -1dt /opt/aipick-site/releases/*/ | head -3
sudo ln -sfn /opt/aipick-site/releases/<이전SHA> /opt/aipick-site/current
sudo systemctl restart aipick-web
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3200/ko

# 2) 자동 배포 정지 / 재개
sudo systemctl disable --now aipick-autodeploy.timer
sudo systemctl start aipick-autodeploy.timer

# 3) Nginx에서 aipick 설정만 빼기 (selahim.com은 계속 동작)
sudo rm -f /etc/nginx/sites-enabled/aipick.conf /etc/nginx/sites-enabled/aipick-http.conf
sudo nginx -t && sudo systemctl reload nginx

# 4) 서비스 정지·해제
sudo systemctl disable --now aipick-web.service aipick-autodeploy.timer

# 5) DNS 되돌리기 (가비아 — 형님) : 참고로 Vercel 프로젝트는 현재 402 일시정지 상태입니다
#    aipick.shop A → 216.198.79.1
#    www.aipick.shop CNAME → a84a8269f315e990.vercel-dns-017.com   (www A 삭제)
```

---

## 운영 메모

- **상태 파일**: `/opt/aipick-site/state/deployed.sha`(마지막 배포 커밋) · `failed.sha`(같은 실패 커밋 자동 재시도 차단 — 새 커밋이 오면 해제, 수동 재시도는 `sudo AIPICK_FORCE=1 /usr/local/sbin/aipick-deploy`)
- **수동 배포/강제 재빌드**: `sudo /usr/local/sbin/aipick-deploy` · `sudo env AIPICK_FORCE=1 AIPICK_SKIP_MEMGUARD=1 /usr/local/sbin/aipick-deploy`
- **로그**: `journalctl -u aipick-web -n 100 --no-pager` · `journalctl -u aipick-autodeploy -n 100 --no-pager`
- **저장소 폴더**: `/opt/aipick-site/repo` (detached HEAD — 배포가 체크아웃) · **릴리스**: `releases/<sha>/` (current + previous + 최신 1개 유지 ≈ 272MB × 3)
- **디스크 예산**: 저장소 84MB + `node_modules` 629MB + npm 캐시 + 릴리스 3개 ≈ 1.9GB (여유 11.2GB → 넉넉)
- **RAM 예산(가용 2.0Gi)**: `aipick-web` `MemoryMax=512M`/`MemoryHigh=384M`/`--max-old-space-size=320`(상시 RSS 100~200MB 예상) · 빌드 `aipick-autodeploy.service` `MemoryMax=1900M`/`MemoryHigh=1600M` + `--max-old-space-size=1536` + 시작 전 `MemAvailable ≥ 1300MB` 가드 + `nice 10`/`ionice idle` (빌드 피크 실측 1.5~1.9GB)
- **deploy 스크립트 자가 갱신**: `ops/vps/deploy-aipick.sh`가 바뀐 커밋이 배포되면 `/usr/local/sbin/aipick-deploy`도 자동 교체됩니다.
- **Nginx 설정 자동 반영**: `ops/vps/nginx-aipick.conf`가 바뀐 커밋이 배포되고 `/etc/nginx/sites-available/aipick.conf`가 이미 있으면 백업 후 교체·`nginx -t`·reload(실패 시 기존 파일 복원).
- **환경변수 변경 후**: `sudo systemctl restart aipick-web` (빌드는 `.env`를 읽지 않음)
- **로컬 확인 팁**: DNS 전에는 `curl --resolve www.aipick.shop:443:167.233.21.73 https://www.aipick.shop/ko` 또는 `-H 'Host: www.aipick.shop' http://127.0.0.1/ko`

## 자주 막히는 곳

| 증상 | 원인/조치 |
| --- | --- |
| `aipick-deploy`가 `exit 75` | 가용 RAM < 1300MB — selahim 빌드와 겹칠 때. 2분 뒤 자동 재시도. 급하면 `AIPICK_SKIP_MEMGUARD=1` |
| 빌드가 OOM으로 죽음 (`Killed` · `heap out of memory` · `journalctl -u aipick-autodeploy`) | 빌드 피크(1.5~1.9GB)가 가용 RAM을 넘음. ① 다음 주기 재시도(타이머) ② 스와프 2GB 추가(권장): `sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile && sudo swapon /swapfile && echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab` ③ 실패 커밋은 새 커밋이 오면 자동 해제 |
| `nginx -t` upstream 중복 | `sites-enabled`에 `aipick-http.conf`와 `aipick.conf`가 동시에 있음 → `aipick-http.conf` 링크 삭제 |
| certbot `Invalid response ... 404` | STEP 5 DNS 전파 전이거나 `aipick-http.conf` 미적용. `dig +short www.aipick.shop @8.8.8.8`가 `167.233.21.73`인지, `curl -H 'Host: www.aipick.shop' http://127.0.0.1/.well-known/acme-challenge/x` 확인 |
| `/admin` 로그인 후 401/리다이렉트 반복 | `.env`의 `ADMIN_SECRET` 비어 있음 → 입력 후 `systemctl restart aipick-web` |
| 관리자 저장이 실패 | `.env`의 `POST_STORE=github` · `GITHUB_TOKEN` 확인(권한 Contents read+write) |
| 빌드는 성공했는데 새 글이 404 | 아직 재빌드 전(2분 타이머) 또는 발행 커밋에 `content/posts/<slug>` 미포함 → `journalctl -u aipick-autodeploy -n 50` |
| 사이트가 502 | `systemctl status aipick-web` · `ss -ltnp | grep 3200` · `journalctl -u aipick-web -n 50` |
