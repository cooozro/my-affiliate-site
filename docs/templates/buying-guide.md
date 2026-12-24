# Buying Guide — Review Format

Use for **`contentProfile: buying-guide`**. **English is primary**; Korean (`ko.md`) is a faithful translation.

See also: `docs/CONTENT_STANDARDS.md`, `scripts/lib/editorial-standards.mjs`.

Monetization: the pipeline injects verified Coupang Partners (KO) / AliExpress (EN) listings, official product images and a top affiliate disclosure. Writers never invent merchant links or image URLs.

## Section order

Treat this as a **required-block checklist**. Paraphrase headings and rotate order using the pipeline SECTION VARIANT. Do not clone this numbered spine.

## D2 heading budget (hard gate — 5–9 H2)

- Each locale body has **exactly 5–9 `##` (H2) headings in total**, FAQ counted as one (**target 7–8**); 10 or more fails the integrity gate (`H2 count 10 above the D2 band (5–9)`), 4 or fewer fails too. Use `###` for sub-topics and never raise the cap.
- The numbered blocks below are content, **not one H2 per item**: group them into 5–9 H2s (e.g. fold the opener and introduction into one H2, keep comparison/pre-purchase checks inside a model or closing section, put related-guide links under the closing heading).
- Length band: **KO 4,500–14,000 characters; EN 1,800–4,500 words**. No promotional wording (지금 구매, 구매 링크, 최저가, 쿠폰, 무료 배송, 할인 코드, buy now, shop now, discount code, coupon). At most 2 affiliate links per locale (pipeline-injected).
- **Before writing** list and count the planned H2s (5–9); **after writing** count `^## ` lines in `en.md` and `ko.md`, merge the weakest sections if over 9 (demote extra headings to `###`) and recount.

1. A decision-first opener (optional — do not clone the same "Editorial Overview" title)
2. Introduction / 서론
3. Do **not** include **Analysis methodology / 분석 방법론** in the body (`/about` holds the source table).
4. Named-model shortlist — ≥3 real OEM models + brands; Recommended pick / 추천. Paraphrase the H2.
5. Comparison table
6. Product sections (named models)
7. Scenario / skip-risk matrix
8. **FAQ** / **자주 묻는 질문** — the one fixed heading; ≥3 `###` Q&A pairs (buying-specific; not template filler)
9. Links to related guides, heading specific to this category
10. Pre-purchase checks (numbered list, ≥3 items)
11. A closing buy/skip summary, heading phrased for this category and moment

## AdSense depth (mandatory)

- Korean body ≥ **4,500** characters (prefer 6,500+); English ≥ **5,000** UTF-8 bytes
- Show editorial judgment, a real concern, and a 3-year total-cost note in natural prose — do not stamp identical `Editorial read` / `편집부 해석` labels on every post
- Cross-check language: public specs only (`교차 검증` / `cross-checked`)
- Never ship category fluff without named models/brands
- No ad slots or AdSense placeholders

## Product section

After Strengths / Weaknesses: `**Analysis takeaway:**` / `**분석 요약:**`

## Related-guide links

Do **not** add the publication tagline in markdown — `article-layout.tsx` injects it automatically.

## Closing summary

Two-column tables: Model | Buy if / Skip if.

Paraphrase these headings per article (name the category or reader situation); only the FAQ heading stays fixed.
