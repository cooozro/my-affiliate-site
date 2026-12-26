# Grok-1226-F 에픽(aipick.shop) 정적 생성(SSG) 전환 전수 감사

- 대상 저장소: `cooozro/my-affiliate-site`
- 기준: `origin/main` `a2ac6f56ee4a2e32a57171c92ed8c8ed7bcbd0c2` (Grok-1226-E / PR #60 머지 반영)
- 범위: 감사 문서만. 코드·설정·워크플로 변경 없음.
- 전제(일감 문구): 2026-12-26 14:55 결정, SSG + Hetzner VPS 통합 + 무R2. 대규모 코드 변경은 설계안 확정 후.
- 방법: `app/**` 라우트 파일, `proxy.ts`, `next.config.js`, `open-next.config.ts`, `wrangler.jsonc`, `lib/posts-live.ts`, `lib/posts.ts`, `lib/posts-admin.ts`, `lib/enrich-post.ts`, `lib/admin-auth.ts` 소스 대조.
- `next build` 산출물의 프리렌더 매니페스트는 이번 감사에서 실행하지 않음 (`NOT_RUN`).

## 현재 렌더링 방식

`next.config.js`에 `output: "export"`가 없습니다. 공개 페이지 일부는 빌드 시 미리 만들고 `revalidate`로 다시 그리는 ISR입니다. Cloudflare OpenNext 설정(`open-next.config.ts`)은 ISR 결과를 R2 버킷 `NEXT_INC_CACHE_R2_BUCKET`에 두고, 시간 기반 재검증은 Durable Object 큐로 돌립니다. 무R2 전제와 현재 ISR 캐시 저장소가 맞지 않습니다.

`content/posts` 아래 글 디렉터리는 128개, `public/images/posts` 파일은 178개입니다.

## 라우트 표

| 경로 | 파일 | 현재 동작 | 정적 파일로 낼 수 있는지 | 정적 빌드를 막는 요소 |
|---|---|---|---|---|
| `/` | `proxy.ts` | `Accept-Language`에 `ko`가 있으면 `/ko`, 아니면 기본 로케일로 308 | 불가 | 요청 헤더를 보는 프록시. 정적 호스트는 이 분기를 실행하지 못함 |
| 로케일 없는 기타 경로 | `proxy.ts` | 로케일 접두가 없으면 기본 로케일로 308 | 조건부 | 고정 리다이렉트면 호스트 설정으로 옮길 수 있음. 루트 `/`만 언어 헤더 분기 |
| `/[locale]` | `app/[locale]/page.tsx` | `generateStaticParams`는 레이아웃에 있음. `revalidate = 7200`. `getHomePostsLive` | 빌드 시점 스냅샷이면 가능 | ISR 2시간. 서버리스/Workers에서는 GitHub 목록을 읽음 |
| `/[locale]/about` | `app/[locale]/about/page.tsx` | 동적 API·파일시스템 호출 없음 | 가능 | 없음 |
| `/[locale]/contact` | `app/[locale]/contact/page.tsx` | 페이지 자체는 정적. 폼은 클라이언트에서 `POST /api/contact` | 페이지는 가능 | 제출은 서버 API 필요 |
| `/[locale]/privacy` | `app/[locale]/privacy/page.tsx` | 동적 API 없음 | 가능 | 없음 |
| `/[locale]/blog/[slug]` | `app/[locale]/blog/[slug]/page.tsx` | `generateStaticParams`는 빌드 시점 `content/posts` 슬러그. `revalidate = 21600`. `dynamicParams = true`. `getPostBySlugLive` | 빌드에 있던 글은 가능 | 빌드 이후 새 슬러그는 첫 요청 때 서버가 렌더. 순수 SSG에서는 재빌드 전까지 없음 |
| `/[locale]/feed.xml` | `app/[locale]/feed.xml/route.ts` | `generateStaticParams`, `dynamicParams = false`, `revalidate = 21600`, live 글 목록 | 빌드 산출물을 파일로 고정하면 가능 | ISR 라우트 핸들러. 요청 시 갱신 전제 |
| `/api/search-index/[locale]` | `app/api/search-index/[locale]/route.ts` | `generateStaticParams`, `dynamicParams = false`, `revalidate = 7200` | 빌드 산출 JSON을 정적 파일로 두면 가능 | ISR. 검색창이 이 API를 호출 |
| `/sitemap.xml` | `app/sitemap.ts` | `lib/posts.ts`로 디스크의 `content/posts`를 읽음 | 가능 | 빌드 머신에 콘텐츠 파일이 있어야 함. live GitHub 목록은 쓰지 않음 |
| `/robots.txt` | `app/robots.ts` | 설정값만 사용 | 가능 | 없음 |
| `/images/posts/*` | `next.config.js` rewrite | 배포에 있는 파일은 정적 자산. 없으면 `/api/media/posts/:path*`로 넘김 | 배포에 포함된 이미지는 가능 | rewrite와 미디어 라우트는 서버 필요 |
| `/api/media/posts/[slug]/[filename]` | 같은 경로 `route.ts` | `runtime = "nodejs"`, `force-dynamic`. 로컬 `public/images/posts`를 `fs`로 읽고, 없으면 GitHub에서 `cache: "no-store"`로 받음 | 불가 | 서버 전용 API + 파일시스템 + 원격 조회 |
| `/api/contact` | `app/api/contact/route.ts` | `POST`. Web3Forms 또는 SMTP(`nodemailer`) | 불가 | 서버 전용 POST |
| `/admin` | `app/admin/page.tsx` | `force-dynamic`, `revalidate = 0`. 쿠키 세션 | 불가 | 쿠키 인증, 동적 렌더 |
| `/admin/login` | `app/admin/login/page.tsx` | 쿠키 세션 확인 후 리다이렉트 | 불가 | `cookies()` |
| `/admin/write` | `app/admin/write/page.tsx` | 쿠키 세션 | 불가 | `cookies()` |
| `/admin/write/[slug]` | `app/admin/write/[slug]/page.tsx` | 쿠키 세션 | 불가 | `cookies()` |
| `/admin/preview/[slug]` | `app/admin/preview/[slug]/page.tsx` | 쿠키 세션 + `searchParams.locale` | 불가 | 쿠키, 쿼리 |
| `/api/admin/auth` | `route.ts` | GET/POST/DELETE, 쿠키 | 불가 | 서버 전용, 쿠키 |
| `/api/admin/posts` | `route.ts` | `force-dynamic`, GET/POST, 쿠키 | 불가 | 서버 전용, 쿠키, 쓰기 |
| `/api/admin/posts/probe` | `route.ts` | `force-dynamic`, GET, 쿠키 | 불가 | 서버 전용 |
| `/api/admin/posts/[slug]` | `route.ts` | PATCH/DELETE | 불가 | 서버 전용 쓰기 |
| `/api/admin/posts/[slug]/content` | `route.ts` | GET/PUT, `searchParams` | 불가 | 서버 전용 |
| `/api/admin/posts/[slug]/copy` | `route.ts` | GET, `searchParams` | 불가 | 서버 전용 |
| `/api/admin/posts/[slug]/cover` | `route.ts` | POST | 불가 | 서버 전용 쓰기 |
| `/api/admin/posts/[slug]/images` | `route.ts` | GET/POST/DELETE, `searchParams` | 불가 | 서버 전용 |
| `/api/admin/manual-post` | `route.ts` | POST | 불가 | 서버 전용 쓰기 |
| `/api/admin/manual-post/[slug]` | `route.ts` | GET/PATCH | 불가 | 서버 전용 |
| `/api/admin/trigger-publish-slot` | `route.ts` | POST, 쿠키 | 불가 | 서버 전용 |

`force-dynamic`이 명시된 곳은 4곳입니다: `app/admin/page.tsx`, `app/api/admin/posts/route.ts`, `app/api/admin/posts/probe/route.ts`, `app/api/media/posts/[slug]/[filename]/route.ts`. 다른 어드민 화면·API는 이 표식을 쓰지 않아도 쿠키 또는 쓰기 요청 때문에 정적 파일이 될 수 없습니다.

## 파일시스템 의존

공개 글 읽기의 디스크 경로는 `lib/posts.ts`의 `content/posts`입니다. 사이트맵과 `generateStaticParams`가 이 목록을 씁니다.

`lib/posts-live.ts`는 서버리스 런타임에서 GitHub를 먼저 봅니다. `usesRemotePostStore()`는 `VERCEL=1`, Lambda, Netlify, Cloudflare Workers일 때만 참입니다. Hetzner에서 일반 Node(`next start`)로 돌리면 이 조건에 해당하지 않아, 공개 홈·글·검색 색인은 배포 번들의 디스크 스냅샷을 읽습니다. 정적 export로 바꾸면 빌드 시점 디스크 내용이 그대로 결과가 됩니다.

`lib/enrich-post.ts`는 로컬 `/images/` 커버가 디스크에 있는지 `fs.existsSync`로 확인합니다. Cloudflare Workers에서는 이 확인을 건너뜁니다. Hetzner Node에서는 디스크 확인이 동작합니다.

어드민 저장·이미지 쓰기는 `lib/posts-admin.ts`, `lib/admin-actions.ts`, `lib/cover-admin.ts`, `lib/admin-body-images.ts`에서 파일시스템을 씁니다. 공개 SSG와 분리해야 하는 서버 기능입니다.

## 정적 전환 시 남는 차단 요소

1. 루트 `/`의 언어 분기(`proxy.ts`, `Accept-Language`).
2. ISR(`revalidate` 7200 또는 21600)과 Cloudflare R2 증분 캐시. 무R2이면 재검증 캐시를 다른 저장소로 바꾸거나, 발행 때 다시 빌드하는 순수 정적 산출로 바꿔야 합니다.
3. 글 페이지 `dynamicParams = true`. 빌드 이후 새 글은 요청 시 렌더됩니다.
4. 배포 이후 추가된 본문 이미지를 위한 rewrite와 `/api/media/...` (`force-dynamic`, `fs`, GitHub `no-store`).
5. `/api/contact` POST.
6. `/admin/**`와 `/api/admin/**` 쿠키 인증·쓰기.
7. `next/image` 최적화는 `next.config.js`에 `unoptimized`가 없습니다. `output: "export"`로 가면 기본 이미지 최적화 서버가 없습니다. 이번 감사는 빌드를 돌리지 않아 실제 빌드 오류 여부는 `NOT_RUN`입니다.

## 설계 전에 나눌 범위

- 공개 읽기(홈, 소개, 문의 화면, 개인정보, 글, 피드, 검색 색인, 사이트맵, 로봇, 배포에 포함된 이미지)는 빌드 산출물로 고정할 수 있습니다.
- 관리자, 문의 전송, 배포 이후 이미지 보완, 루트 언어 리다이렉트는 정적 파일만으로는 대체되지 않습니다.
- 새 글 반영은 `dynamicParams`와 ISR 대신 발행 후 재빌드가 필요합니다.

코드 변경은 하지 않았습니다. 직접 머지, 보호 경로 수정, 게이트 완화는 없습니다.

이 문서는 Owner 승인이나 Permit이 아닙니다.