/**
 * #780 긴급 결함 #2 — 초안 보충 프롬프트 D2 밴드(H2 5–9) 강제 지시 + 자체 점검 + 이전 실패 피드백.
 *
 * 검증 범위(게이트 완화 0):
 *   - 보충 요청 instructions / LLM 시스템·유저 프롬프트 / Cursor 보충 프롬프트 / Cursor 규칙 /
 *     프로필 템플릿 모두 H2 5–9·분량 밴드·판촉 문구 금지·제휴 링크 ≤2를 명시한다.
 *   - 이전 게이트 실패(lastFailure)를 다음 시도 프롬프트에 구체 수정 힌트와 함께 넣는다.
 *   - D2 게이트 상한은 그대로 9 (10은 차단) — 완화 없음.
 *
 * Run: node scripts/test/replenish-h2-band-prompt.test.mjs
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { buildInstructions } from "../automation/cursor-draft-request.mjs";
import { buildGenerationPrompt } from "../automation/prompts.mjs";
import { buildWriterSystemPrompt } from "../automation/writer-system-prompt.mjs";
import { buildCursorPrompt } from "../automation/run-cursor-replenish.mjs";
import {
  AIPICK_D2_BAND_LINE,
  AIPICK_D2_CHECKLIST,
  AIPICK_D2_H2_BUDGET,
  AIPICK_D2_H2_MAX,
  AIPICK_D2_H2_MIN,
  AIPICK_D2_H2_TARGET,
  AIPICK_D2_INTERNAL_LINKS_MAX,
  AIPICK_D2_INTERNAL_LINKS_MIN,
  buildD2HintFromIssues,
  ensureBandInstructions,
  formatPreviousFailureBlock,
} from "../lib/aipick-band-prompt.mjs";
import { MAX_RELATED_GUIDE_LINKS, MIN_RELATED_GUIDE_LINKS } from "../lib/related-guides.mjs";
import {
  AIPICK_D2_H2_MAX as GATE_H2_MAX,
  AIPICK_D2_H2_MIN as GATE_H2_MIN,
  evaluateAipickH2Band,
} from "../lib/publish-integrity.mjs";
import { pickSectionSkeleton, formatSkeletonForPrompt } from "../lib/variants/section-skeletons.mjs";

const ROOT = process.cwd();
const PROMPT_FILES = [
  ".cursor/rules/draft-replenish.mdc",
  "docs/CONTENT_STANDARDS.md",
  "docs/templates/buying-guide.md",
  "docs/templates/head-to-head.md",
  "docs/templates/scenario-guide.md",
  "docs/templates/explainer.md",
  "docs/templates/checklist.md",
  "docs/templates/model-deep-dive.md",
];

const FAILURE = {
  at: "2026-12-24T23:20:04.554Z",
  reason: "integrity-gate",
  slug: "2026-induction-cooktops-model-deep-dive",
  message:
    "Integrity gate failed for 2026-induction-cooktops-model-deep-dive: 2026-induction-cooktops-model-deep-dive/en.md: H2 count 10 above the D2 band (5–9) | 2026-induction-cooktops-model-deep-dive/ko.md: H2 count 10 above the D2 band (5–9)",
  issues: [
    "2026-induction-cooktops-model-deep-dive/en.md: H2 count 10 above the D2 band (5–9)",
    "2026-induction-cooktops-model-deep-dive/ko.md: H2 count 10 above the D2 band (5–9)",
  ],
};

const TOPIC = {
  id: "induction-cooktops",
  category: "kitchen",
  angle: "portable vs built-in induction: watt zones, pan compatibility, and safety locks",
  liveData: false,
};

const REQUEST = {
  status: "pending",
  needed: 2,
  contentProfile: "model-deep-dive",
  writingMode: "stable",
  toneVariant: "myth-bust",
  season: "winter",
  seasonalEvents: ["겨울·건조·난방", "연말·겨울 여행"],
  contentPlan: "product",
  templatePath: "docs/templates/model-deep-dive.md",
  slugHint: null,
  topic: TOPIC,
  lastFailure: FAILURE,
};

function assertBandBlock(text, label) {
  assert.match(text, /H2 count 5–9/, `${label}: H2 5–9 band statement missing`);
  assert.match(text, /10 or more/i, `${label}: H2 upper-cap warning missing`);
  assert.match(text, /4,?500–14,?000/, `${label}: KO length band missing`);
  assert.match(text, /1,?800–4,?500/, `${label}: EN length band missing`);
  assert.match(text, /지금 구매/, `${label}: KO promo wording list missing`);
  assert.match(text, /buy now/i, `${label}: EN promo wording list missing`);
  assert.match(text, /At most 2 affiliate links/i, `${label}: affiliate cap missing`);
  assert.match(text, /Internal links to other posts/i, `${label}: internal-link cap statement missing`);
  assert.match(text, /3–5 different published slugs|at least 3 and at most 5/i, `${label}: internal-link 3–5 band missing`);
  assert.match(text, /internal links to other posts: \d+ \(max 5\)|max 5/i, `${label}: internal-link max 5 cap missing`);
  assert.match(text, /BEFORE writing/i, `${label}: pre-write self-check missing`);
  assert.match(text, /AFTER writing/i, `${label}: post-write self-check missing`);
}

// ── 1. Constants mirror the gate (no relaxation) ──────────────────────────
{
  assert.equal(AIPICK_D2_H2_MIN, 5);
  assert.equal(AIPICK_D2_H2_MAX, 9);
  assert.equal(GATE_H2_MIN, AIPICK_D2_H2_MIN);
  assert.equal(GATE_H2_MAX, AIPICK_D2_H2_MAX);
  assert.equal(evaluateAipickH2Band(9).ok, true);
  assert.equal(evaluateAipickH2Band(10).ok, false, "H2 10 must stay blocked — gate not relaxed");
  assert.equal(evaluateAipickH2Band(4).ok, false);
  assert.match(AIPICK_D2_BAND_LINE, /H2 count 5–9/);
  assert.match(AIPICK_D2_H2_BUDGET, /awk/);
  assert.equal(AIPICK_D2_H2_TARGET, "7–8");
  // internal links to other posts: prompt cap mirrors the gate (unique slugs, max 5)
  assert.equal(AIPICK_D2_INTERNAL_LINKS_MAX, 5);
  assert.equal(AIPICK_D2_INTERNAL_LINKS_MIN, 3);
  assert.equal(AIPICK_D2_INTERNAL_LINKS_MAX, MAX_RELATED_GUIDE_LINKS);
  assert.equal(AIPICK_D2_INTERNAL_LINKS_MIN, MIN_RELATED_GUIDE_LINKS);
  assert.match(AIPICK_D2_BAND_LINE, /Internal links to other posts: 3–5 different published slugs/);
  assert.match(AIPICK_D2_BAND_LINE, /\(max 5\)/);
  assert.match(AIPICK_D2_H2_BUDGET, /at least 3 and at most 5 different post slugs/);
  assert.match(AIPICK_D2_H2_BUDGET, /6 or more distinct slugs blocks publish/);
  assert.match(AIPICK_D2_H2_BUDGET, /internal links to other posts: N \(max 5\)/);
  assert.match(AIPICK_D2_CHECKLIST, /Internal links to other posts: ___ different post slugs/);
  assert.match(AIPICK_D2_CHECKLIST, /more than 5 blocks publish/);
}

// ── 2. Replenish request instructions (cursor-draft-request.mjs) ─────────
{
  const strategy = {
    contentProfile: "model-deep-dive",
    writingMode: "stable",
    toneVariant: "myth-bust",
  };
  const text = buildInstructions(strategy, "winter", [{ label: "겨울·건조·난방" }], null);
  assertBandBlock(text, "buildInstructions");
  assert.match(text, /D2 APPROVAL BAND/);
  // legacy pending request gets the band block appended once
  const legacy = "Write one bilingual draft ... old instructions";
  const patched = ensureBandInstructions(legacy);
  assert.match(patched, /D2 APPROVAL BAND/);
  assert.equal(ensureBandInstructions(patched), patched, "ensureBandInstructions must be idempotent");
}

// ── 3. LLM writer system + user prompts ────────────────────────────────────
{
  const system = buildWriterSystemPrompt("model-deep-dive");
  assertBandBlock(system, "writer-system-prompt");
  assert.match(system, /D2 PRE-WRITE \/ POST-WRITE SELF-CHECK/);

  const user = buildGenerationPrompt(TOPIC, 2026, "model-deep-dive", {
    writingMode: "stable",
    performanceSection: "",
    previousFailure: FAILURE,
  });
  assertBandBlock(user, "buildGenerationPrompt");
  assert.ok(!/≥4 H2 sections/.test(user), "old ≥4 H2 rule must be replaced by the 5–9 D2 band");
  assert.match(user, /PREVIOUS ATTEMPT WAS REJECTED BY THE INTEGRITY GATE/);
  assert.match(user, /H2 count 10 above the D2 band/);
  assert.match(user, /Merge 1 section pair/);
  assert.match(user, /D2 band 5–9 is fixed/);
  assert.match(user, /D2 PRE-WRITE \/ POST-WRITE SELF-CHECK/);

  const clean = buildGenerationPrompt(TOPIC, 2026, "model-deep-dive", {
    writingMode: "stable",
    performanceSection: "",
  });
  assert.ok(!/PREVIOUS ATTEMPT WAS REJECTED/.test(clean), "no failure block when there is no lastFailure");
}

// ── 4. Cursor replenish prompt ─────────────────────────────────────────────
{
  const cursorPrompt = buildCursorPrompt(REQUEST);
  assertBandBlock(cursorPrompt, "buildCursorPrompt");
  assert.match(cursorPrompt, /PREVIOUS ATTEMPT WAS REJECTED BY THE INTEGRITY GATE/);
  assert.match(cursorPrompt, /H2 count 10 above the D2 band/);
  assert.match(cursorPrompt, /Merge 1 section pair/);
  assert.match(cursorPrompt, /D2 PRE-WRITE \/ POST-WRITE SELF-CHECK/);
  assert.match(cursorPrompt, /H2 count 5–9 \(`##` headings, FAQ included/);

  const withoutFailure = buildCursorPrompt({ ...REQUEST, lastFailure: undefined });
  assert.ok(!/PREVIOUS ATTEMPT WAS REJECTED/.test(withoutFailure));
}

// ── 5. Failure hint / feedback helpers ────────────────────────────────────
{
  assert.equal(formatPreviousFailureBlock(null), "");
  assert.equal(buildD2HintFromIssues(["some other issue"]), "");

  const over = buildD2HintFromIssues([
    "slug/en.md: H2 count 10 above the D2 band (5–9)",
    "slug/ko.md: H2 count 12 above the D2 band (5–9)",
  ]);
  assert.match(over, /Merge 3 section pair/);
  assert.match(over, /max 12 H2/);

  const under = buildD2HintFromIssues(["slug/ko.md: H2 count 3 below the D2 band (5–9)"]);
  assert.match(under, /Add 2/);

  const feedback = formatPreviousFailureBlock(FAILURE);
  assert.match(feedback, /PREVIOUS ATTEMPT WAS REJECTED/);
  assert.match(feedback, /en\.md: H2 count 10 above the D2 band \(5–9\)/);
  assert.match(feedback, /Merge 1 section pair/);
}

// ── 6. Templates, cursor rule, CONTENT_STANDARDS ──────────────────────────
{
  for (const rel of PROMPT_FILES) {
    const text = fs.readFileSync(path.join(ROOT, rel), "utf8");
    assert.match(text, /D2 heading budget|D2 structure band|D2 band/, `${rel}: D2 band block missing`);
    assert.match(text, /5–9/, `${rel}: H2 5–9 band missing`);
    assert.match(text, /16,?000|14,?000/, `${rel}: KO length band missing`);
    assert.match(text, /2 affiliate links|≤ 2|≤2|At most 2/i, `${rel}: affiliate cap missing`);
  }
  // model-deep-dive template: the 12-item checklist now maps to a 7–8 H2 plan
  const mdTemplate = fs.readFileSync(path.join(ROOT, "docs/templates/model-deep-dive.md"), "utf8");
  assert.match(mdTemplate, /Suggested H2 plan \(7–8 headings, FAQ included\)/);
  assert.match(mdTemplate, /not 12 H2s/i);
  const numberedH2 = mdTemplate.split("### Suggested H2 plan")[1].split("Do **not** include")[0];
  const count = (numberedH2.match(/^\d+\. /gm) ?? []).length;
  assert.ok(count >= 5 && count <= 9, `model-deep-dive plan must be 5–9 H2 (found ${count})`);
}

// ── 7. Section skeleton variants already inside the D2 band ──────────────
{
  for (const profile of [
    "buying-guide",
    "head-to-head",
    "scenario-guide",
    "explainer",
    "checklist",
    "model-deep-dive",
  ]) {
    for (const seed of ["a", "b", "c", "d", "e", "f", "2026-induction-cooktops-model-deep-dive"]) {
      const skel = pickSectionSkeleton(profile, seed);
      assert.ok(
        skel.headings.length >= 5 && skel.headings.length <= 9,
        `${profile}/${skel.key}: ${skel.headings.length} H2 outside D2 band`,
      );
      assert.match(formatSkeletonForPrompt(skel), /use this H2 order/);
    }
  }
}

console.log("replenish-h2-band-prompt.test.mjs: all tests passed");
