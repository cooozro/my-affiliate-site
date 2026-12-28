# Content Standards — AI Pick & Report

Absolute rules for every article. Agents and authors must follow these before publishing.

## 1. Google Content Guidelines (mandatory)

- Write **original, helpful, people-first** content — not SEO filler or copied manufacturer copy.
- Cite **verifiable specs and sources**. The site-wide analysis methodology (manufacturer specs, listed retail prices, open reviews; no seller APIs) lives on `/about` — do **not** repeat a formulaic “Analysis methodology / 분석 방법론” stump in every article body.
- No misleading claims, clickbait titles, or thin affiliate-only pages.
- Match the promise of the title in the body (E-E-A-T: experience, expertise, authority, trust).

Reference: [Google Search Essentials](https://developers.google.com/search/docs/essentials)

## 2. Editorial & monetization safety (mandatory)

**Do NOT include in markdown:**

- Ad placeholders (`<!-- ad-break -->`, “광고 영역”, empty ad divs)
- AdSense / `googlesyndication` script snippets in posts
- Invented retailer links, tracking parameters, coupon codes, or product image URLs
- Hard-sell hype or fake urgency

**Affiliate links & official images (aipick.shop is a Coupang Partners / AliExpress monetized desk):**

- Affiliate links are injected **only by the pipeline** from the official Coupang Partners Open API (KO pages) and AliExpress affiliate product query API (EN pages). Writers never type merchant URLs themselves.
- Every affiliate link must use the partner-issued URL host (`link.coupang.com`, `s.click.aliexpress.com`) with `target="_blank" rel="sponsored nofollow noopener"`.
- A clear affiliate disclosure sits at the top of **both** locales whenever affiliate links are present.
- **Meta / cross-category pages are allowed link-free.** The pipeline skips affiliate enrichment for `meta-…` topics and unregistered cross-category scenario guides (`isMetaTopicAffiliateSkip`), and the publish gate does not require an affiliate link on them (2026-12-28 policy correction, selahim_platform#780 `issuecomment-8146482089`). If a meta page already carries links, the same host / cap-2 / top-disclosure / `rel="sponsored nofollow noopener"` rules apply.
- Replenish writer keys (`DEEPSEEK_API_KEY`, `CURSOR_API_KEY`, `OPENAI_API_KEY`) are optional for publishing — they only feed automatic draft replenishment.
- Product photos come from the partner API's official image CDN first; manufacturer press-kit images next; copyright-safe stock (Pexels/Pixabay/Unsplash) only when neither is available, and the photo must match the topic.

**Do include:**

- At least **one real image** per published post (`coverImage` or inline `![alt](url)`)
- Proper **image alt text** and **credit** (partner API official image / press kit / stock license)
- About, Contact, Privacy pages (already on site)
- Substantive body (**EN ≥ 5,000 UTF-8 bytes**, **KO ≥ 2,500 characters** per published post)

Run before commit: `npm run content:validate`

## 3. SEO & indexing (mandatory)

- Unique `title` and `description` (description ≥ 50 chars) per locale
- **Professional review format:** `docs/templates/` by `contentProfile` (`buying-guide`, `head-to-head`, `scenario-guide`, `explainer`, `checklist`). See `scripts/lib/content-profiles.mjs` for rotation. **English primary;** Korean is a faithful translation. No personal operator details in posts.
- **Season-first topics:** `scripts/lib/season-topics.mjs` — spring/summer/fall/winter, school terms, and heat-season appliances (AC, purifiers) are prioritized when picking topics.
- **Varied headlines** — avoid repeating `2026 가성비 X TOP 5 — …` on every post; see `scripts/lib/editorial-standards.mjs`
- **Honest sourcing** — never claim proprietary seller APIs or fake database field names (`sale_price_usd`, `판매자 API`, etc.); cite public manufacturer specs, listed prices, and open reviews. Methodology belongs on `/about`.
- **Section variants** — each draft is assigned one of 3 H2 skeletons per content profile so posts do not share a single spine. Vary sentence structure, transitions, and table layout versus other articles on this site.
- **Unique H2 stack per article** — write headings for this article's own models, price band and question; never reuse another post's heading list. Do not stamp the fixed labels `Editorial Overview / 편집부 개요`, `Related guides / 관련 가이드`, `Final Verdict / 최종 평가`, or `Key takeaways / 핵심 정리` on every post (only the functional FAQ heading `## FAQ` / `## 자주 묻는 질문` is fixed). Do not write a topic, model pair, or shortlist an existing post already covers (last 30 days especially).
- **D2 structure band (aipick hard gate, fail-closed)** — each locale body must have **5–9 `##` (H2) headings in total**, FAQ counted as one (target 7–8); 10 or more (`H2 count 10 above the D2 band (5–9)`) or 4 or fewer is rejected at draft and at publish. Length band: **KO 4,500–14,000 characters; EN 1,800–4,500 words**. Templates list required *content blocks*, not one H2 per block — group related blocks under one `##` heading and use `###` inside. **Count before writing (planned H2 list) and after writing (`^## ` lines per locale);** if over 9, merge the weakest sections into a sibling (demote extra headings to `###`) and recount. No promotional wording (지금 구매·구매 링크·최저가·쿠폰·무료 배송·할인 코드·buy now·shop now·discount code·coupon); at most 2 affiliate links per locale (pipeline-injected). Never raise the cap to pass — the band stays 5–9.
- Both **`en.md` and `ko.md`** for every public post
- **Korean Hangul only** — no Hanja/CJK ideographs in `ko.md` (use `과대`, `독창적`, etc.). Auto-repair + validation: `scripts/lib/guardian/content-policy.mjs`
- Semantic headings (`##`, `###`), tables for comparisons, internal links where natural
- No keyword stuffing; write for readers first
- Use `liveData: true` + FX placeholders (`{{usd_krw_rate}}`, `{{krw:…}}`) when prices must stay live; write the checked-on date as the post's actual verification `date` (see below)

## 3b. SERP top-ranking structure (2026-12-21 Google page 1–2 benchmark)

Editorial results (shopping malls filtered out) share these reader-value signals; the writer prompt (`scripts/automation/writer-system-prompt.mjs` + `prompts.mjs`, source `scripts/lib/guardian/serp-insight.mjs`) requires them:

- **Quick answer first** — 3-line takeaway or at-a-glance table right after the intro (not a cloned "Editorial Overview" label)
- **Checked-on date + source footnote under every comparison/TCO table** — write the actual verification date (the post's `date`, e.g. `2026년 12월 22일` / `December 22, 2026`); use `{{today_ko}}` / `{{today_locale}}` only when a live render date is genuinely intended
- **Decision order** — what to decide first → second → third (e.g. station → mop → sensors → home layout)
- **Situation → pick → why table** — maps real home situations to a model and a one-line reason
- **Why roundups disagree** — short editorial judgment paragraph on test conditions, station tier and price snapshot
- **Weakness + "skip if" per model**, plus a **common mistakes (3–4)** section or H3 cluster
- **Worked cost math** — formula + assumptions for 1-year/3-year running cost, naming the price source and date
- **Dated third-party check** — consumer-agency test, certification or public standard with release date
- **No invented hands-on testing** — say "verified against published specs (checked <date>)"

The benchmark outline synthesizer no longer inserts an "Analysis methodology" H2 (that belongs on `/about`); it adds *How to choose by use case* and *Common mistakes and who should skip* instead.

## 4. Content policy automation

- **Writing & publish gate:** `scripts/lib/content-policy.mjs` + `scripts/lib/publish-integrity.mjs`
- **Daily full scan:** `scripts/lib/daily-content-audit-runner.mjs` (after daily 2/2 publish or KST 23:00)
- Run manually: `npm run content:daily-audit`


For posts with `liveData: true` in frontmatter, the site resolves at render time (hourly refresh):

| Placeholder | Example output |
| --- | --- |
| `{{today}}` | June 25, 2026 (legacy alias — retired 2026-12-24; write the post's verification `date` instead) |
| `{{today_ko}}` | 2026년 6월 25일 |
| `{{today_locale}}` | Locale-aware date |
| `{{usd_krw_rate}}` | Current USD/KRW (Frankfurter API) |
| `{{krw:28.9}}` | USD → KRW at live rate |

A data disclaimer is shown automatically below the cover image.

**Keep FX live; fix the checked-on date.** Do not hardcode exchange rates in `liveData` posts — keep `{{usd_krw_rate}}` / `{{krw:…}}` so the renderer shows the live rate (official-retailer fallback if the FX API is down; never an invented USD/KRW number). **Write the checked-on date as the actual date the specs were verified** (the post's `date`) — the bare `{{today}}` token was retired on 2026-12-24 and existing posts were replaced with that fixed check date. Use `{{today_ko}}` / `{{today_locale}}` only when a live render date is genuinely intended.

Every article also shows a **transparency notice**: the report is a spec + open-review cross-check, not a hands-on lab test of a physical unit.

---

## Images (free, legal)

Cover images rotate between **Pexels** and **Pixabay** by post slug (`scripts/lib/cover-image.mjs`). Set one or both keys.

### Pexels API

1. Free key: https://www.pexels.com/api/
2. Set `PEXELS_API_KEY` in `.env.local` and GitHub Secrets

### Pixabay API

1. Free key: https://pixabay.com/api/docs/ (login → API key on docs page)
2. Set `PIXABAY_API_KEY` in `.env.local` and GitHub Secrets

### Fetch command

```bash
npm run content:image -- --slug=my-post-slug --query="wireless earbuds"
# Optional force: --provider=pexels or --provider=pixabay
# Update both locales: --locale=all
```

Repeat with `--locale=ko` if alt text should differ (or edit `coverImageAlt` manually).

Images are saved to `public/images/posts/{slug}/cover.jpg` and referenced in frontmatter.

### Frontmatter fields

```yaml
coverImage: "/images/posts/my-slug/cover.jpg"
coverImageAlt: "Descriptive alt text for accessibility and SEO"
coverImageCredit: "연출된 카테고리 예시 이미지 (실제 제품 실물 사진이 아님) Photo by Name / Pexels"
coverImageProvider: "pexels"   # optional: pexels | pixabay | press-kit
liveData: true   # optional, for FX/date placeholders
```

Stock covers **must not** put a product model name in the caption. Press-kit images keep the manufacturer credit.

### Note on prior “blog automation” server

This Next.js repo does **not** include the SSH blog automation stack or its image API. Use the **Pexels script above** (or manually download from Pexels/Unsplash with attribution). Same free-license model.

---

## New post checklist

1. Create `content/posts/{slug}/en.md` and `ko.md`
2. Add cover image (`npm run content:image` or manual)
3. Use `liveData` + FX placeholders if prices matter; write the checked-on date from the post's `date`
4. `npm run content:validate`
5. `npm run build`
