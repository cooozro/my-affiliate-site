/**
 * #780 — aipick approval contract D2 band / D1 B' rules shared by every draft
 * writing prompt, cursor rule and template.
 *
 * The gates themselves stay fail-closed and unchanged:
 *   - D2 H2 band 5–9: scripts/lib/guardian/publish-integrity.mjs (AIPICK_D2_H2_MIN/MAX)
 *   - D1 B': scripts/lib/affiliate-products.mjs (links ≤ 2, promo wording blocked)
 * This module only makes the writer state the same numbers up front, pre-check
 * its H2 plan, post-check the written H2 count, and see the previous gate
 * failure as concrete repair feedback.
 */

export const AIPICK_D2_H2_MIN = 5;
export const AIPICK_D2_H2_MAX = 9;
export const AIPICK_D2_H2_TARGET = "7–8";
export const AIPICK_D2_KO_CHARS = { min: 4500, max: 14000 };
export const AIPICK_D2_EN_WORDS = { min: 1800, max: 4500 };
/** Internal links to OTHER posts — unique target slugs per locale (gate: MAX_RELATED_GUIDE_LINKS). */
export const AIPICK_D2_INTERNAL_LINKS_MIN = 3;
export const AIPICK_D2_INTERNAL_LINKS_MAX = 5;

export const AIPICK_D1_PROMO_WORDS =
  "지금 구매, 구매 링크, 최저가, 쿠폰, 무료 배송, 할인 코드, buy now, shop now, discount code, coupon";

/** One-line band statement (used in request instructions and prompts). */
export const AIPICK_D2_BAND_LINE =
  `D2 APPROVAL BAND (hard gate, fail-closed — aipick): H2 count ${AIPICK_D2_H2_MIN}–${AIPICK_D2_H2_MAX} \`##\` headings per locale body, FAQ counted as one (target ${AIPICK_D2_H2_TARGET}); ` +
  `10 or more is REJECTED ("H2 count N above the D2 band (5–9)"), 4 or fewer is REJECTED too. ` +
  `Length: KO ${AIPICK_D2_KO_CHARS.min.toLocaleString("en-US")}–${AIPICK_D2_KO_CHARS.max.toLocaleString("en-US")} characters, EN ${AIPICK_D2_EN_WORDS.min.toLocaleString("en-US")}–${AIPICK_D2_EN_WORDS.max.toLocaleString("en-US")} words. ` +
  `No promotional wording (${AIPICK_D1_PROMO_WORDS}). ` +
  `At most 2 affiliate links per locale — the pipeline injects them, never write them yourself. ` +
  `Internal links to other posts: ${AIPICK_D2_INTERNAL_LINKS_MIN}–${AIPICK_D2_INTERNAL_LINKS_MAX} different published slugs per locale (unique slugs — the same link twice counts once); ` +
  `${AIPICK_D2_INTERNAL_LINKS_MAX + 1} or more blocks publish ("internal links to other posts: ${AIPICK_D2_INTERNAL_LINKS_MAX + 1} (max ${AIPICK_D2_INTERNAL_LINKS_MAX})").`;

/** Full H2 budget instruction with before/after counting steps. */
export const AIPICK_D2_H2_BUDGET =
  `D2 H2 BUDGET — HARD GATE, CHECK BEFORE AND AFTER WRITING:\n` +
  `- H2 count 5–9 per locale: exactly ${AIPICK_D2_H2_MIN}–${AIPICK_D2_H2_MAX} \`##\` (H2) headings per locale body. The FAQ heading (\`## FAQ\` / \`## 자주 묻는 질문\`) counts as one of them. Target ${AIPICK_D2_H2_TARGET}.\n` +
  `- 10 or more H2 fails the integrity gate ("H2 count 10 above the D2 band (5–9)") and the whole draft is discarded; 4 or fewer fails too. Use \`###\` for sub-topics — never promote a sub-topic to \`##\`.\n` +
  `- Templates list required CONTENT blocks, not one H2 per block: group related blocks under one \`##\` heading and use \`###\` inside it.\n` +
  `- BEFORE writing: write down the planned EN \`##\` heading list and count it — it must be ${AIPICK_D2_H2_MIN}–${AIPICK_D2_H2_MAX}. KO must mirror the same H2 count and structure.\n` +
  `- AFTER writing: count the lines starting with \`## \` in en.md and ko.md (frontmatter excluded): \`awk 'BEGIN{f=0} /^---$/{f++; next} f>=2 && /^## /{n++} END{print n}' content/posts/{slug}/en.md\`. If either is above ${AIPICK_D2_H2_MAX}, merge the weakest H2 sections into a sibling (demote the extra heading to \`###\`) and recount. If below ${AIPICK_D2_H2_MIN}, split the longest section with one new \`##\`. Recount both locales before running the integrity check.\n` +
  `- Length band: KO ${AIPICK_D2_KO_CHARS.min.toLocaleString("en-US")}–${AIPICK_D2_KO_CHARS.max.toLocaleString("en-US")} characters; EN ${AIPICK_D2_EN_WORDS.min.toLocaleString("en-US")}–${AIPICK_D2_EN_WORDS.max.toLocaleString("en-US")} words.\n` +
  `- Blocked promotional wording (case-insensitive): ${AIPICK_D1_PROMO_WORDS}. Write verdict headings and CTA sentences neutrally.\n` +
  `- At most 2 affiliate links per locale. Never type Coupang Partners / AliExpress URLs yourself — the pipeline injects up to 2 official listings after writing.\n` +
  `- Internal links to OTHER posts: at least ${AIPICK_D2_INTERNAL_LINKS_MIN} and at most ${AIPICK_D2_INTERNAL_LINKS_MAX} different post slugs per locale (\`/en/blog/<slug>\` in en.md, \`/ko/blog/<slug>\` in ko.md). The gate counts unique target slugs, so repeating one guide does not add a new link. ${AIPICK_D2_INTERNAL_LINKS_MAX + 1} or more distinct slugs blocks publish with "internal links to other posts: N (max ${AIPICK_D2_INTERNAL_LINKS_MAX})" — keep the ${AIPICK_D2_INTERNAL_LINKS_MAX} most relevant guides linked and turn any extra one into plain text.`;

/** Pre/post self-check checklist. */
export const AIPICK_D2_CHECKLIST =
  `D2 PRE-WRITE / POST-WRITE SELF-CHECK (answer each item before status "complete"):\n` +
  `[ ] PRE — Planned \`##\` headings per locale: ___ (must be ${AIPICK_D2_H2_MIN}–${AIPICK_D2_H2_MAX}; FAQ included; target ${AIPICK_D2_H2_TARGET})\n` +
  `[ ] POST — en.md \`##\` count: ___  ko.md \`##\` count: ___  (both ${AIPICK_D2_H2_MIN}–${AIPICK_D2_H2_MAX}, same structure)\n` +
  `[ ] POST — KO length: ___ chars (${AIPICK_D2_KO_CHARS.min.toLocaleString("en-US")}–${AIPICK_D2_KO_CHARS.max.toLocaleString("en-US")})  EN length: ___ words (${AIPICK_D2_EN_WORDS.min.toLocaleString("en-US")}–${AIPICK_D2_EN_WORDS.max.toLocaleString("en-US")})\n` +
  `[ ] POST — No blocked promo wording (${AIPICK_D1_PROMO_WORDS})\n` +
  `[ ] POST — Affiliate links ≤ 2 per locale (pipeline-injected only)\n` +
  `[ ] POST — Internal links to other posts: ___ different post slugs per locale (${AIPICK_D2_INTERNAL_LINKS_MIN}–${AIPICK_D2_INTERNAL_LINKS_MAX}; more than ${AIPICK_D2_INTERNAL_LINKS_MAX} blocks publish — count unique slugs, not link occurrences)\n` +
  `[ ] POST — \`node scripts/check-integrity.mjs {slug} --draft --repair\` passes with zero errors`;

const D2_ISSUE_RE = /H2 count (\d+) (above|below) the D2 band \(5–9\)/;

/**
 * Concrete repair hint for D2 H2-band findings ("" when none).
 * @param {string[]} issues
 */
export function buildD2HintFromIssues(issues) {
  const counts = [];
  for (const issue of issues ?? []) {
    const m = String(issue ?? "").match(D2_ISSUE_RE);
    if (m) counts.push({ count: Number(m[1]), where: m[2] });
  }
  if (counts.length === 0) return "";
  const over = counts.filter((c) => c.where === "above");
  const under = counts.filter((c) => c.where === "below");
  const parts = [];
  if (over.length > 0) {
    const worst = Math.max(...over.map((c) => c.count));
    const merge = worst - AIPICK_D2_H2_MAX;
    parts.push(
      `H2 fix: ${over.length} locale(s) over the cap (max ${worst} H2). ` +
        `Merge ${merge} section pair(s) — fold the weakest \`##\` sections into a sibling \`##\` and demote their extra headings to \`###\` — so at most ${AIPICK_D2_H2_MAX} \`##\` headings remain (FAQ counts as one), then recount en.md and ko.md.`,
    );
  }
  if (under.length > 0) {
    const lowest = Math.min(...under.map((c) => c.count));
    parts.push(
      `H2 fix: ${under.length} locale(s) under the floor (lowest ${lowest} H2). ` +
        `Add ${AIPICK_D2_H2_MIN - lowest} \`##\` section(s) (FAQ counts as one) by splitting the longest section, then recount en.md and ko.md.`,
    );
  }
  parts.push("The D2 band 5–9 is fixed — do not raise the cap or bypass the gate.");
  return parts.join(" ");
}

/**
 * Render the previous gate failure as repair feedback for the next attempt.
 * @param {{ at?: string, message?: string, reason?: string, issues?: string[] } | null | undefined} lastFailure
 */
export function formatPreviousFailureBlock(lastFailure) {
  if (!lastFailure || typeof lastFailure !== "object") return "";
  const issues = Array.isArray(lastFailure.issues)
    ? lastFailure.issues.filter(Boolean).map(String)
    : [];
  const message = String(lastFailure.message ?? "").trim();
  if (!message && issues.length === 0) return "";
  const lines = [
    "PREVIOUS ATTEMPT WAS REJECTED BY THE INTEGRITY GATE — you MUST fix these findings in this attempt:",
    ...issues.slice(0, 8).map((i) => `- ${i}`),
  ];
  if (issues.length === 0 && message) lines.push(`- ${message.slice(0, 600)}`);
  const hint = buildD2HintFromIssues([message, ...issues]);
  if (hint) lines.push(hint);
  lines.push(
    "Write the new draft with the D2 H2 budget respected (5–9 `##` headings, FAQ included). Do not repeat the rejected structure.",
  );
  return lines.join("\n");
}

/** Append the D2 band block to legacy request instructions that lack it. */
export function ensureBandInstructions(instructions) {
  const text = String(instructions ?? "");
  if (text.includes("D2 APPROVAL BAND")) return text;
  return `${text.trim()} ${AIPICK_D2_BAND_LINE}`.trim();
}
