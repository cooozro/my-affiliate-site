# Blog automation

Automated draft writing, publishing, and Google Search Console indexing for AI Pick & Report.

## 24/7 cloud (PC off)

| Step | Where | Schedule |
| --- | --- | --- |
| Publish check | GitHub Actions `blog-automation.yml` | Every 15 min + hourly backup + on `main` push |
| Publish draft | Same workflow | Up to 4 new/day KST (+1 legacy draft/day while legacy drafts remain); 52–180 min random gap |
| Draft replenish | Same workflow + `cursor-draft-replenish.yml` backup | Right after publish; backup every 15 min if pending |
| Indexing | Google Indexing API | On each publish |

All steps run on GitHub/Cursor cloud — **no PC, no VPS**.

### Required secrets for draft replenish

| Secret | Purpose |
| --- | --- |
| `DEEPSEEK_API_KEY` | **Preferred** — DeepSeek chat writes drafts with inlined CONTENT_STANDARDS + profile templates + FAQ/editorial modules (`scripts/automation/writer-system-prompt.mjs`) |
| `CURSOR_API_KEY` | Fallback — Cursor agent on GHA ([Dashboard → Integrations](https://cursor.com/dashboard/integrations)) |
| `OPENAI_API_KEY` | Optional last-resort JSON writer |

Optional repo Variables: `REPLENISH_PROVIDER` (`deepseek` \| `cursor` \| `openai`), `DEEPSEEK_MODEL` (default `deepseek-chat`).

Without any writer key, publish still works but draft replenish fails until a key is added.

Drafts land as `draft: true` under `content/posts/` and appear in admin **임시글 보관함** (Posts → Draft) for human Preview before auto/manual publish.

## Schedule (Korea Standard Time) — Plan A (LLM/Cursor writes, automation publishes)

| Rule | Value |
| --- | --- |
| Cron check | `blog-publish-slot.yml` every **15 minutes** (`*/15 * * * *`) + manual / Selahim dispatch |
| Publish times | **Random** — not fixed clock times |
| Gap between publishes | **Random 52–180 minutes** (minimum 52 min enforced even if two runs overlap) |
| First slot of KST day | **06:00 KST** anchor + **52–180 min** random |
| Daily cap | **4 new posts/day** + **1 legacy draft/day** while unpublished `legacyDraft: true` drafts remain (max 5/day); back to **4/day** once they are all published |
| Gemini review gate | Before publish: both `en.md` + `ko.md` must be finished editions (no stub) and pass the Gemini review (`GEMINI_API_KEY` → `GEMINI_FALLBACK_API_KEY`, model `gemini-3.5-flash-lite`, fallback `gemini-3.1-flash-lite`). Cache: `data/automation/gemini-review/<slug>.json` (hash of both editions). publish-slot pre-reviews every queued draft (`ensureQueuedDraftReviews`, CLI `--all-drafts`) so queued drafts carry a real verdict before their slot; fresh caches cost no API calls |

`data/automation/state.json` stores `nextPublishAt` (UTC ISO). Admin shows the next slot in KST.

**Draft frontmatter dates:** Buffer drafts should use `createdAt` for admin sort. Plain `date` on drafts is **display-only** — `publish-draft.mjs` overwrites it at go-live. Do **not** set future `date` on buffer drafts (that used to block the scheduler). To defer publication, set `publishAfter: YYYY-MM-DD` explicitly.

**Every day:** Sunday off was removed (2026-12-20) — publish and replenish run every day (KST) when slots are due. Low-traffic GitHub cron delay is the usual cause of “missed” slots.

**GitHub cron reliability:** Scheduled workflows can be delayed or skipped on low-traffic repos. Mitigations: (1) `blog-publish-slot.yml` every **15 minutes**, (2) catch-up logic when a slot is overdue, (3) **52 min minimum gap** enforced in `publish-draft.mjs` even if two workflows run in parallel.

**Do not** add a second scheduled publish workflow — `blog-automation.yml` only runs publish on `push` / manual dispatch (shares `git-write-main` lock with publish-slot).

**Writing** is done in **Cursor** (`draft: true`). GitHub Actions only publishes and requests Google indexing.

## Rules

- **작성:** Cursor(요미)가 `draft: true` 임시글 작성 — **OpenAI API 미사용**
- **보충:** 발행 직후 buffer < 1 → GitHub Actions가 **Cursor SDK**로 임시글 1건 작성 (PC 불필요)
- **발행:** 하루 새 글 최대 **4건** + 옛 초안(`legacyDraft: true`) 최대 1건 = 최대 5건 (GitHub Actions), 발행 간격 **52–180분 랜덤**
- **검수:** `en.md`·`ko.md` 둘 다 완성본 + 제미나이 검수 통과만 발행 후보
- **임시 보관(draft):** 항상 **1건** 대기 유지
- **콘텐츠 기준:** `docs/CONTENT_STANDARDS.md` (구글 가이드 · 애드센스 · SEO)

## Topics / categories

Rotating pool in `scripts/automation/topics.mjs` (season-first via `scripts/lib/season-topics.mjs`).

**Cross-category meta angles** (`scripts/lib/content-angles.mjs` + `scripts/lib/pick-content-plan.mjs`): after tier-1 coverage, the pipeline mixes **price-tier**, **household-type** (solo / couple / family), **capacity-band**, and **seasonal bundle** articles that span multiple product categories in one post — not one SKU per slug. Target mix: ~30% meta (tier-1), ~50% (tier-2), ~60% (format rotation).

**Writing mode A/B** (`scripts/lib/guardian/content-strategy.mjs`): ~50% stable template vs **benchmark** (Serper SERP outline). Meta angles default to **benchmark** with an embedded outline when `SERPER_API_KEY` is unavailable. Recent IDE/manual replenishes used **stable** only when benchmark fell back or was bypassed.

**Topic diversity:** `scripts/lib/topic-diversity.mjs` blocks a 3rd consecutive draft/pick with the same topic id, category, or `topicCluster` (e.g. `air-conditioning` for portable/window AC). Max **2 in a row**; history tracked in `state.json` → `topicHistory`. During **tier1-first-pass**, `taxonomyGroup` spread defers a product aisle that already has a post when another aisle still has zero coverage (e.g. robot vacuum published → stick vacuum deferred until `coffee-machines` etc. are written).

- audio (earbuds, speakers)
- smartphones, tablets
- accessories (power banks, USB-C hubs)
- peripherals (keyboards, webcams, monitors)
- smart-home, wearables, home-appliances

## Admin dashboard (aipick.shop/admin)

- **Posts sort**: (1) pending publish-queue drafts at the top, in the exact order
  `publish-draft.mjs` will pick them (`scripts/lib/publish-queue.mjs` mirrors the
  daily quota — 4 new + 1 legacy/day — and topic-diversity/taxonomy spread);
  (2) published posts newest first; (3) other drafts; (4) admin-only special
  reports (`aipick-seo-precision-report`, `adsense-seo-checklist`) at the bottom.
- **Auto refresh**: `/api/admin/posts` is `force-dynamic` + `no-store` (GitHub raw
  reads + live GA4, no cache). The dashboard polls `/api/admin/posts/probe`
  (latest `main` SHA, 1 GitHub API call) every 30s and on tab focus/visibility,
  and silently reloads only when `main` changed (publish commit, admin save…).
- **Summary cards**: draft buffer count, published post count, today's publishes,
  next slot (KST), latest publish time + latest published post.
- **Per-post performance**: GA4 page views (7d/28d) and `affiliate_click` events
  per post (header cards, Top posts, Low-performing posts, topic performance,
  and a per-row column in Posts). Live GA4 is used when
  `GA4_PROPERTY_ID` + `GOOGLE_SERVICE_ACCOUNT_JSON` are set; otherwise the last
  committed snapshot is shown.

## Performance feedback loop (GA4 → writing module)

1. Public blog pages fire a GA4 `affiliate_click` event on Coupang Partners /
   AliExpress link clicks (`components/google-analytics.tsx`).
2. Snapshot collection: `npm run performance:collect` writes
   `data/automation/post-performance.json` and
   `data/automation/performance-feedback.md` (per-post views 7d/28d, affiliate
   clicks, top/low posts, topic performance, writer feedback text). It runs:
   - daily at 07:00 KST via `.github/workflows/post-performance-daily.yml`
     (cron `0 22 * * *` + manual dispatch); if that workflow file is not yet in
     the repo, add it from the owner-side admin (GitHub App tokens cannot push
     workflow files);
   - as part of `npm run seo-audit:update` (`seo-audit-daily.yml`, Selahim
     dispatch) — it already has `GA4_PROPERTY_ID` + `GOOGLE_SERVICE_ACCOUNT_JSON`;
   - manually: `npm run performance:collect` with GA4 env set.
3. Writing module consumes it:
   - topic picker (`scripts/automation/topics.mjs` + `season-topics.mjs`) adds a
     small performance bonus for proven topics and penalizes zero-view topics;
   - `prompts.mjs` / `writer-system-prompt.mjs` / `run-cursor-replenish.mjs`
     inject the `PERFORMANCE FEEDBACK` section (structure/CTA guidance; never
     quote traffic numbers in the article body).

Secrets: `GA4_PROPERTY_ID`, `GOOGLE_SERVICE_ACCOUNT_JSON` (also needed on Vercel
for the live admin GA widgets).

## Setup (one-time)

### 1. GitHub Secrets

Repository → Settings → Secrets and variables → Actions:

| Secret | Required | Purpose |
| --- | --- | --- |
| `PEXELS_API_KEY` | Yes (cover images) | Pexels stock photos |
| `PIXABAY_API_KEY` | Yes (cover images) | Pixabay stock photos |
| `UNSPLASH_ACCESS_KEY` | Yes (cover images) | Unsplash stock photos — rotates with Pexels/Pixabay by slug |
| `GOOGLE_SERVICE_ACCOUNT_JSON` | Recommended | Indexing API URL submit |
| `CURSOR_API_KEY` | Optional (fallback) | Cursor agent writes drafts when DeepSeek key absent |
| `DEEPSEEK_API_KEY` | **Preferred** (draft replenish) | DeepSeek JSON writer + module system prompt |
| `OPENAI_API_KEY` | Optional | Last-resort OpenAI JSON writer |
| `GEMINI_API_KEY` | Recommended (publish gate) | Primary Gemini key — pre-publish review + free translation (`gemini-3.5-flash-lite`) |
| `GEMINI_FALLBACK_API_KEY` | Optional | Fallback Gemini key used automatically when the primary key fails / hits 429 |

`REPLENISH_PROVIDER` can force `deepseek` / `cursor` / `openai`. Default order: DeepSeek → Cursor → OpenAI.

### 2. GitHub Variables (optional)

| Variable | Default |
| --- | --- |
| `NEXT_PUBLIC_SITE_URL` | `https://www.aipick.shop` |

### 3. Google Search Console Indexing API

1. [Google Cloud Console](https://console.cloud.google.com/) → create project
2. Enable **Web Search Indexing API**
3. Create **Service Account** → download JSON key
4. Search Console → Settings → Users → add service account email as **Owner**
5. Paste full JSON into `GOOGLE_SERVICE_ACCOUNT_JSON` secret

Without GSC credentials, posts still publish; indexing is skipped with a warning.

### 4. Initial draft buffer

Before the first publish cron, seed **1** draft in **Cursor** (`draft: true`, en+ko per post).

## Local commands

```bash
npm run automation:status   # queue & daily counters + cursor-draft-request
npm run automation:publish  # publish oldest draft (local test)
```

## How it works (Plan A — publish-only)

```
publish-slot (GHA)     → publish oldest draft
                       → distributor.mjs (GSC + IndexNow + share pack)
                       → cursor-draft-request.json if buffer < 1
                       → commit + push → Vercel redeploy
                       → warm RSS/sitemap (120s after push)
backup (GHA)           → cursor-draft-replenish.yml every 15 min if still pending
```

**Distribution details:** `docs/DISTRIBUTION.md`

### Cursor draft replenish (automated)

After publish, `run-cursor-replenish.mjs` runs **inside GitHub Actions** using `@cursor/sdk` (local runtime on the Ubuntu runner). It reads `cursor-draft-request.json`, writes en+ko draft, fetches cover via Pexels, validates, and commits.

Manual Cursor IDE is optional — only for editing or overrides.

## Manual override

GitHub → Actions → **Blog automation** → **Run workflow** → choose task.

## Validation

Before publish, `validatePostFiles` runs a **Google content self-audit** (2,500+ chars, methodology + conclusion sections, comparison table, checklist, cover image). Thin or template-only drafts are rejected. Published posts are also checked by `npm run content:validate` on CI.
