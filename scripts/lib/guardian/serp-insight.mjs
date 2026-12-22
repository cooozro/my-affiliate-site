/**
 * SERP top-ranking reader-value module — benchmarked 2026-12-21 against
 * Google page 1–2 editorial results (shopping malls excluded).
 *
 * Inputs studied: Korean review blogs (what2buy, it-girl, livingpolicylab,
 * kloudpick, homeprice, hongiroun) and English editorial reviews (TechRadar,
 * calculatepilot, getwealthcalc, cdvalet). Shared signals that our writing
 * prompts did not yet require:
 *   1. 3-line takeaway / at-a-glance table right after the intro
 *   2. "Checked <date> · source" footnote under every comparison table
 *   3. explicit decision order (decide X → Y → Z)
 *   4. situation → pick → reason table
 *   5. why roundups disagree (editorial judgment paragraph)
 *   6. per-model weakness + "skip if" condition
 *   7. common mistakes section
 *   8. worked cost math with formula and assumptions
 *   9. dated third-party test/standard citation
 *  10. no invented hands-on experience — say what was cross-checked and when
 *
 * This module only adds prompt guidance and an offline audit helper.
 * It never relaxes an existing gate.
 */

export const SERP_INSIGHT_VERSION = "2026-12-21";
export const SERP_ALIGNMENT_MIN_SIGNALS = 4;

export const SERP_EVIDENCE_GUIDE = `
## SERP top-ranking reader-value module (Google page 1–2 editorial benchmark, ${SERP_INSIGHT_VERSION})

Top-ranking Korean/English review posts beat ours on reader-value signals, not keyword density. Apply these without copying their prose and without adding an "Analysis methodology / 분석 방법론" stump:

1. **Quick answer first.** Right after the intro (before the first product H2), give a 3-line takeaway or a compact at-a-glance table that answers "which one for me". Write it in your own words — do not clone the pipeline's "Editorial overview" label.
2. **Checked-on date + source under every table.** Each comparison or cost table gets a one-line footnote: "Checked <date> · manufacturer specs / listed retail prices · prices may change." When \\\`liveData: true\\\`, use \\\`{{today}}\\\` / \\\`{{today_ko}}\\\` placeholders — never hardcode dates or FX rates.
3. **Decision order.** Tell the reader what to decide first, second, third (e.g. dock/station type → mop type → sensors → home layout) before naming models.
4. **Situation → pick → why table.** One table mapping real situations (studio, pets, high thresholds, budget cap, parents' home) to a pick and a one-line reason.
5. **Why roundups disagree.** One short paragraph explaining why other lists rank differently (test conditions, station tier, price snapshot) and what this report optimizes for.
6. **Weakness + "skip if" per model.** Every named model carries a real limitation and an explicit "who should skip" condition — not only strengths.
7. **Common mistakes (3–4).** A short section or H3 cluster on what buyers get wrong (e.g. reading max Pa only, ignoring threshold height, forgetting consumable cost).
8. **Worked cost math.** Show formula + assumptions for running cost: consumable price × changes/year + rated W × hours/day × 365 ÷ 1000 × unit rate. Name the price source and the date checked.
9. **Dated third-party check.** Cite a public test, certification or consumer-agency release with its date when it changes the recommendation.
10. **No fake experience.** Write "verified against published specs / cross-checked on <date>" — never claim you tested a physical unit unless the pipeline actually did.
`.trim();

/** Short rules injected into the per-article generation prompt. */
export const SERP_EVIDENCE_USER_RULES = `
SERP top-ranking reader-value signals (Google page 1–2 editorial benchmark ${SERP_INSIGHT_VERSION} — mandatory):
14. Quick answer: after the intro and before the first product H2, add a 3-line takeaway or at-a-glance table answering "which one for me". Do not clone the template's "Editorial Overview" heading.
15. Table evidence: every comparison/TCO table gets a footnote with the check date, source (manufacturer specs / listed retail price) and a price-may-change note. Use liveData placeholders when liveData is true.
16. Decision order + situation table: tell the reader what to decide first (e.g. station → mop → sensor → home layout) and include one "situation → pick → why" table.
17. Editorial judgment: explain briefly why other roundups rank differently and what this report optimizes for; add one real weakness and an explicit "skip if" per model.
18. Common mistakes + worked cost math: add 3–4 common buying mistakes and show the running-cost formula with assumptions (consumable price source + date).
19. Trust: cite third-party tests/certifications with their release date where relevant. Never claim hands-on testing; say "verified against published specs (checked <date>)".
`.trim();

const QUESTION_RE = /^(?:how|what|why|when|which|can|is|do|does|should|are)\b|\?|(?:까요|나요|인가요|할까요)\s*$/i;
const LISTICLE_RE = /(?:\b\d+\s*(?:가지|개|선|종|단계|tips?|ways?|things?|reasons?|picks?|models?)\b|TOP\s*\d+|top\s+\d+|best\s+\d+)/i;
const COMPARISON_RE = /비교|vs\.?|versus|차이|대조|head[- ]to[- ]head|compare|comparison/i;
const GUIDE_RE = /방법|가이드|how\s+to|guide|설정|등록|신청|예약|체크리스트|checklist/i;
const DATED_CUE_RE = /(?:20\d{2}년\s*\d{1,2}월|20\d{2}[.\-/]\d{1,2}|as\s+of\b|기준\b|checked|업데이트|updated)/i;

/**
 * Summarize reader-value patterns present in filtered SERP items/headings.
 * @param {Array<{title?:string, snippet?:string}>} items
 * @param {Array<{title?:string, h2?:string[], h3?:string[]}>} sourceHeadings
 */
export function extractSerpPatterns(items = [], sourceHeadings = []) {
  const titles = items.map((item) => String(item?.title ?? "").trim()).filter(Boolean);
  const headings = sourceHeadings.flatMap((source) => [
    ...(source?.h2 ?? []),
    ...(source?.h3 ?? []),
  ]);
  const allTitles = [...titles, ...headings];

  const questionHeadings = headings.filter((h) => QUESTION_RE.test(String(h).trim()));
  const listicleTitles = titles.filter((t) => LISTICLE_RE.test(t));
  const comparisonTitles = titles.filter((t) => COMPARISON_RE.test(t));
  const guideTitles = titles.filter((t) => GUIDE_RE.test(t));
  const datedTitles = allTitles.filter((t) => DATED_CUE_RE.test(t));

  const signals = [];
  if (questionHeadings.length >= 2) signals.push("question-form headings (FAQ/PAA style)");
  if (listicleTitles.length >= 2) signals.push("numbered listicle / picks framing");
  if (comparisonTitles.length >= 2) signals.push("comparison / vs framing");
  if (guideTitles.length >= 2) signals.push("how-to / checklist framing");
  if (datedTitles.length >= 2) signals.push("dated check/update cue in title");

  return {
    version: SERP_INSIGHT_VERSION,
    counts: {
      items: titles.length,
      questionHeadings: questionHeadings.length,
      listicleTitles: listicleTitles.length,
      comparisonTitles: comparisonTitles.length,
      guideTitles: guideTitles.length,
      datedTitles: datedTitles.length,
    },
    signals,
    samples: {
      questionHeadings: questionHeadings.slice(0, 4),
      titles: titles.slice(0, 5),
    },
  };
}

const DATE_NOTE_RE =
  /(?:20\d{2}년\s*\d{1,2}월\s*\d{1,2}일|20\d{2}[.\-/]\d{1,2}[.\-/]\d{1,2}|as\s+of\s+[A-Z][a-z]+\s+\d{1,2},\s*20\d{2}|checked\s+(?:on|as\s+of)|확인\s*(?:일|기준)|기준\s*\d{1,2}월|\{\{\s*today)/i;
const QUICK_ANSWER_RE = /(?:3줄\s*요약|세\s*줄\s*요약|한눈에|핵심\s*요약|quick\s+answer|at\s+a\s+glance|key\s+takeaways?|tl;?dr|bottom\s+line)/i;
const TABLE_NOTE_RE = /(?:달라질\s*수\s*있|변동\s*(?:가능|될\s*수)|may\s+change|can\s+(?:change|vary)|subject\s+to\s+change|prices?\s+vary|checked\s+(?:on|as\s+of)|확인\s*기준)/i;
const SITUATION_RE = /(?:상황별|이런\s*분|원룸|반려동물|문턱|부모님|예산|situation|who\s+it(?:'| i)s\s+for|best\s+for)/i;
const DECISION_ORDER_RE = /(?:먼저|첫\s*번째|1단계|우선\s*결정|고르는\s*순서|선택\s*순서|결정\s*순서|first\s+decide|decide\s+first|step\s+1[.:]|1\)\s*)/i;
const MISTAKES_RE = /(?:흔한\s*(?:실수|오해)|자주\s*하는\s*실수|살\s*때\s*실수|common\s+mistakes?|buyer\s+mistakes|myth)/i;
const SKIP_RE = /(?:아쉬운\s*점|비추천|맞지\s*않|추천하지\s*않|이런\s*분은\s*패스|who\s+should\s+skip|skip\s+if|don't\s+buy\s+if)/i;
const WORKED_MATH_RE = /(?:계산(?:식|하면|해\s*보면)|연간\s*(?:유지비|필터비|전기료)|1년\s*(?:유지비|총비용)|3년\s*(?:유지비|총비용|TCO)|×\s*\d+|\*\s*\d+|\bworked\s+example\b|formula)/i;
const THIRD_PARTY_RE = /(?:한국소비자원|소비자원|공정거래위원회|에너지공단|공인\s*시험|인증|certification|consumer\s+(?:agency|watchdog)|tested\s+by|lab\s+test)/i;

/**
 * Offline audit of a Markdown article body against the SERP reader-value signals.
 * Advisory helper only — does not replace any existing integrity gate.
 * @param {string} markdown
 */
export function auditSerpAlignment(markdown = "") {
  const text = String(markdown || "");
  const hasTable = /\|\s*-{3,}\s*\|/.test(text) || /<table\b/i.test(text);

  const checks = {
    quickAnswer: QUICK_ANSWER_RE.test(text),
    datedTableNote: hasTable && DATE_NOTE_RE.test(text) && TABLE_NOTE_RE.test(text),
    situationPick: hasTable && SITUATION_RE.test(text),
    decisionOrder: DECISION_ORDER_RE.test(text),
    commonMistakes: MISTAKES_RE.test(text),
    skipConditions: SKIP_RE.test(text),
    workedCostMath: WORKED_MATH_RE.test(text) && /\d/.test(text),
    thirdPartyCitation: THIRD_PARTY_RE.test(text),
  };
  const signals = Object.keys(checks).filter((key) => checks[key]);
  const missing = Object.keys(checks).filter((key) => !checks[key]);
  return {
    version: SERP_INSIGHT_VERSION,
    score: signals.length,
    checks,
    signals,
    missing,
  };
}
