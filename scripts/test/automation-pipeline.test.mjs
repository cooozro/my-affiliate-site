/**
 * Offline checks for the 2026-12-20 aipick auto-publish pipeline:
 *  - 4 new + 1 legacy draft/day cap helpers
 *  - every-day calendar + 52–180 min random gap
 *  - both-locale completion gate
 *  - Gemini review cache / gate / key fallback
 *
 * Run: node scripts/test/automation-pipeline.test.mjs
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const schedule = await import("../lib/publish-schedule.mjs");
const completion = await import("../lib/post-completion.mjs");
const cache = await import("../lib/gemini-review-cache.mjs");
const review = await import("../automation/gemini-review.mjs");
const geminiClient = await import("../automation/gemini-client.mjs");

// Gemini model fallback order: retired 2.5-flash-lite (404) removed,
// live 3.1-flash-lite directly after the 3.5-flash-lite preferred model.
{
  const prevModel = process.env.GEMINI_MODEL;
  delete process.env.GEMINI_MODEL;
  const candidates = geminiClient.geminiModelCandidates();
  if (prevModel === undefined) delete process.env.GEMINI_MODEL;
  else process.env.GEMINI_MODEL = prevModel;
  assert.equal(candidates[0], "gemini-3.5-flash-lite");
  assert.equal(candidates[1], "gemini-3.1-flash-lite");
  assert.ok(!candidates.includes("gemini-2.5-flash-lite"), "retired 2.5-flash-lite must be gone");
}

// ---------- 1. schedule: everyday publish + caps ----------
assert.equal(schedule.MAX_PUBLISH_PER_DAY, 4);
assert.equal(schedule.MAX_LEGACY_PUBLISH_PER_DAY, 1);
assert.equal(schedule.MIN_PUBLISH_GAP_MINUTES, 52);
assert.equal(schedule.MAX_PUBLISH_GAP_MINUTES, 180);
assert.equal(schedule.isAipickPublishCalendarDay(new Date("2026-12-20T03:00:00Z")), true, "Sunday is a publish day");
assert.equal(schedule.isAipickPublishCalendarDay(new Date("2026-12-21T03:00:00Z")), true, "Monday is a publish day");

assert.equal(schedule.dailyPublishLimit({ legacyRemaining: false }), 4);
assert.equal(schedule.dailyPublishLimit({ legacyRemaining: true }), 5);
// +1 slot only when a legacy draft is queued or already published today
assert.equal(schedule.resolveEffectiveDailyCap({ legacyRemaining: true, legacyInQueue: false, legacyToday: 0 }), 4);
assert.equal(schedule.resolveEffectiveDailyCap({ legacyRemaining: true, legacyInQueue: true, legacyToday: 0 }), 5);
assert.equal(schedule.resolveEffectiveDailyCap({ legacyRemaining: true, legacyInQueue: false, legacyToday: 1 }), 5);
assert.equal(schedule.resolveEffectiveDailyCap({ legacyRemaining: false, legacyInQueue: false, legacyToday: 0 }), 4);
assert.equal(schedule.getDailyPublishCap({ dailyPublishCap: 5 }), 5);
assert.equal(schedule.getDailyPublishCap({}), 4);

// Random gap is always >= 52 minutes and <= 180 minutes
for (let i = 0; i < 500; i += 1) {
  const gap = schedule.randomPublishGapMs();
  assert.ok(gap >= 52 * 60_000, `gap ${gap} < 52min`);
  assert.ok(gap <= 180 * 60_000, `gap ${gap} > 180min`);
  const first = schedule.randomFirstSlotOffsetMs();
  assert.ok(first >= 52 * 60_000 && first <= 180 * 60_000);
}

// 4th publish of the day (cap 4) schedules next day's first slot
{
  const state = { publishCountToday: 4, dailyPublishCap: 4, nextPublishAt: null, scheduledGapHours: null };
  schedule.scheduleNextPublishAfterSuccess(state);
  const next = new Date(state.nextPublishAt);
  // Next KST day's first slot: 06:00 KST anchor + 52–180 min (date-relative, not fixed).
  const kstNow = new Date(Date.now() + 9 * 3600_000);
  const anchorUtc =
    Date.UTC(kstNow.getUTCFullYear(), kstNow.getUTCMonth(), kstNow.getUTCDate() + 1, 6, 0, 0) -
    9 * 3600_000;
  assert.ok(next.getTime() >= anchorUtc + 52 * 60_000 - 1000, `next=${state.nextPublishAt}`);
  assert.ok(next.getTime() <= anchorUtc + 180 * 60_000 + 1000, `next=${state.nextPublishAt}`);
}

// With a legacy slot (cap 5) the 4th publish still schedules a 5th slot today (52–180 min later)
{
  const state = { publishCountToday: 4, dailyPublishCap: 5, nextPublishAt: null, scheduledGapHours: null };
  const before = Date.now();
  schedule.scheduleNextPublishAfterSuccess(state);
  const next = new Date(state.nextPublishAt).getTime();
  assert.ok(next >= before + 52 * 60_000 - 1000, "5th slot respects 52min gap");
  assert.ok(next <= Date.now() + 180 * 60_000 + 1000, "5th slot <= 180min");
}

// First slot of day: 06:00 KST anchor + 52–180 min → 21:52Z..00:00Z (prev day UTC)
{
  const from = new Date("2026-12-19T20:00:00Z"); // 05:00 KST 2026-12-20
  const state = { nextPublishAt: null, scheduledGapHours: null };
  schedule.scheduleFirstPublishOfDay(state, from);
  const next = new Date(state.nextPublishAt).getTime();
  assert.ok(next >= new Date("2026-12-19T21:52:00Z").getTime(), `first=${state.nextPublishAt}`);
  assert.ok(next <= new Date("2026-12-20T00:00:00Z").getTime(), `first=${state.nextPublishAt}`);
}

// Later slots of a multi-post day are not pulled earlier by reconcileOverduePublishSlot
{
  const from = new Date("2026-12-20T07:00:00Z"); // 16:00 KST
  const state = {
    publishDateKst: "2026-12-20",
    publishCountToday: 1,
    dailyPublishCap: 4,
    nextPublishAt: new Date("2026-12-20T08:00:00Z").toISOString(),
  };
  assert.equal(schedule.reconcileOverduePublishSlot(state, from), false);
}

// ---------- 2. both-locale completion gate ----------
const root = fs.mkdtempSync(path.join(os.tmpdir(), "aipick-pipeline-"));
const slug = "2026-test-post";
const postDir = path.join(root, "content", "posts", slug);
fs.mkdirSync(postDir, { recursive: true });

const longEn =
  "## Overview\n\n" +
  "Concrete buying guidance with prices, models, wattage numbers and tradeoffs. ".repeat(90) +
  "\n\n## Verdict\n\nFinal recommendation.\n";
const longKo =
  "## 개요\n\n" +
  "구체적인 가격과 모델, 와트 수, 장단점을 담은 구매 가이드 문장입니다. ".repeat(70) +
  "\n\n## 결론\n\n최종 추천.\n";

function writePost(en, ko) {
  fs.writeFileSync(
    path.join(postDir, "en.md"),
    `---\ntitle: 'Test article'\ndescription: 'A complete English description for the test post.'\ndraft: true\n---\n\n${en}`,
  );
  fs.writeFileSync(
    path.join(postDir, "ko.md"),
    `---\ntitle: '테스트 글'\ndescription: '테스트 게시물의 완성된 한국어 설명입니다.'\ndraft: true\n---\n\n${ko}`,
  );
}

// Stub translations block publish
writePost(
  "> Editor's note: This English edition is still in draft. The Korean edition is published.",
  longKo,
);
let issues = completion.auditPostLocaleCompletion(root, slug);
assert.ok(issues.some((m) => m.includes("en.md")), "EN stub must be flagged");
assert.equal(completion.isPostLocalesComplete(root, slug), false);

writePost(longEn, "> 편집부 안내: 이 글의 한국어판은 아직 초안 단계입니다.");
issues = completion.auditPostLocaleCompletion(root, slug);
assert.ok(issues.some((m) => m.includes("ko.md")), "KO stub must be flagged");

// Both editions finished
writePost(longEn, longKo);
assert.deepEqual(completion.auditPostLocaleCompletion(root, slug), []);

// ---------- 3. Gemini review cache + gate ----------
let gate = cache.evaluateGeminiReviewGate(root, slug);
assert.equal(gate.ok, false);
assert.ok(gate.issues[0].includes("Gemini review missing"));

const payload = cache.buildReviewPayload(root, slug);
const hash = cache.computeReviewHash(payload);
cache.writeReviewCache(root, slug, {
  slug,
  hash,
  promptVersion: cache.REVIEW_PROMPT_VERSION,
  verdict: "pass",
  summary: "ok",
  checks: {},
  issues: [],
  model: "gemini-3.5-flash-lite",
  keyRole: "primary",
  reviewedAt: new Date().toISOString(),
});
assert.equal(cache.evaluateGeminiReviewGate(root, slug).ok, true);

// Editing KO body makes the cached review stale
fs.writeFileSync(
  path.join(postDir, "ko.md"),
  `---\ntitle: '테스트 글'\ndescription: '테스트 게시물의 완성된 한국어 설명입니다.'\ndraft: true\n---\n\n${longKo}\n추가 문장.`,
);
gate = cache.evaluateGeminiReviewGate(root, slug);
assert.equal(gate.ok, false);
assert.ok(gate.issues[0].includes("stale"));

// Failed review blocks
cache.writeReviewCache(root, slug, {
  slug,
  hash: cache.computeReviewHash(cache.buildReviewPayload(root, slug)),
  promptVersion: cache.REVIEW_PROMPT_VERSION,
  verdict: "fail",
  summary: "AdSense risk",
  issues: [{ severity: "error", category: "affiliateDisclosure", locale: "both", detail: "no disclosure" }],
});
gate = cache.evaluateGeminiReviewGate(root, slug);
assert.equal(gate.ok, false);
assert.ok(gate.issues[0].includes("Gemini review failed"));

// normalizeReviewResponse: verdict pass + error issue → fail
const normalized = review.normalizeReviewResponse({
  verdict: "pass",
  summary: "x",
  issues: [{ severity: "error", category: "claimAccuracy", locale: "both", detail: "100% safe claim" }],
});
assert.equal(normalized.verdict, "fail");

// ---------- 4. ensureGeminiReview with mocked fetch: primary 429 → fallback, then cache ----------
const originalFetch = globalThis.fetch;
const originalPrimary = process.env.GEMINI_API_KEY;
const originalFallback = process.env.GEMINI_FALLBACK_API_KEY;
const originalModel = process.env.GEMINI_MODEL;
process.env.GEMINI_API_KEY = "primary-key";
process.env.GEMINI_FALLBACK_API_KEY = "fallback-key";
delete process.env.GEMINI_MODEL;

const calls = [];
globalThis.fetch = async (url, init = {}) => {
  calls.push({ url: String(url), init });
  if (String(url).endsWith("key=primary-key")) {
    return new Response("quota exceeded", { status: 429 });
  }
  return new Response(
    JSON.stringify({
      candidates: [
        {
          content: {
            parts: [
              {
                text: JSON.stringify({
                  verdict: "pass",
                  summary: "Looks safe to publish.",
                  checks: {
                    adsenseRisk: { ok: true, score: 90, note: "ok" },
                    originality: { ok: true, score: 85, note: "ok" },
                    affiliateDisclosure: { ok: true, score: 90, note: "ok" },
                    claimAccuracy: { ok: true, score: 88, note: "ok" },
                    localeParity: { ok: true, score: 90, note: "ok" },
                  },
                  issues: [],
                }),
              },
            ],
          },
          finishReason: "STOP",
        },
      ],
    }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );
};

const fsPath = cache.reviewCachePath(root, slug);
fs.rmSync(fsPath, { force: true });
const first = await review.ensureGeminiReview(root, slug);
assert.equal(first.ok, true);
assert.equal(first.cached, false);
assert.equal(first.keyRole, "fallback");
assert.equal(first.model, "gemini-3.5-flash-lite");
assert.ok(calls.some((c) => c.url.includes("/models/gemini-3.5-flash-lite:generateContent")));
assert.ok(calls.some((c) => c.url.endsWith("key=fallback-key")));
assert.ok(fs.existsSync(fsPath));

const beforeCalls = calls.length;
const second = await review.ensureGeminiReview(root, slug);
assert.equal(second.ok, true);
assert.equal(second.cached, true);
assert.equal(calls.length, beforeCalls, "cache hit must not call the API again");

// ---------- 5. ensureQueuedDraftReviews: reviews uncached drafts, skips cached/never-publish ----------
fs.rmSync(fsPath, { force: true });
const queue = await review.ensureQueuedDraftReviews(root, {
  drafts: [{ slug }, { slug: "welcome" }],
});
assert.equal(queue.total, 1, "never-publish slug is skipped");
assert.equal(queue.reviewed, 1);
assert.equal(queue.passed, 1);
assert.equal(queue.failed, 0);
assert.ok(fs.existsSync(fsPath));
const again = await review.ensureQueuedDraftReviews(root, { drafts: [{ slug }] });
assert.equal(again.reviewed, 0);
assert.equal(again.cached, 1);
assert.equal(again.passed, 1);

globalThis.fetch = originalFetch;
if (originalPrimary === undefined) delete process.env.GEMINI_API_KEY;
else process.env.GEMINI_API_KEY = originalPrimary;
if (originalFallback === undefined) delete process.env.GEMINI_FALLBACK_API_KEY;
else process.env.GEMINI_FALLBACK_API_KEY = originalFallback;
if (originalModel === undefined) delete process.env.GEMINI_MODEL;
else process.env.GEMINI_MODEL = originalModel;
fs.rmSync(root, { recursive: true, force: true });

console.log("automation-pipeline.test.mjs: ok");
