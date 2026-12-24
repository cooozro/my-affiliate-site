# Scenario Guide Format

Use for **`contentProfile: scenario-guide`**. **Use-case first**, products embedded per scenario.

## Search intent

"Best X for coding", "AC for studio apartment", "monitor for WFH" — long-tail scenario queries.

## Section order

1. **Editorial Overview** / **편집부 개요**
2. **Introduction** — who this guide is for
3. Do **not** include **Analysis methodology / 분석 방법론** in the body (`/about` holds the source table)
4. **## Scenario: [use case]** (≥3 scenarios) — each includes:
   - What matters in this scenario (2–3 bullets)
   - **Recommended pick** with 1–2 sentence rationale
   - **Runner-up** (optional)
   - Short comparison table if useful
5. **Quick comparison table** — all recommended picks in one view
6. **FAQ** / **자주 묻는 질문** — ≥3 `###` question/answer pairs (scenario-specific; not template filler)
7. **Related guides** / **관련 가이드**
8. **Final Verdict** / **최종 평가** — summary paragraph + optional buy/skip table

## D2 heading budget (hard gate — 5–9 H2)

- Each locale body has **exactly 5–9 `##` (H2) headings in total**, FAQ counted as one (**target 7–8**); 10 or more fails the integrity gate (`H2 count 10 above the D2 band (5–9)`), 4 or fewer fails too. Use `###` for sub-topics and never raise the cap.
- Scenario sections count toward the cap: with 3 scenario H2s, fold the overview + introduction into one H2 and put related-guide links under the closing section. The numbered items below are content, not one H2 per item.
- Length band: **KO 4,500–14,000 characters; EN 1,800–4,500 words**. No promotional wording (지금 구매, 구매 링크, 최저가, 쿠폰, 무료 배송, 할인 코드, buy now, shop now, discount code, coupon). At most 2 affiliate links per locale (pipeline-injected).
- **Before writing** list and count the planned H2s (5–9); **after writing** count `^## ` lines in `en.md` and `ko.md`, merge the weakest sections if over 9 (demote extra headings to `###`) and recount.

## Rules

- Minimum **3** scenario sections (`## Scenario:` EN / `## 시나리오:` KO)
- Each scenario must name a concrete product recommendation
- Seasonal framing encouraged (summer heat, back-to-school, etc.)
- English primary; Korean faithful translation
