# 자동화 연결 점검 — Vercel 배포 훅 → VPS 자동 재빌드 (#780 PR-C · 2026-12-27)

Vercel(ISR + Deploy Hook)에서 **SSG + Hetzner VPS(standalone)** 로 옮기면서, "새 글·관리자 수정이
어떻게 사이트에 반영되는가"의 연결 지점을 전부 확인하고 바꾼 것이다.

## 1. 반영 경로 (요약)

```
GitHub Actions(크론·수동) ──commit/push──▶ main
관리자(/admin) 저장        ──GitHub API──▶ main (POST_STORE=github)
                                              │
                VPS aipick-autodeploy.timer (2분 폴링)
                └─ git fetch origin main → 바뀐 경로 필터
                   ├─ 빌드 대상: npm ci(lock 변경 시) → next build(standalone) → releases/<sha> → current 교체
                   │            → systemctl restart aipick-web → 헬스체크(/ko·/en·/api/search-index/ko) → 실패 시 자동 롤백
                   └─ 대상 아님(state.json 등): 상태만 갱신하고 스킵
```

- 배포 훅(Vercel Deploy Hook) 호출은 **VPS 전환에 필요 없음**: VPS는 `aipick-autodeploy.timer`가 main 커밋을 직접 폴링한다.
  - `scripts/trigger-vercel-deploy.mjs`는 `VERCEL_DEPLOY_HOOK` 미설정이면 아무것도 하지 않고 종료(no-op) — GitHub Secrets에서 `VERCEL_DEPLOY_HOOK`을 지우면 워크플로에 남은 스텝도 자동으로 무동작이 된다(값이 남아 있어도 Vercel 프로젝트가 402 일시정지 상태라 실패는 non-fatal).
  - 워크플로 5개의 "Trigger Vercel redeploy" 스텝 삭제는 이 PR에 포함하지 못했다: 이 GitHub 연결(App 토큰)에는 `.github/workflows/**` 쓰기 권한(`workflows`)이 없어 push가 거부되기 때문. 준비된 패치(삭제만, 5파일 −25줄)는 PR 본문·`#780` 댓글에 첨부했고, 형님/셀라가 GitHub 웹 편집기나 `workflows` 권한 있는 계정으로 합치면 된다.
- 호스팅 쪽 크론·타이머는 **`aipick-autodeploy.timer` 하나**뿐이며, 발행 스케줄러는 기존처럼 GitHub Actions
  (`blog-publish-slot.yml`, 15분 cron)가 맡는다(VPS에 발행 크론을 새로 두지 않음).
- 비밀값 추가 0개: VPS는 공개 저장소를 https로 fetch만 한다. `.env`에 새 시크릿은 없다(`POST_STORE=github` 한 줄만 추가).

## 2. 워크플로별 커밋 → 빌드 여부 (경로 필터)

빌드 대상 정규식(`ops/vps/deploy-aipick.sh` `RELEVANT_RE`):
`app/` `lib/` `components/` `scripts/` `messages/` `public/` `content/posts/` `data/affiliate/`
`next.config.js` `package.json` `package-lock.json` `postcss.config.mjs` `tsconfig.json` `proxy.ts`

| 워크플로 | 트리거 | 커밋 메시지 | 주로 바뀌는 경로 | VPS 빌드 |
| --- | --- | --- | --- | --- |
| `blog-publish-slot.yml` | cron `*/15` | `chore(automation): publish-slot` | `content/posts/<slug>/{ko,en}.md`(draft 해제) · `data/automation/state.json` · `data/automation/share-packs/*` · `data/automation/gemini-review/*` | ✅ **빌드** (content/posts) — 새 글이 2~5분 내 공개 |
| `blog-publish-slot.yml` | 같음 | `chore(content): draft replenish` | `content/posts/<새 초안>/` · `data/automation/cursor-draft-request.json` | ✅ 빌드(무해 — `draft:true`는 공개 목록·sitemap에서 제외) |
| `blog-publish-slot.yml`, `cursor-draft-replenish.yml` | — | `chore(automation): record replenish failure` | `data/automation/cursor-draft-request.json` | ⏭ 스킵 |
| `cursor-draft-replenish.yml` | workflow_dispatch | `chore(automation): cursor-draft-replenish` | `content/posts/<초안>/` · `data/automation/*` | 초안 경로가 있으면 빌드, 상태 JSON만이면 스킵 |
| `blog-automation.yml` | workflow_dispatch(태스크 선택) | `chore(automation): <task>` | 태스크에 따름(발행·표지·FAQ 등) | `content/posts`·`public` 변경 시 빌드 |
| `fetch-draft-covers.yml` | workflow_dispatch | `chore(content): fetch draft cover images` | `content/posts/<초안>/` · `public/images/posts/<초안>/` | ✅ 빌드(초안 이미지라 무해) |
| `refresh-post-covers.yml` | cron(일 1회) | `chore(content): refresh post covers from stock APIs` | `content/posts/` · `public/images/posts/` | ✅ 빌드 — 표지 갱신 반영 |
| `refresh-cover-images.yml` | workflow_dispatch | `chore(content): replace duplicate post cover images` | `content/posts/` · `public/images/posts/` | ✅ 빌드 |
| `manual-translate-en.yml` | workflow_dispatch | `admin: translate EN for <slug>` | `content/posts/<slug>/en.md` | ✅ 빌드 |
| `post-performance-daily.yml` | cron(일 1회) | `chore(performance): post performance snapshot` | `data/automation/post-performance.json` | ⏭ 스킵 |
| `seo-audit-daily.yml` | workflow_dispatch | `chore(seo-audit): daily admin SEO report` | `content/posts/`(관리자 전용 SEO 보고 초안) | 초안 경로가 있으면 빌드(비공개 초안) |
| `url-index-submission.yml` | cron/수동 | `chore(automation): index submission log` | `data/automation/index-submission*`/`distribution-log.jsonl` | ⏭ 스킵 |

> `data/automation/state.json` 전용 커밋(15분마다 카운터가 바뀜)이 빌드를 유발하지 않는 것이 이 필터의 핵심이다.
> 새 경로 유형을 추가할 때는 `ops/vps/deploy-aipick.sh`의 `RELEVANT_RE`와 이 표를 같이 고친다.

## 3. 관리자(/admin) — 서버리스 대신 VPS standalone

| 기능 | Vercel 시절 | VPS 전환 후 |
| --- | --- | --- |
| 글 읽기/저장/삭제 | `usesRemotePostStore()`=true → GitHub API | `.env` `POST_STORE=github` → **동일하게 GitHub 커밋** (`lib/posts-admin.ts`) |
| 표지 교체·이미지 업로드 (`/api/admin/posts/[slug]/cover|images`) | GitHub 커밋 + Vercel deploy hook | GitHub 커밋 → **타이머가 재빌드** (`VERCEL_DEPLOY_HOOK` 없으면 hook no-op) |
| "지금 발행" (`/api/admin/trigger-publish-slot`) | GitHub Actions `workflow_dispatch` | 그대로 GitHub Actions dispatch (VPS 무관) |
| 관리자 지표 (`GA4_PROPERTY_ID`·`GOOGLE_SERVICE_ACCOUNT_JSON`) | Vercel env | `.env`(선택) |
| 새 글 본문 이미지 (`/images/posts/*` 미배포분) | rewrite → `/api/media` → GitHub | Nginx `try_files` 실패 시 Node → `/api/media` → GitHub (동일) |

- 관리자 수정은 `POST_STORE=github` + `GITHUB_TOKEN` 이 있어야 동작한다(`/opt/aipick-site/.env`).
- Vercel 시절 "관리자 저장 직후 ISR 무효화"는 없어졌지만, 저장이 main 커밋이므로 2~5분 뒤 릴리스에 반영된다
  (관리자 미리보기 `/admin/preview/[slug]`는 GitHub 최신본을 바로 읽어 즉시 반영).

## 4. 바뀐 파일 (PR-C)

- `scripts/trigger-vercel-deploy.mjs` — 레거시 표기(훅 미설정 시 no-op, VPS 타이머 안내 문구)
- `lib/cover-admin.ts` — `triggerVercelDeploy` 레거시 주석
- `ops/vps/AUTOMATION_HOOKS.md` — 이 문서

### 이 PR에 못 넣은 것 · 형님/셀라 손이 필요한 1줄 정리 (선택)

이 GitHub 연결에는 `.github/workflows/**` 쓰기 권한이 없어 워크플로 편집 push가 거부된다. 아래 5파일의
"Trigger Vercel redeploy" 스텝(각 5~7줄, 빈 줄 포함)은 **VPS 동작에 영향 없음** — 급하지 않다.

| 파일 | 지울 스텝 |
| --- | --- |
| `.github/workflows/blog-publish-slot.yml` | `- name: Trigger Vercel redeploy` (if: steps.publish.outputs.published == 'true') |
| `.github/workflows/blog-automation.yml` | `- name: Trigger Vercel redeploy` (if: success() && steps.task.outputs.name != 'status') |
| `.github/workflows/post-performance-daily.yml` | `- name: Trigger Vercel redeploy` |
| `.github/workflows/seo-audit-daily.yml` | `- name: Trigger Vercel redeploy` |
| `.github/workflows/refresh-post-covers.yml` | `- name: Trigger Vercel redeploy` |

지우는 대신 더 간단한 길: **GitHub → Settings → Secrets and variables → Actions → `VERCEL_DEPLOY_HOOK` 삭제**.
스크립트가 `VERCEL_DEPLOY_HOOK` 없으면 즉시 종료하므로 스텝이 남아 있어도 0비용·0호출이 된다.

## 5. 남은 수동 정리(선택 · 형님/셀라)

- GitHub → Settings → Secrets → `VERCEL_DEPLOY_HOOK` 삭제(더 이상 VPS가 쓰지 않음 · 남아도 무해)
- (선택) 위 표의 워크플로 5개 "Trigger Vercel redeploy" 스텝 삭제 — `.github/workflows/**` 쓰기 권한 있는 계정으로
- Vercel 프로젝트는 **삭제하지 말고 유지**(DNS 롤백 대비 — 현재 402 일시정지)
- VPS `authorized_keys`·방화벽 변경 없음 (80/443·22 기존 그대로)
