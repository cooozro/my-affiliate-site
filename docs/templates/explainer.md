# Explainer Format

Use for **`contentProfile: explainer`**. Educational authority content — specs, myths, glossary.

## Search intent

"What is BTU", "LDAC vs AAC", "mAh vs Wh" — informational queries that support buying guides.

## Required content (checklist, not headings)

> **Headings are never copied from this template.** The list below is a required-content checklist, not a table of contents. Write every `##` heading in this article's own words, naming the model, the reader's situation, or the specific question that section answers. The **only** fixed heading is the FAQ heading (`## FAQ` / `## 자주 묻는 질문`). Do not reuse V1 labels such as "Editorial Overview / 편집부 개요", "At-a-glance spec sheet / 한눈에 보는 스펙", "Design & everyday use / 디자인과 실사용", "Core performance / 핵심 성능", "Strengths & weaknesses / 장점과 아쉬운 점", "Who should buy / Who should skip", "Related guides / 관련 가이드" or "Final Verdict / 최종 평가" as headings.

Cover all of the following, in an order that fits the concept:

1. A decision-first opener: the short answer, in prose.
2. The question this article answers and why it comes up.
3. Do **not** include an analysis-methodology section in the body (`/about` holds the source table).
4. The core explanation — 2–3 `##` sections breaking down the concept, each heading naming the sub-question it answers.
5. At least one comparison or reference table.
6. **FAQ** / **자주 묻는 질문** — the one fixed heading; ≥5 Q&A pairs (`###` per question).
7. Links to related buying guides on this site, under a heading specific to this topic.
8. Key takeaways as a numbered list (≥3 items), heading phrased for this concept.

## D2 heading budget (hard gate — 5–9 H2)

- Each locale body has **exactly 5–9 `##` (H2) headings in total**, FAQ counted as one (**target 7–8**); 10 or more fails the integrity gate (`H2 count 10 above the D2 band (5–9)`), 4 or fewer fails too. Use `###` for sub-topics and never raise the cap.
- The core explanation's 2–3 sections count toward the cap: with 3 core H2s, fold the opener + question into one H2 and put key takeaways or related-guide links under the closing heading. The numbered items below are content, not one H2 per item.
- Length band: **KO 4,500–14,000 characters; EN 1,800–4,500 words**. No promotional wording (지금 구매, 구매 링크, 최저가, 쿠폰, 무료 배송, 할인 코드, buy now, shop now, discount code, coupon). At most 2 affiliate links per locale (pipeline-injected).
- **Before writing** list and count the planned H2s (5–9); **after writing** count `^## ` lines in `en.md` and `ko.md`, merge the weakest sections if over 9 (demote extra headings to `###`) and recount.

## Rules

- Minimum **5** FAQ entries
- Link to at least one `buying-guide` or `scenario-guide` on this site in Related guides
- No fake API claims; cite public specs and standards
- English primary; Korean faithful translation
