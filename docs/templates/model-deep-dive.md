# Model Deep-Dive Format

Use for **`contentProfile: model-deep-dive`**. One **named retail model** per article — specs, real-world use, strengths/weaknesses, who should buy.

## Search intent

"Galaxy S25 review", "Dyson V15 vs worth it", "MacBook Air M3 long-term" — readers researching a **specific popular model**.

## Required content (checklist, not headings)

> **Headings are never copied from this template.** The list below is a required-content checklist, not a table of contents. Write every `##` heading in this article's own words, naming the model, the reader's situation, or the specific question that section answers. The **only** fixed heading is the FAQ heading (`## FAQ` / `## 자주 묻는 질문`). Do not reuse V1 labels such as "Editorial Overview / 편집부 개요", "At-a-glance spec sheet / 한눈에 보는 스펙", "Design & everyday use / 디자인과 실사용", "Core performance / 핵심 성능", "Strengths & weaknesses / 장점과 아쉬운 점", "Who should buy / Who should skip", "Related guides / 관련 가이드" or "Final Verdict / 최종 평가" as headings.

Cover all of the following, in an order that fits this model; merge or split
sections when the material calls for it:

1. A decision-first opener: the verdict-in-brief for this model, in prose.
2. Why this model matters now (launch wave, price drop, or category leader).
3. Do **not** include an analysis-methodology section in the body (`/about` holds the source table).
4. A spec table (MSRP band, key specs, release window) under a heading that names this model.
5. Design and everyday use — the pipeline inserts a **product figure** here (ALT + credit).
6. Category-specific performance, with `###` subsections named for the actual tests/topics; optional 2nd lifestyle/detail figure.
7. Honest strengths and weaknesses as bullets, framed around this model's trade-offs.
8. Who this model fits and who should skip it, named by reader situation.
9. One rival model only (short comparison, not a full head-to-head), heading naming both models or the point where they split.
10. **FAQ** / **자주 묻는 질문** — the one fixed heading; ≥5 `###` Q&A tied to **this model**.
11. Links to related guides under a heading specific to this category.
12. A closing buy/wait/skip recommendation, heading phrased for this model and moment.

## Visuals (mandatory for this profile)

**Priority 1 — Official Press Kit / Media Gallery** (preferred for named models)

- Use manufacturer **press release / media gallery** assets when curated in `scripts/lib/press-kit-images.mjs` (Samsung Mobile Press, Apple Newsroom, LG Newsroom, etc.).
- Only allowlisted newsroom hosts are downloaded — never scrape retail storefronts.
- Credit: “Official press image courtesy of {Brand} (Press Kit / Media Gallery)”.
- Frontmatter may include `pressKitGallery` linking to the public media page.

**Priority 2 — Official partner product photo** (Coupang Partners KO / AliExpress EN)

- The pipeline queries the official affiliate APIs and injects a **Where to buy / 구매 정보** section with partner-issued links and official product images (checked date + price note).
- This official product photo is used for the cover and body figure before any stock photo when available.

**Priority 3 — Stock fallback** (Pexels/Pixabay)

- Only when no press-kit or official partner product photo exists: use category product-cut stock with ALT naming the focus model.
- Credit discloses stock source.

**Body**: pipeline adds **1–2 figures** with descriptive **ALT** (EN+KO) and credit captions — reduces visual fatigue between long text blocks.

Do not invent image URLs or merchant links in writer output — the automation module injects official product images, affiliate links and the disclosure.

## Rules

- Title MUST include the **primary model name** (EN + KO titles).
- Body centers on the **pipeline-assigned primary model** — not a generic category roundup.
- Include **≥1 spec table**. Show editorial judgment in natural prose — do not stamp an identical `Editorial read` / `편집부 해석` label on every post.
- Mention **total cost of ownership** (filters, accessories, subscription) where relevant.
- English primary; Korean faithful translation.
