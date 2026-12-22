/**
 * SERP top-ranking reader-value module (2026-12-21 benchmark) — offline checks.
 * Run: node --test scripts/test/serp-insight.test.mjs
 */
import assert from "node:assert/strict";
import test from "node:test";
import {
  SERP_EVIDENCE_GUIDE,
  SERP_EVIDENCE_USER_RULES,
  SERP_INSIGHT_VERSION,
  auditSerpAlignment,
  extractSerpPatterns,
} from "../lib/guardian/serp-insight.mjs";
import { synthesizeUniqueOutline } from "../lib/guardian/serp-benchmark.mjs";
import { formatOutlineForPrompt } from "../lib/guardian/content-strategy.mjs";
import { buildWriterSystemPrompt } from "../automation/writer-system-prompt.mjs";

test("SERP governance strings carry the 10 reader-value signals", () => {
  assert.equal(SERP_INSIGHT_VERSION, "2026-12-21");
  for (const needle of [
    "Quick answer first",
    "Checked-on date + source under every table",
    "Decision order",
    "Situation → pick → why table",
    "Why roundups disagree",
    'Weakness + "skip if" per model',
    "Common mistakes",
    "Worked cost math",
    "Dated third-party check",
    "No fake experience",
  ]) {
    assert.ok(SERP_EVIDENCE_GUIDE.includes(needle), needle);
  }
  for (const no of ["14.", "15.", "16.", "17.", "18.", "19."]) {
    assert.ok(SERP_EVIDENCE_USER_RULES.includes(no), no);
  }
});

test("writer system prompt includes SERP module and keeps the methodology ban", () => {
  const prompt = buildWriterSystemPrompt("buying-guide");
  assert.ok(prompt.includes("SERP top-ranking reader-value module"));
  assert.ok(prompt.includes("Checked-on date + source under every table"));
  assert.ok(prompt.includes("Analysis methodology / 분석 방법론 stump (belongs on /about)"));
});

test("extractSerpPatterns summarizes question/list/date cues", () => {
  const items = [
    { title: "2026년 12월 기준 가성비 공기청정기 TOP 3 비교: 유지비·소음 총정리" },
    { title: "2026년 12월 기준 로봇청소기 추천 BEST 7 | 상황별 비교" },
  ];
  const sourceHeadings = [
    { title: "a", h2: ["왜 추천 글이 다른가요?", "청정 면적은 얼마나", "1년 필터값"], h3: ["호환필터 써도 될까?"] },
  ];
  const patterns = extractSerpPatterns(items, sourceHeadings);
  assert.ok(patterns.counts.questionHeadings >= 2);
  assert.ok(patterns.counts.listicleTitles >= 1);
  assert.ok(patterns.counts.comparisonTitles >= 2);
  assert.ok(patterns.counts.datedTitles >= 2);
  assert.ok(patterns.signals.length >= 2);
});

test("auditSerpAlignment flags a thin body and passes a rich body", () => {
  const thin = "## 모델 소개\n\n좋은 제품입니다. 가격은 저렴합니다.";
  const thinResult = auditSerpAlignment(thin);
  assert.ok(thinResult.score < 4, JSON.stringify(thinResult));

  const rich = `## 빠른 답: 내 집에 맞는 모델

3줄 요약: 원룸은 샤오미 4 컴팩트, 거실 13평은 위닉스 제로S, 냄새까지 잡으려면 삼성 블루스카이 3100입니다.
먼저 적용 면적을 정하고, 다음으로 센서, 마지막으로 필터 유지비 순으로 고르세요.

| 제품 | 적용 면적 | 가격 |
| --- | --- | --- |
| 샤오미 4 컴팩트 | 16~27㎡ | 117,800원 |
| 위닉스 제로S | 43.1㎡ | 157,340원 |

Checked 2026-12-21 · manufacturer specs and listed retail prices · prices may change.

## 상황별 추천
반려동물이 있는 집은 가스 센서가 있는 모델이 맞습니다. 아쉬운 점은 필터비가 비싸다는 점이며, 예산이 10만 원대라면 비추천합니다.

## 흔한 실수와 1년 유지비 계산
흔한 실수는 최대 풍량만 보는 것입니다. 연간 유지비 = 필터 가격 21,000원 × 1회 + 27W × 8시간 × 365일 ÷ 1000 × 260원 = 41,000원입니다. 한국소비자원 2026년 7월 시험 결과도 함께 확인했습니다.
`;
  const richResult = auditSerpAlignment(rich);
  assert.ok(richResult.score >= 4, JSON.stringify(richResult));
  assert.ok(richResult.checks.quickAnswer);
  assert.ok(richResult.checks.datedTableNote);
  assert.ok(richResult.checks.situationPick);
  assert.ok(richResult.checks.commonMistakes);
  assert.ok(richResult.checks.workedCostMath);
  assert.ok(richResult.checks.thirdPartyCitation);
});

test("benchmark outline no longer stamps Analysis methodology and adds reader-value H2s", () => {
  const sourceHeadings = [
    {
      title: "공기청정기 추천",
      h2: ["적용 면적 고르기", "필터·센서 비교", "유지비 계산", "자주 묻는 질문"],
      h3: ["CA 인증이란", "호환 필터 주의"],
    },
  ];
  const outline = synthesizeUniqueOutline({
    sourceHeadings,
    contentProfile: "buying-guide",
    toneVariant: "data-driven",
    topicAngle: "공기청정기 구매가이드",
  });
  const h2s = outline.sections.map((s) => s.h2).join(" | ");
  assert.ok(!/analysis methodology/i.test(h2s), h2s);
  assert.ok(/how to choose by use case/i.test(h2s), h2s);
  assert.ok(/common mistakes and who should skip/i.test(h2s), h2s);
  assert.ok(outline.sections.length <= 7);
});

test("formatOutlineForPrompt renders SERP patterns when present", () => {
  const text = formatOutlineForPrompt({
    toneVariant: "data-driven",
    keyword: "공기청정기 추천",
    sections: [{ h2: "Quick answer", h3: ["Situation → pick → why"] }],
    serpPatterns: { signals: ["question-form headings (FAQ/PAA style)", "dated check/update cue in title"] },
  });
  assert.ok(text.includes("SERP editorial patterns"));
  assert.ok(text.includes("question-form headings"));
});
