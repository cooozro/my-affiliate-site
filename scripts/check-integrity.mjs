#!/usr/bin/env node
import { listDrafts, listSlugDirs } from "./automation/posts-fs.mjs";
import { runPublishIntegrityGate } from "./lib/publish-integrity.mjs";
import { loadState } from "./automation/state.mjs";
import { buildD2HintFromIssues } from "./lib/aipick-band-prompt.mjs";

const root = process.cwd();
const argv = process.argv.slice(2);
const flags = argv.filter((a) => a.startsWith("--"));
const positional = argv.filter((a) => !a.startsWith("--"));

const phase = flags.includes("--draft") ? "draft" : "publish";
const draftsOnly = flags.includes("--drafts-only");
// D1 B' + D2 approval contract (aipick): new/publish-target drafts are always
// enforced; --strict-v2 also enforces them on already-published legacy posts.
const strictV2 = flags.includes("--strict-v2");
const singleSlug = positional[0] ?? null;
const state = phase === "publish" ? loadState() : null;
let failed = 0;

const slugs = singleSlug
  ? [singleSlug]
  : draftsOnly
    ? listDrafts().map((d) => d.slug)
    : listSlugDirs();

for (const slug of slugs) {
  const result = runPublishIntegrityGate(root, slug, {
    phase,
    state,
    applyRepair: flags.includes("--repair"),
    strictV2,
  });
  if (!result.ok) {
    failed += 1;
    console.log(`\n--- ${slug} ---`);
    for (const e of result.errors) console.log(`  ERROR: ${e.message}`);
    for (const w of result.warnings) console.log(`  WARN: ${w.message}`);
    for (const a of result.advisories ?? []) console.log(`  ADVISORY: ${a.message}`);
    const d2Hint = buildD2HintFromIssues(result.errors.map((e) => e.message));
    if (d2Hint) console.log(`  HINT: ${d2Hint}`);
  } else if ((result.advisories ?? []).length > 0) {
    console.log(`\n--- ${slug} (legacy advisories, non-blocking) ---`);
    for (const a of result.advisories) console.log(`  ADVISORY: ${a.message}`);
  }
}

if (failed > 0) {
  console.error(`\n${failed} post(s) failed integrity [${phase}]${strictV2 ? " [strict-v2]" : ""}`);
  process.exit(1);
}

console.log(
  `All posts passed integrity gate [${phase}]${strictV2 ? " [strict-v2]" : ""}`,
);
