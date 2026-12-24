# Model Deep-Dive Format

Use for **`contentProfile: model-deep-dive`**. One **named retail model** per article — specs, real-world use, strengths/weaknesses, who should buy.

## Search intent

"Galaxy S25 review", "Dyson V15 vs worth it", "MacBook Air M3 long-term" — readers researching a **specific popular model**.

## Required content (checklist, not headings)

> **Headings are never copied from this template.** The list below is a required-content checklist, not a table of contents. Write every `##` heading in this article's own words, naming the model, the reader's situation, or the specific question that section answers. The **only** fixed heading is the FAQ heading (`## FAQ` / `## 자주 묻는 질문`). Do not reuse V1 labels such as "Editorial Overview / 편집부 개요", "At-a-glance spec sheet / 한눈에 보는 스펙", "Design & everyday use / 디자인과 실사용", "Core performance / 핵심 성능", "Strengths & weaknesses / 장점과 아쉬운 점", "Who should buy / Who should skip", "Related guides / 관련 가이드" or "Final Verdict / 최종 평가" as headings.

## D2 heading budget (hard gate — 5–9 H2, this is where drafts failed)

- The body must have **exactly 5–9 `##` (H2) headings in total**, FAQ counted as one. **Target 7–8.** 10 or more fails the integrity gate (`H2 count 10 above the D2 band (5–9)`) and the draft is discarded; 4 or fewer fails too. Never raise the cap — use `###` for sub-topics.
- The 12 content items below are **not 12 H2s**: group them into the 7–8 H2 plan shown here. Merge or split only while the total stays 5–9.
- Length band: **KO 4,500–14,000 characters; EN 1,800–4,500 words**. No promotional wording (지금 구매, 구매 링크, 최저가, 쿠폰, 무료 배송, 할인 코드, buy now, shop now, discount code, coupon). At most 2 affiliate links per locale (pipeline-injected).
- **Before writing:** write down the planned EN `##` headings and count them (5–9). **After writing:** count `^## ` lines in `en.md` and `ko.md` — if over 9, merge the weakest sections into a sibling (demote the extra heading to `###`) and recount; KO must mirror the EN H2 count.

### Suggested H2 plan (7–8 headings, FAQ included)

1. Verdict-first opener — who this model is for, plus why it matters now (old items 1–2)
2. Spec sheet under a heading naming this model — MSRP band, key specs, release window (old item 4)
3. Design and everyday use — the pipeline inserts a **product figure** here (old item 5)
4. Category-specific performance, with `###` subsections named for the actual tests/topics (old item 6; may merge with 3 if short)
5. Honest strengths and weaknesses as bullets, framed by reader situation — who this model fits and who should skip (old items 7–8)
6. One rival model only — short comparison, heading naming both models or the point where they split (old item 9)
7. **FAQ** / **자주 묻는 질문** — the one fixed heading; ≥5 `###` Q&A tied to **this model** (old item 10)
8. Buy / wait / skip closing recommendation + links to related guides under natural anchors (old items 11–12; related links need no own H2)

Do **not** include an analysis-methodology section in the body (`/about` holds the source table).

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
