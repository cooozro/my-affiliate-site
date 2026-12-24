# Checklist Format

Use for **`contentProfile: checklist`**. Fast, actionable pre-purchase checks.

## Search intent

"Things to check before buying X", "AC buying checklist", featured-snippet style lists.

## Required content (checklist, not headings)

> **Headings are never copied from this template.** The list below is a required-content checklist, not a table of contents. Write every `##` heading in this article's own words, naming the model, the reader's situation, or the specific question that section answers. The **only** fixed heading is the FAQ heading (`## FAQ` / `## 자주 묻는 질문`). Do not reuse V1 labels such as "Editorial Overview / 편집부 개요", "At-a-glance spec sheet / 한눈에 보는 스펙", "Design & everyday use / 디자인과 실사용", "Core performance / 핵심 성능", "Strengths & weaknesses / 장점과 아쉬운 점", "Who should buy / Who should skip", "Related guides / 관련 가이드" or "Final Verdict / 최종 평가" as headings.

Cover all of the following, in an order that fits the topic:

1. A decision-first opener: what this checklist prevents, in prose.
2. When to use this checklist.
3. Do **not** include an analysis-methodology section in the body (`/about` holds the source table).
4. The checklist itself — **≥7 numbered items** under a heading naming the purchase, each with:
   - **What to check**
   - **Why it matters** (2–3 sentences with a concrete example)
   - **Red flag** (what to avoid, 1–2 sentences)
5. Optional quick-reference table of spec thresholds.
6. **FAQ** / **자주 묻는 질문** — the one fixed heading; ≥3 `###` Q&A pairs.
7. Links to related guides under a heading specific to this category.
8. A closing 1–2 paragraphs summarizing priority order, heading phrased for this purchase.

## D2 heading budget (hard gate — 5–9 H2)

- Each locale body has **exactly 5–9 `##` (H2) headings in total**, FAQ counted as one (**target 7–8**); 10 or more fails the integrity gate (`H2 count 10 above the D2 band (5–9)`), 4 or fewer fails too. Use `###` for sub-topics and never raise the cap.
- The checklist items are numbered list items inside ONE H2 — never one `##` per checklist item. The numbered blocks below are content, not one H2 per item.
- Length band: **KO 4,500–14,000 characters; EN 1,800–4,500 words**. No promotional wording (지금 구매, 구매 링크, 최저가, 쿠폰, 무료 배송, 할인 코드, buy now, shop now, discount code, coupon). At most 2 affiliate links per locale (pipeline-injected).
- **Before writing** list and count the planned H2s (5–9); **after writing** count `^## ` lines in `en.md` and `ko.md`, merge the weakest sections if over 9 (demote extra headings to `###`) and recount.

## Rules

- Minimum **7** numbered checklist items (`1.`, `2.`, …)
- Minimum body: EN ≥ **5,000** UTF-8 bytes; KO ≥ **2,500** characters
- Seasonal hook in title or intro when relevant (summer AC, back-to-school, etc.)
- English primary; Korean faithful translation
