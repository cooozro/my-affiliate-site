#!/usr/bin/env node
/**
 * Gemini pre-publish editorial review gate for aipick.shop.
 *
 * Reviews BOTH editions (en.md + ko.md) for:
 *   - AdSense policy risk (low-value / templated / spammy / prohibited content)
 *   - Originality (helpful content, real buying value)
 *   - Affiliate disclosure in both locales
 *   - False / exaggerated / unverifiable claims
 *   - Locale parity (both editions complete, no stub/placeholder text)
 *
 * Result is cached in data/automation/gemini-review/<slug>.json keyed by a
 * SHA-256 hash of both editions + prompt version (see scripts/lib/gemini-review-cache.mjs).
 *
 * CLI:
 *   node scripts/automation/gemini-review.mjs <slug> [--force] [--json]
 *   node scripts/automation/gemini-review.mjs --all-drafts [--json]
 *
 * Library:
 *   import { ensureGeminiReview, ensureQueuedDraftReviews } from "./gemini-review.mjs";
 */

import path from "path";
import { fileURLToPath } from "url";
import { geminiGenerate, extractJsonObject, hasGeminiApiKey } from "./gemini-client.mjs";
import { listDrafts, isNeverPublishSlug, isDraftDeferred } from "./posts-fs.mjs";
import {
  REVIEW_PROMPT_VERSION,
  buildReviewPayload,
  computeReviewHash,
  readReviewCache,
  reviewCachePath,
  writeReviewCache,
} from "../lib/gemini-review-cache.mjs";

const REVIEW_MAX_OUTPUT_TOKENS = 8192;
const REVIEW_TEMPERATURE = 0.1;
/** Safety cap per edition so one giant post cannot blow the request size. */
const REVIEW_MAX_BODY_CHARS = 120_000;

const REVIEW_SYSTEM_PROMPT = `You are the final pre-publication editorial reviewer for aipick.shop, an independent English/Korean tech and home-appliance review site.
The site was previously rejected by Google AdSense for "low value content", so every article must be original, substantive and policy-safe before it goes live.
You receive BOTH editions (English en.md and Korean ko.md) of ONE article: frontmatter title, description and the Markdown body.
Review the pair and check, in this order:
1. adsenseRisk — Google AdSense / Publisher Policies risk: prohibited or restricted topics, deceptive or spammy tactics, thin or templated boilerplate filled with keywords, unnatural repetition, misleading titles, guaranteed-results promises, doorway-style content.
2. originality — Helpful Content / E-E-A-T: concrete models, numbers, prices, comparisons, scenarios and buying advice specific to this article; not generic filler. Would a reader get real value?
3. affiliateDisclosure — a clear affiliate/ad disclosure near the top in BOTH locales plus honest editorial wording. A locale missing the disclosure the other has is an error.
4. claimAccuracy — false, exaggerated, absolute or unverifiable claims ("100% safe", "best in the world", medical/health guarantees, invented test results, numbers that contradict each other or the article's own disclosures).
5. localeParity — both editions are complete (not stubs or placeholders), cover the same article, and contain no leftover editor notes or draft markers.
Severity: "error" = must be fixed before publishing (blocks); "warning" = improvement suggestion (does not block).
verdict = "pass" only when there is no error-severity issue; otherwise "fail".
Return JSON only with exactly this shape:
{
  "verdict": "pass" | "fail",
  "summary": string (<= 300 chars, plain language),
  "checks": {
    "adsenseRisk": { "ok": boolean, "score": number 0-100, "note": string },
    "originality": { "ok": boolean, "score": number 0-100, "note": string },
    "affiliateDisclosure": { "ok": boolean, "score": number 0-100, "note": string },
    "claimAccuracy": { "ok": boolean, "score": number 0-100, "note": string },
    "localeParity": { "ok": boolean, "score": number 0-100, "note": string }
  },
  "issues": [
    { "severity": "error" | "warning", "category": "adsenseRisk" | "originality" | "affiliateDisclosure" | "claimAccuracy" | "localeParity" | "other", "locale": "en" | "ko" | "both", "detail": string, "quote": string }
  ]
}`;

function clipBody(body) {
  const text = String(body ?? "");
  if (text.length <= REVIEW_MAX_BODY_CHARS) return text;
  return `${text.slice(0, REVIEW_MAX_BODY_CHARS)}\n\n[...truncated for review: ${text.length - REVIEW_MAX_BODY_CHARS} chars omitted...]`;
}

function buildReviewUserPrompt(payload) {
  const section = (locale, edition) => {
    if (!edition) return `=== ${locale.toUpperCase()} edition (${locale}.md) ===\n[MISSING FILE]\n`;
    return [
      `=== ${locale.toUpperCase()} edition (${locale}.md) ===`,
      `TITLE: ${edition.title}`,
      `DESCRIPTION: ${edition.description}`,
      "BODY:",
      clipBody(edition.body),
      "",
    ].join("\n");
  };
  return [
    `Article slug: ${payload.slug}`,
    "",
    section("en", payload.en),
    section("ko", payload.ko),
  ].join("\n");
}

const CHECK_KEYS = [
  "adsenseRisk",
  "originality",
  "affiliateDisclosure",
  "claimAccuracy",
  "localeParity",
];

function normalizeChecks(raw) {
  const checks = {};
  for (const key of CHECK_KEYS) {
    const item = raw?.[key] ?? {};
    checks[key] = {
      ok: item.ok === true,
      score: Number.isFinite(Number(item.score))
        ? Math.max(0, Math.min(100, Math.round(Number(item.score))))
        : null,
      note: String(item.note ?? "").trim().slice(0, 500),
    };
  }
  return checks;
}

function normalizeIssues(raw) {
  if (!Array.isArray(raw)) return [];
  const issues = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const severity = item.severity === "error" ? "error" : "warning";
    const detail = String(item.detail ?? "").trim();
    if (!detail) continue;
    issues.push({
      severity,
      category: String(item.category ?? "other").trim() || "other",
      locale: ["en", "ko", "both"].includes(item.locale) ? item.locale : "both",
      detail: detail.slice(0, 600),
      quote: String(item.quote ?? "").trim().slice(0, 240),
    });
  }
  return issues;
}

export function normalizeReviewResponse(json) {
  const rawVerdict = String(json?.verdict ?? "").trim().toLowerCase();
  if (rawVerdict !== "pass" && rawVerdict !== "fail") {
    throw new Error("Gemini review response missing valid verdict (pass|fail)");
  }
  const issues = normalizeIssues(json?.issues);
  const checks = normalizeChecks(json?.checks);
  const hasError = issues.some((issue) => issue.severity === "error");
  const checksFailed = CHECK_KEYS.some((key) => checks[key].ok === false);
  const verdict = rawVerdict === "pass" && !hasError ? "pass" : "fail";
  const summary = String(json?.summary ?? "").trim().slice(0, 300);
  return {
    verdict,
    summary:
      summary ||
      (verdict === "pass"
        ? "Okay to publish."
        : "Reviewer flagged issues that must be fixed before publishing."),
    checks,
    issues,
    checksFailed,
  };
}

async function callGeminiReview(slug, payload) {
  if (!hasGeminiApiKey()) {
    throw new Error(
      "No Gemini API key set — add GEMINI_API_KEY (or GEMINI_FALLBACK_API_KEY)",
    );
  }

  const user = buildReviewUserPrompt(payload);
  const { text, model, keyRole } = await geminiGenerate({
    system: REVIEW_SYSTEM_PROMPT,
    user,
    json: true,
    temperature: REVIEW_TEMPERATURE,
    maxOutputTokens: REVIEW_MAX_OUTPUT_TOKENS,
  });

  let parsed;
  try {
    parsed = extractJsonObject(text);
  } catch (error) {
    throw new Error(
      `Gemini review JSON parse failed (${error instanceof Error ? error.message : String(error)})`,
    );
  }
  const normalized = normalizeReviewResponse(parsed);
  return { ...normalized, model, keyRole };
}

/**
 * Ensure a current Gemini review exists for the slug. Uses the hash cache and
 * only calls the API when the content changed (or `force`).
 *
 * @returns {Promise<{ ok: boolean, cached: boolean, verdict: string, summary?: string,
 *   issues?: Array<object>, checks?: object, model?: string, keyRole?: string,
 *   reviewedAt?: string, hash?: string, error?: string }>}
 */
export async function ensureGeminiReview(root, slug, options = {}) {
  const { force = false } = options;
  const payload = buildReviewPayload(root, slug);
  if (!payload.en || !payload.ko) {
    const missing = !payload.en ? "en.md" : "ko.md";
    return {
      ok: false,
      cached: false,
      verdict: "error",
      slug,
      summary: `Cannot review — missing ${missing}`,
      issues: [
        {
          severity: "error",
          category: "localeParity",
          locale: !payload.en ? "en" : "ko",
          detail: `Missing ${missing} — both editions are required before review`,
          quote: "",
        },
      ],
    };
  }

  const hash = computeReviewHash(payload);
  const cached = readReviewCache(root, slug);
  if (
    !force &&
    cached &&
    cached.hash === hash &&
    cached.promptVersion === REVIEW_PROMPT_VERSION
  ) {
    return { ...cached, ok: cached.verdict === "pass", cached: true };
  }

  let result;
  try {
    result = await callGeminiReview(slug, payload);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      cached: false,
      verdict: "error",
      slug,
      summary: `Gemini review call failed: ${message}`,
      issues: [],
      error: message,
      hash,
    };
  }

  const record = {
    slug,
    hash,
    promptVersion: REVIEW_PROMPT_VERSION,
    verdict: result.verdict,
    summary: result.summary,
    checks: result.checks,
    issues: result.issues,
    model: result.model,
    keyRole: result.keyRole,
    reviewedAt: new Date().toISOString(),
  };
  writeReviewCache(root, slug, record);
  return { ...record, ok: record.verdict === "pass", cached: false };
}

/**
 * Ensure every queued draft has a current Gemini review in the cache.
 *
 * Publish slots only review the single candidate they pick, so replenished
 * drafts used to sit with no review (and a "Gemini review missing" warning)
 * until their slot. publish-slot calls this on every run; fresh cached
 * reviews cost no API calls, only new/changed drafts are sent to Gemini.
 * Best-effort per draft: one failure never aborts the rest.
 */
export async function ensureQueuedDraftReviews(root, options = {}) {
  const drafts = Array.isArray(options.drafts) ? options.drafts : listDrafts();
  const results = [];
  let reviewed = 0;
  let cached = 0;
  let passed = 0;
  let failed = 0;

  for (const draft of drafts) {
    const slug = typeof draft === "string" ? draft : draft?.slug;
    if (!slug || isNeverPublishSlug(slug)) continue;
    let deferred = false;
    try {
      deferred = isDraftDeferred(slug);
    } catch {
      deferred = false;
    }
    if (deferred) continue;

    let result;
    try {
      result = await ensureGeminiReview(root, slug, { force: false });
    } catch (error) {
      result = {
        ok: false,
        verdict: "error",
        slug,
        summary: error instanceof Error ? error.message : String(error),
      };
    }
    const entry = {
      slug,
      ok: result.ok === true,
      verdict: result.verdict ?? "error",
      cached: result.cached === true,
      summary: result.summary ?? "",
      model: result.model ?? null,
      keyRole: result.keyRole ?? null,
      error: result.error ?? null,
    };
    results.push(entry);
    if (entry.cached) cached += 1;
    else reviewed += 1;
    if (entry.ok) {
      passed += 1;
      if (!entry.cached) {
        console.log(
          `Gemini pre-review PASS: ${slug}${entry.model ? ` (${entry.model}, ${entry.keyRole ?? "?"} key)` : ""}`,
        );
      }
    } else {
      failed += 1;
      console.error(
        `Gemini pre-review ${String(entry.verdict).toUpperCase()}: ${slug} — ${entry.summary || entry.error || "review rejected the draft"}`,
      );
    }
  }

  return { total: results.length, reviewed, cached, passed, failed, results };
}

async function main() {
  const args = process.argv.slice(2);
  const flags = args.filter((a) => a.startsWith("--"));
  const positional = args.filter((a) => !a.startsWith("--"));
  const slug = positional[0];
  const root = process.cwd();

  if (flags.includes("--all-drafts")) {
    const summary = await ensureQueuedDraftReviews(root);
    if (flags.includes("--json")) {
      console.log(JSON.stringify(summary, null, 2));
    } else {
      console.log(
        `Gemini pre-review: ${summary.total} draft(s) — ${summary.passed} pass, ${summary.failed} fail (${summary.reviewed} reviewed, ${summary.cached} cached)`,
      );
    }
    process.exit(summary.failed > 0 ? 1 : 0);
  }

  if (!slug) {
    console.error(
      "Usage: node scripts/automation/gemini-review.mjs <slug> [--force] [--json] | --all-drafts [--json]",
    );
    process.exit(1);
  }
  const result = await ensureGeminiReview(root, slug, {
    force: flags.includes("--force"),
  });

  if (flags.includes("--json")) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(
      `Gemini review ${result.verdict?.toUpperCase() ?? "ERROR"}: ${slug}${result.cached ? " (cached)" : ""}`,
    );
    if (result.summary) console.log(`  summary: ${result.summary}`);
    if (result.model) console.log(`  model: ${result.model} (${result.keyRole ?? "?"} key)`);
    for (const issue of result.issues ?? []) {
      console.log(
        `  - [${issue.severity}/${issue.category}/${issue.locale}] ${issue.detail}`,
      );
    }
    if (result.error) console.log(`  error: ${result.error}`);
    console.log(`  cache: ${path.relative(root, reviewCachePath(root, slug))}`);
  }

  process.exit(result.ok ? 0 : 1);
}

const isCli =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isCli) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
