/**
 * Offline checks for the performance learning loop (PR-A):
 *  - GSC Search Analytics aggregation: host filter, parseBlogPagePath match,
 *    top-5 queries (impressions ≥ 30), query cleaning, fail-closed
 *  - post cohorts: classification + Phase 2 git commits + frontmatter
 *  - learning thresholds & boundary cases, INSUFFICIENT_SAMPLE, COLLECTING mode
 *  - improvement candidates + gateRelaxation:true auto-block
 *  - snapshot v2 additive compatibility + GSC carry-over on failure
 *  - automation fail-closed when GSC_SITE_URL is unset
 *
 * Run: node scripts/test/performance-learning.test.mjs
 */
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const ROOT = process.cwd();

const {
  aggregateGscRows,
  cleanQuery,
  fetchGscPostMetrics,
  gscWindowDates,
  isAllowedGscHost,
} = await import("../lib/gsc-post-metrics.mjs");
const {
  buildPostCohorts,
  computePostCohort,
  loadPhase2Classification,
  normalizeClassification,
  parsePhase2Commits,
  COHORTS,
  POST_COHORTS_PATH,
} = await import("../lib/post-cohorts.mjs");
const {
  buildPerformanceLearning,
  buildImprovementCandidates,
  deriveSignals,
  determineLearningMode,
  sanitizeCandidates,
  improvementScore,
  THRESHOLDS,
  MODES,
  SAMPLE_STATUS,
  LEARNING_SCHEMA,
  CANDIDATE_SCHEMA,
} = await import("../lib/performance-learning.mjs");
const {
  buildPostPerformanceSnapshot,
  buildWriterPerformanceFeedback,
  PERFORMANCE_SNAPSHOT_PATH,
  PERFORMANCE_SCHEMA,
} = await import("../lib/post-performance.mjs");
const { collectPostPerformance } = await import("../automation/post-performance.mjs");

// ---------------------------------------------------------------------------
// 1. GSC aggregation: host filter, blog path match, top-5 queries, cleaning
// ---------------------------------------------------------------------------
{
  assert.equal(isAllowedGscHost("www.aipick.shop"), true);
  assert.equal(isAllowedGscHost("aipick.shop"), true);
  assert.equal(isAllowedGscHost("evil-aipick.shop"), false);

  assert.equal(cleanQuery("  best <b>monitor</b> 2026\u0007 "), "best b monitor /b 2026");
  assert.equal(cleanQuery("<script>x</script>"), "script x /script");
  assert.equal(cleanQuery("a".repeat(200)).length, 80);
  assert.equal(cleanQuery("\u0000\u0001"), "");

  const pageRows7d = [
    {
      keys: ["https://www.aipick.shop/en/blog/slug-a/"],
      clicks: 2,
      impressions: 120,
      ctr: 0.0167,
      position: 8,
    },
    {
      keys: ["https://aipick.shop/ko/blog/slug-a"],
      clicks: 1,
      impressions: 30,
      ctr: 0.0333,
      position: 12,
    },
    {
      keys: ["https://other.example/en/blog/slug-evil"],
      clicks: 50,
      impressions: 999,
      position: 1,
    },
    {
      keys: ["https://www.aipick.shop/about"],
      clicks: 5,
      impressions: 100,
      position: 2,
    },
  ];
  const pageRows28d = [
    {
      keys: ["https://www.aipick.shop/en/blog/slug-a"],
      clicks: 6,
      impressions: 200,
      ctr: 0.03,
      position: 7,
    },
    {
      keys: ["https://www.aipick.shop/ko/blog/slug-a"],
      clicks: 2,
      impressions: 40,
      ctr: 0.05,
      position: 11,
    },
    {
      keys: ["https://other.example/en/blog/slug-evil"],
      clicks: 100,
      impressions: 5000,
      position: 1,
    },
  ];
  const queryRows = [
    // slug-a: six queries, one below impressions 30 → top 5 only
    { keys: ["https://www.aipick.shop/en/blog/slug-a", "best cheap monitor"], clicks: 3, impressions: 100, position: 6 },
    { keys: ["https://www.aipick.shop/en/blog/slug-a", "budget <b>monitor</b>"], clicks: 2, impressions: 80, position: 8 },
    { keys: ["https://www.aipick.shop/en/blog/slug-a", "monitor under 200"], clicks: 1, impressions: 40, position: 9 },
    { keys: ["https://www.aipick.shop/en/blog/slug-a", "small desk monitor"], clicks: 1, impressions: 35, position: 10 },
    { keys: ["https://www.aipick.shop/en/blog/slug-a", "q".repeat(120)], clicks: 0, impressions: 31, position: 12 },
    { keys: ["https://www.aipick.shop/en/blog/slug-a", "too rare query"], clicks: 0, impressions: 29, position: 5 },
    { keys: ["https://other.example/en/blog/slug-evil", "evil query"], clicks: 9, impressions: 500, position: 1 },
  ];

  const agg = aggregateGscRows({ pageRows7d, pageRows28d, queryRows });
  const a = agg.bySlug["slug-a"];
  assert.ok(a, "slug-a aggregated");
  assert.equal(a.impressions7d, 150);
  assert.equal(a.clicks7d, 3);
  assert.equal(a.impressions28d, 240);
  assert.equal(a.clicks28d, 8);
  assert.equal(a.ctr28d, 0.0333);
  // impressions-weighted position: (200*7 + 40*11) / 240 = 7.67 → 7.7
  assert.equal(a.position28d, 7.7);
  assert.equal(a.topQueries.length, 5, "top 5 queries only");
  assert.equal(a.topQueries[0], "best cheap monitor");
  assert.ok(!a.topQueries.includes("too rare query"), "impressions < 30 filtered");
  assert.ok(a.topQueries.some((q) => q.startsWith("budget b monitor /b")), "query cleaned");
  assert.ok(a.topQueries.every((q) => q.length <= 80), "query capped at 80 chars");
  assert.equal(agg.bySlug["slug-evil"], undefined, "non-aipick host dropped");
  assert.equal(agg.counts.droppedHostRows, 3);
  assert.equal(agg.counts.nonBlogRows, 1);
  assert.equal(agg.totals.impressions28d, 240);
  assert.equal(agg.totals.clicks28d, 8);
  assert.equal(agg.localeSplit.enImpressions28d, 200);
  assert.equal(agg.localeSplit.koImpressions28d, 40);
  assert.equal(agg.pages["/en/blog/slug-a"].impressions28d, 200);
  const q = agg.byQuery.find((x) => x.query === "best cheap monitor");
  assert.ok(q, "byQuery aggregated");
  assert.equal(q.bestPage, "slug-a");
  assert.equal(q.impressions28d, 100);

  // fail-closed: no GSC_SITE_URL
  const prevEnv = process.env.GSC_SITE_URL;
  delete process.env.GSC_SITE_URL;
  const noSite = await fetchGscPostMetrics({ now: new Date("2026-12-24T03:00:00Z") });
  assert.equal(noSite.connected, false);
  assert.equal(noSite.error, "GSC_SITE_URL 미설정");
  assert.deepEqual(noSite.bySlug, {});
  if (prevEnv !== undefined) process.env.GSC_SITE_URL = prevEnv;

  // successful fake fetch + window dates (lag 3 days)
  const now = new Date("2026-12-24T03:00:00Z");
  const expectedRanges = gscWindowDates(now);
  assert.equal(expectedRanges.week.endDate, "2026-12-21");
  assert.equal(expectedRanges.week.startDate, "2026-12-15");
  assert.equal(expectedRanges.month.endDate, "2026-12-21");
  assert.equal(expectedRanges.month.startDate, "2026-11-24");

  const fakeFetch = async (url, init) => {
    if (!String(url).includes("searchAnalytics")) throw new Error("unexpected url");
    const body = JSON.parse(init.body);
    let rows = [];
    if (body.dimensions.length === 2) rows = queryRows;
    else if (body.startDate === expectedRanges.week.startDate) rows = pageRows7d;
    else rows = pageRows28d;
    return { ok: true, status: 200, json: async () => ({ rows }), text: async () => "" };
  };
  const okGsc = await fetchGscPostMetrics({
    now,
    siteUrl: "sc-domain:aipick.shop",
    token: "test-token",
    fetchImpl: fakeFetch,
  });
  assert.equal(okGsc.connected, true);
  assert.equal(okGsc.propertyUri, "sc-domain:aipick.shop");
  assert.equal(okGsc.lagDays, 3);
  assert.equal(okGsc.totals.impressions28d, 240);

  const failGsc = await fetchGscPostMetrics({
    now,
    siteUrl: "sc-domain:aipick.shop",
    token: "test-token",
    fetchImpl: async () => ({
      ok: false,
      status: 403,
      json: async () => ({}),
      text: async () => "PERMISSION_DENIED",
    }),
  });
  assert.equal(failGsc.connected, false);
  assert.match(failGsc.error, /GSC HTTP 403/);
  assert.deepEqual(failGsc.bySlug, {});
}

// ---------------------------------------------------------------------------
// 2. Post cohorts: classification + git history + frontmatter
// ---------------------------------------------------------------------------
{
  // classification file migrated from the manifest has all 113 slugs
  const classificationFile = JSON.parse(
    fs.readFileSync(path.join(ROOT, "data/automation/phase2-classification.json"), "utf8"),
  );
  assert.equal(Object.keys(classificationFile.slugs).length, 113);
  const loaded = loadPhase2Classification(ROOT);
  assert.equal(Object.keys(loaded).length, 113);
  assert.deepEqual(loaded["2026-budget-fitness-trackers-checklist"], {
    bucket: "B",
    batch: "batch-01",
  });

  // raw manifest input is accepted too
  const normalized = normalizeClassification({
    articles: [{ slug: "x", class: "C", batch: null }],
  });
  assert.deepEqual(normalized.x, { bucket: "C", batch: null });

  const logText = [
    "@@aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\t2026-12-24T03:10:08.000Z\tfix(content): Phase 2 C 버킷 — 비공개·보류 noindex 정리 (17편) (#8)",
    "content/posts/slug-c/ko.md",
    "content/posts/slug-c/en.md",
    "@@bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb\t2026-12-24T02:57:25.000Z\tfix(content): Phase 2 batch-01 — V2 개편 (11 slugs) (#7)",
    "content/posts/slug-b1/en.md",
    "content/posts/slug-b1/ko.md",
    "content/posts/other/non-phase.txt",
    "@@cccccccccccccccccccccccccccccccccccccccc\t2026-12-23T01:00:00.000Z\tfix(content): unrelated change",
    "content/posts/slug-b2/en.md",
  ].join("\n");
  const commits = parsePhase2Commits(logText);
  assert.equal(commits["slug-b1"].kind, "batch");
  assert.equal(commits["slug-b1"].batch, "batch-01");
  assert.equal(commits["slug-b1"].commit, "bbbbbbb");
  assert.equal(commits["slug-c"].kind, "c-bucket");
  assert.equal(commits["slug-b2"], undefined, "non-Phase 2 commit ignored");

  const classification = {
    "slug-a": { bucket: "A", batch: null },
    "slug-b1": { bucket: "B", batch: "batch-01" },
    "slug-b2": { bucket: "B", batch: "batch-02" },
    "slug-c": { bucket: "C", batch: null },
  };
  const posts = [
    { slug: "slug-a", draft: false, noindex: false, publishedAt: "2026-08-01T00:00:00Z", contentProfile: "buying-guide", topicId: "t1" },
    { slug: "slug-b1", draft: false, noindex: false, publishedAt: "2026-09-01T00:00:00Z", contentProfile: "checklist", topicId: "t2" },
    { slug: "slug-b2", draft: false, noindex: false, publishedAt: "2026-09-02T00:00:00Z", contentProfile: "checklist", topicId: "t3" },
    { slug: "slug-c", draft: false, noindex: false, publishedAt: "2026-07-01T00:00:00Z", contentProfile: "buying-guide", topicId: "t4" },
    { slug: "slug-noidx", draft: false, noindex: true, publishedAt: "2026-07-01T00:00:00Z" },
    { slug: "slug-new", draft: false, noindex: false, publishedAt: "2026-12-24T13:00:00Z" },
    { slug: "slug-draft", draft: true, noindex: false },
  ];
  const now = new Date("2026-12-24T03:00:00Z");
  const ledger = buildPostCohorts({ posts, classification, phase2Commits: commits, now, gitHead: "abc1234" });
  assert.equal(ledger.schema, "aipick.post-cohorts/1");
  assert.equal(ledger.posts["slug-a"].cohort, COHORTS.V1_LEGACY);
  assert.equal(ledger.posts["slug-a"].indexable, true);
  assert.equal(ledger.posts["slug-b1"].cohort, COHORTS.V2_PHASE2);
  assert.equal(ledger.posts["slug-b1"].rewrittenAt, "2026-12-24T02:57:25.000Z");
  assert.equal(ledger.posts["slug-b1"].rewriteCommit, "bbbbbbb");
  assert.equal(ledger.posts["slug-b1"].batch, "batch-01");
  assert.equal(ledger.posts["slug-b2"].cohort, COHORTS.V1_LEGACY, "unmerged batch stays v1_legacy");
  assert.equal(ledger.posts["slug-c"].cohort, COHORTS.NOINDEX_HOLD);
  assert.equal(ledger.posts["slug-c"].indexable, false);
  assert.equal(ledger.posts["slug-noidx"].cohort, COHORTS.NOINDEX_HOLD);
  assert.equal(ledger.posts["slug-new"].cohort, COHORTS.V2_NEW);
  assert.equal(ledger.posts["slug-draft"].indexable, false);
  assert.equal(ledger.summary.total, 7);
  assert.equal(ledger.summary.v2_phase2, 1);
  assert.equal(ledger.summary.noindex_hold, 2);

  // deterministic: same input → identical JSON
  const again = buildPostCohorts({ posts: [...posts].reverse(), classification, phase2Commits: commits, now, gitHead: "abc1234" });
  assert.equal(JSON.stringify(again), JSON.stringify(ledger));

  // helper directly
  const one = computePostCohort(posts[1], { classification, phase2Commits: commits });
  assert.equal(one.cohort, "v2_phase2");
}

// ---------------------------------------------------------------------------
// 3. Thresholds, signals, INSUFFICIENT_SAMPLE, COLLECTING/ACTIVE
// ---------------------------------------------------------------------------
{
  assert.equal(THRESHOLDS.MIN_IMPRESSIONS_IMPROVE, 100);
  assert.equal(THRESHOLDS.LOW_CTR, 0.02);
  assert.equal(THRESHOLDS.STRIKING_POSITION_MIN, 4.0);
  assert.equal(THRESHOLDS.STRIKING_POSITION_MAX, 20.0);

  // score formula: imp*(0.02-min(ctr,0.02)+0.001)*(1+(pos<=20))
  assert.equal(improvementScore({ impressions: 240, ctr: 0.008, position: 2.4 }), 6.24);
  assert.equal(improvementScore({ impressions: 240, ctr: 0.008, position: 30 }), 3.12);

  const makePost = (slug, overrides = {}) => ({
    slug,
    views7d: 0,
    views28d: 10,
    affiliateClicks7d: 0,
    impressions28d: 0,
    clicks28d: 0,
    ctr28d: null,
    position28d: null,
    topQueries: [],
    cohort: "v1_legacy",
    contentProfile: "buying-guide",
    indexable: true,
    ageDays: 30,
    ...overrides,
  });

  const posts = {
    high: makePost("high", { impressions28d: 100, clicks28d: 5, ctr28d: 0.05, position28d: 3.0, cohort: "v2_phase2", topQueries: ["best cheap monitor"] }),
    strongpos: makePost("strongpos", { impressions28d: 120, clicks28d: 4, ctr28d: 0.033, position28d: 2.5 }),
    lowctr: makePost("lowctr", { impressions28d: 240, clicks28d: 2, ctr28d: 0.0083, position28d: 2.4, topQueries: ["cheap monitor"] }),
    striking: makePost("striking", { impressions28d: 180, clicks28d: 5, ctr28d: 0.0277, position28d: 11.3, views7d: 12, topQueries: ["monitor under 200"] }),
    below: makePost("below", { impressions28d: 99, clicks28d: 1, ctr28d: 0.0101, position28d: 5 }),
    zero: makePost("zero", { views28d: 0, ageDays: 20 }),
    young: makePost("young", { views28d: 0, ageDays: 13 }),
    noindex: makePost("noindex", { views28d: 0, ageDays: 40, cohort: "noindex_hold", indexable: false }),
    indexed: makePost("indexed", { ageDays: 9 }),
    tooYoungIdx: makePost("tooYoungIdx", { ageDays: 5 }),
  };

  const snapshot = {
    generatedAt: "2026-12-24T02:19:28.035Z",
    totals: { views7d: 38, views28d: 138, impressions28d: 800, clicks28d: 30 },
    gsc: {
      connected: true,
      byQuery: [
        { query: "out of reach query", impressions28d: 45, position28d: 24, bestPage: "high" },
        { query: "already top query", impressions28d: 45, position28d: 5, bestPage: "high" },
        { query: "too small query", impressions28d: 29, position28d: 25, bestPage: "high" },
      ],
    },
    indexing: {
      connected: true,
      bySlug: {
        indexed: { verdict: "NOT_INDEXED", coverageState: "Crawled - currently not indexed" },
        tooYoungIdx: { verdict: "NOT_INDEXED", coverageState: "Crawled - currently not indexed" },
        high: { verdict: "INDEXED" },
      },
    },
    posts,
  };

  assert.equal(determineLearningMode(snapshot), MODES.ACTIVE);
  assert.equal(
    determineLearningMode({ ...snapshot, totals: { ...snapshot.totals, views28d: 99 } }),
    MODES.COLLECTING,
    "views28d < 100 → COLLECTING",
  );
  assert.equal(
    determineLearningMode({ ...snapshot, gsc: { connected: false } }),
    MODES.COLLECTING,
    "GSC disconnected → COLLECTING",
  );
  assert.equal(
    determineLearningMode({ ...snapshot, totals: { ...snapshot.totals, impressions28d: 0 } }),
    MODES.COLLECTING,
    "no impressions → COLLECTING",
  );

  const signals = deriveSignals(snapshot);
  assert.deepEqual(signals.highPerforming.map((s) => s.slug).sort(), ["high", "strongpos"]);
  assert.deepEqual(signals.lowCtrHighImpression.map((s) => s.slug), ["lowctr"]);
  assert.equal(signals.lowCtrHighImpression[0].scope, "TITLE_AND_META_ONLY");
  assert.equal(signals.lowCtrHighImpression[0].sampleStatus, SAMPLE_STATUS.SUFFICIENT);
  assert.deepEqual(signals.strikingDistance.map((s) => s.slug), ["striking"]);
  assert.equal(signals.strikingDistance[0].scope, "INTENT_AND_SECTION_PATCH");
  assert.deepEqual(signals.highViewsNoClick.map((s) => s.slug), ["striking"]);
  assert.deepEqual(signals.zeroViewReview.map((s) => s.slug), ["zero"]);
  assert.deepEqual(signals.notIndexed.map((s) => s.slug), ["indexed"]);
  assert.ok(!signals.highPerforming.some((s) => s.slug === "below"), "impressions 99 → insufficient");
  assert.ok(!signals.lowCtrHighImpression.some((s) => s.slug === "below"));
  assert.deepEqual(signals.newTopicDemand.map((q) => q.query), ["out of reach query"]);
  assert.ok(signals.sampleSummary.insufficientSamplePosts >= 1);
  assert.equal(signals.sampleSummary.status, SAMPLE_STATUS.SUFFICIENT);

  // boundary: position 4.0 and 20.0 inclusive; 3.9 / 20.1 excluded
  for (const [pos, included] of [
    [4.0, true],
    [20.0, true],
    [3.9, false],
    [20.1, false],
  ]) {
    const s = deriveSignals({
      totals: { views28d: 200, impressions28d: 500 },
      gsc: { connected: true },
      posts: { p: makePost("p", { impressions28d: 150, clicks28d: 1, ctr28d: 0.0067, position28d: pos }) },
    });
    assert.equal(
      s.strikingDistance.some((x) => x.slug === "p"),
      included,
      `striking boundary position=${pos}`,
    );
  }

  // learning result: COLLECTING without GSC still produced, candidates blocked-safe
  const collecting = buildPerformanceLearning({
    snapshot: {
      generatedAt: "2026-12-24T02:19:28.035Z",
      totals: { views7d: 38, views28d: 138, impressions28d: 0, clicks28d: 0 },
      gsc: { connected: false, error: "GSC_SITE_URL 미설정" },
      posts: { zero: posts.zero },
    },
    snapshotSha256: "abc",
    now: new Date("2026-12-24T03:00:00Z"),
  });
  assert.equal(collecting.schema, LEARNING_SCHEMA);
  assert.equal(collecting.mode, MODES.COLLECTING);
  assert.equal(collecting.policy.autoApply, false);
  assert.equal(collecting.policy.topicWeightApplied, false);
  assert.equal(collecting.policy.gateRelaxation, false);
  assert.equal(collecting.claims.causalClaim, false);
  assert.equal(collecting.claims.performanceInferred, false);
  assert.equal(collecting.claims.revenueAllocatedToPosts, false);
  assert.ok(Array.isArray(collecting.cohortOutcomes));
  assert.equal(collecting.cohortOutcomes.length, 0);

  // ACTIVE learning → candidates with audit fields
  const learning = buildPerformanceLearning({
    snapshot,
    snapshotSha256: "deadbeef",
    now: new Date("2026-12-24T03:00:00Z"),
  });
  assert.equal(learning.mode, MODES.ACTIVE);
  assert.ok(learning.improvementCandidates.length >= 3);
  for (const c of learning.improvementCandidates) {
    assert.equal(c.schema, CANDIDATE_SCHEMA);
    assert.match(c.id, /^aipick-20261224-\d{3}$/);
    assert.equal(c.gateRelaxation, false);
    assert.equal(c.status, "PROPOSED");
    assert.equal(c.source.snapshotSha256, "deadbeef");
    assert.deepEqual(c.links, { pr: null, appliedAt: null, rolledBackAt: null });
    assert.ok(c.proposal.length > 0);
  }
  const pattern = learning.improvementCandidates.find((c) => c.signal === "HIGH_PERFORMING_PATTERN");
  assert.ok(pattern, "HIGH_PERFORMING_PATTERN candidate");
  assert.equal(pattern.targetModule, "aipick:scripts/adsense-quality-score.mjs");
  assert.match(pattern.proposal, /75/);
  const selahim = learning.improvementCandidates.find((c) => c.targetModule.includes("adsense_approval.py"));
  assert.ok(selahim, "Selahim approval prompt candidate");

  // gateRelaxation:true → BLOCKED_GATE_RELAXATION, dropped from candidates
  const raw = buildImprovementCandidates({
    signals,
    snapshot,
    snapshotSha256: "deadbeef",
    createdAt: "2026-12-24T03:00:00Z",
  });
  const tampered = [...raw, { ...raw[0], id: "aipick-20261224-999", gateRelaxation: true }];
  const { accepted, blocked } = sanitizeCandidates(tampered);
  assert.equal(accepted.length, raw.length);
  assert.ok(!accepted.some((c) => c.id === "aipick-20261224-999"));
  assert.equal(blocked.length, 1);
  assert.equal(blocked[0].reason, "BLOCKED_GATE_RELAXATION");
  assert.equal(blocked[0].gateRelaxation, true);
  assert.ok(!accepted.some((c) => c.gateRelaxation === true));
}

// ---------------------------------------------------------------------------
// 4. Snapshot v2 additive compatibility + GSC carry-over on failure
// ---------------------------------------------------------------------------
{
  const ga = {
    connected: true,
    fetchedAt: "2026-12-24T02:19:28.035Z",
    propertyIdMasked: "54…28",
    error: null,
    affiliateEventError: null,
    pages7d: [
      { path: "/en/blog/top-post", views: 40, activeUsers: 30, sessions: 32 },
      { path: "/ko/blog/top-post", views: 10, activeUsers: 8, sessions: 9 },
    ],
    pages28d: [
      { path: "/en/blog/top-post", views: 120 },
      { path: "/ko/blog/top-post", views: 30 },
    ],
    affiliate7d: [{ path: "/en/blog/top-post", events: 3 }],
    affiliate28d: [{ path: "/en/blog/top-post", events: 9 }],
    totals: { views7d: 50, views28d: 150, activeUsers7d: 38, sessions7d: 41, affiliateClicks7d: 3, affiliateClicks28d: 9 },
  };
  const posts = [
    { slug: "top-post", title: "Top Post", draft: false, publishedAt: "2026-12-01T00:00:00Z", topicId: "power-banks", contentProfile: "buying-guide" },
    { slug: "zero-post", title: "Zero Post", draft: false, publishedAt: "2026-12-01T00:00:00Z", topicId: "robot-vacuums", contentProfile: "buying-guide", noindex: true },
  ];
  const cohorts = buildPostCohorts({
    posts,
    classification: { "top-post": { bucket: "B", batch: "batch-01" } },
    phase2Commits: {
      "top-post": { commit: "7a700bd", committedAt: "2026-12-24T02:57:25.000Z", kind: "batch", batch: "batch-01" },
    },
    now: new Date("2026-12-24T03:00:00Z"),
  });

  const gsc = {
    connected: true,
    propertyUri: "sc-domain:aipick.shop",
    fetchedAt: "2026-12-24T03:00:00.000Z",
    lagDays: 3,
    windows: { week: "7d", month: "28d" },
    bySlug: {
      "top-post": {
        slug: "top-post",
        impressions7d: 60,
        clicks7d: 4,
        ctr7d: 0.0667,
        position7d: 5.5,
        impressions28d: 200,
        clicks28d: 12,
        ctr28d: 0.06,
        position28d: 5.8,
        topQueries: ["best power bank"],
      },
    },
    pages: {
      "/en/blog/top-post": { impressions7d: 50, clicks7d: 3, ctr7d: 0.06, position7d: 5.2, impressions28d: 150, clicks28d: 9, ctr28d: 0.06, position28d: 5.5 },
    },
    byQuery: [{ query: "best power bank", impressions28d: 80, clicks28d: 5, ctr28d: 0.0625, position28d: 4.5, bestPage: "top-post" }],
    totals: { impressions7d: 60, clicks7d: 4, impressions28d: 200, clicks28d: 12 },
    localeSplit: { enImpressions7d: 60, koImpressions7d: 0, enImpressions28d: 200, koImpressions28d: 0 },
  };

  const snap = buildPostPerformanceSnapshot({ ga, posts, gsc, cohorts, now: new Date("2026-12-24T03:00:00Z") });
  assert.equal(snap.schema, PERFORMANCE_SCHEMA);

  // existing keys unchanged
  assert.equal(snap.connected, true);
  assert.equal(snap.source, "ga4-live");
  assert.equal(snap.totals.views7d, 50);
  assert.equal(snap.totals.views28d, 150);
  assert.equal(snap.posts["top-post"].views7d, 50);
  assert.equal(snap.posts["top-post"].views28d, 150);
  assert.equal(snap.posts["top-post"].affiliateClicks28d, 9);
  assert.equal(snap.localeSplit.enViews7d, 40);
  assert.equal(snap.topPosts[0].slug, "top-post");
  assert.ok(Array.isArray(snap.pages) && snap.pages.length === 2);
  assert.ok(Array.isArray(snap.topicPerformance));

  // additive v2 keys
  assert.equal(snap.gsc.connected, true);
  assert.equal(snap.gsc.propertyUri, "sc-domain:aipick.shop");
  assert.equal(snap.indexing.connected, false);
  assert.equal(snap.posts["top-post"].impressions28d, 200);
  assert.equal(snap.posts["top-post"].clicks28d, 12);
  assert.equal(snap.posts["top-post"].ctr28d, 0.06);
  assert.equal(snap.posts["top-post"].position28d, 5.8);
  assert.deepEqual(snap.posts["top-post"].topQueries, ["best power bank"]);
  assert.equal(snap.posts["top-post"].cohort, "v2_phase2");
  assert.equal(snap.posts["top-post"].phase2Bucket, "B");
  assert.equal(snap.posts["top-post"].batch, "batch-01");
  assert.equal(snap.posts["top-post"].indexable, true);
  assert.equal(snap.posts["zero-post"].cohort, "noindex_hold");
  assert.equal(snap.posts["zero-post"].indexable, false);
  assert.equal(snap.totals.impressions28d, 200);
  assert.equal(snap.totals.clicks28d, 12);
  assert.equal(snap.totals.engagementRate7d, null);
  assert.equal(snap.localeSplit.enImpressions28d, 200);
  assert.equal(snap.pages.find((p) => p.path === "/en/blog/top-post").impressions28d, 150);
  assert.equal(snap.cohorts.v2_phase2.posts, 1);
  assert.equal(snap.cohorts.v2_phase2.byBatch["batch-01"].impressions28d, 200);
  assert.equal(snap.cohorts.noindex_hold.posts, 1);
  assert.equal(snap.feedback.gsc.connected, true);
  assert.deepEqual(snap.feedback.gsc.topQueries, ["best power bank"]);

  // feedback text contains both GA4 and GSC lines
  const text = buildWriterPerformanceFeedback(snap);
  assert.equal(text, snap.feedback.text);
  assert.match(text, /PERFORMANCE FEEDBACK \(GA4/);
  assert.match(text, /Search performance \(GSC 28d, final\): impressions 200 \/ clicks 12/);
  assert.match(text, /top queries: "best power bank"/);

  // GSC failure → fail-closed, previous GSC columns preserved (not zeroed)
  const failedGsc = { connected: false, error: "GSC HTTP 403: PERMISSION_DENIED", propertyUri: "sc-domain:aipick.shop", fetchedAt: "2026-12-24T04:00:00.000Z" };
  const snap2 = buildPostPerformanceSnapshot({
    ga,
    posts,
    gsc: failedGsc,
    cohorts,
    previous: snap,
    now: new Date("2026-12-24T04:00:00Z"),
  });
  assert.equal(snap2.gsc.connected, false);
  assert.match(snap2.gsc.error, /GSC HTTP 403/);
  assert.equal(snap2.gsc.preservedFrom, "2026-12-24T03:00:00.000Z");
  assert.equal(snap2.posts["top-post"].impressions28d, 200, "previous GSC column preserved");
  assert.equal(snap2.totals.impressions28d, 200);
  assert.equal(snap2.pages.find((p) => p.path === "/en/blog/top-post").impressions28d, 150);

  // GSC never connected + no previous → zeros / nulls, still a valid GA4 snapshot
  const snap3 = buildPostPerformanceSnapshot({
    ga,
    posts: [{ slug: "top-post", title: "Top Post", draft: false, publishedAt: "2026-12-01T00:00:00Z", topicId: "power-banks", contentProfile: "buying-guide" }],
    gsc: { connected: false, error: "GSC_SITE_URL 미설정" },
    now: new Date("2026-12-24T03:00:00Z"),
  });
  assert.equal(snap3.connected, true);
  assert.equal(snap3.gsc.connected, false);
  assert.equal(snap3.gsc.error, "GSC_SITE_URL 미설정");
  assert.equal(snap3.posts["top-post"].impressions28d, 0);
  assert.equal(snap3.posts["top-post"].ctr28d, null);
  assert.equal(snap3.posts["top-post"].position28d, null);
  assert.deepEqual(snap3.posts["top-post"].topQueries, []);
  assert.match(snap3.feedback.text, /Search performance \(GSC\): not connected \(GSC_SITE_URL 미설정\)/);
  assert.equal(snap3.cohorts.v1_legacy.posts, 1);
}

// ---------------------------------------------------------------------------
// 5. Automation: GSC_SITE_URL unset → fail-closed, GA4 snapshot still produced
// ---------------------------------------------------------------------------
{
  const prevEnv = process.env.GSC_SITE_URL;
  delete process.env.GSC_SITE_URL;

  const ga = {
    connected: true,
    fetchedAt: "2026-12-24T03:05:00.000Z",
    propertyIdMasked: "54…28",
    error: null,
    affiliateEventError: null,
    pages7d: [{ path: "/en/blog/tozo-s8-aura", views: 4, activeUsers: 2, sessions: 4 }],
    pages28d: [{ path: "/en/blog/tozo-s8-aura", views: 8 }],
    affiliate7d: [],
    affiliate28d: [],
    totals: { views7d: 4, views28d: 8, activeUsers7d: 2, sessions7d: 4, affiliateClicks7d: 0, affiliateClicks28d: 0 },
  };

  // dryRun with injected GA4 and real GSC env lookup (GSC_SITE_URL unset)
  const result = await collectPostPerformance({
    root: ROOT,
    dryRun: true,
    ga,
    phase2Commits: {},
    now: new Date("2026-12-24T03:05:00.000Z"),
  });
  assert.equal(result.ok, true);
  assert.equal(result.snapshot.connected, true);
  assert.equal(result.snapshot.gsc.connected, false);
  assert.equal(result.snapshot.gsc.error, "GSC_SITE_URL 미설정");
  assert.equal(result.snapshot.totals.views28d, 8);
  assert.equal(result.snapshot.posts["tozo-s8-aura"].views28d, 8);
  assert.equal(result.snapshot.posts["tozo-s8-aura"].cohort, "v1_legacy");
  assert.equal(result.learning.schema, LEARNING_SCHEMA);
  assert.equal(result.learning.mode, MODES.COLLECTING);
  assert.equal(result.learning.cohorts.v1_legacy.posts > 0, true);
  assert.ok(Object.keys(result.cohorts.posts).length > 0);

  // full write into a temp copy of content/ + data/ (verifies 4 output files)
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "aipick-learning-"));
  fs.mkdirSync(path.join(tmp, "content", "posts"), { recursive: true });
  for (const slug of ["tozo-s8-aura", "2026-budget-fitness-trackers-checklist"]) {
    fs.cpSync(
      path.join(ROOT, "content", "posts", slug),
      path.join(tmp, "content", "posts", slug),
      { recursive: true },
    );
  }
  fs.mkdirSync(path.join(tmp, "data", "automation"), { recursive: true });
  fs.copyFileSync(
    path.join(ROOT, "data/automation/phase2-classification.json"),
    path.join(tmp, "data/automation/phase2-classification.json"),
  );
  fs.copyFileSync(
    path.join(ROOT, "data/automation/post-performance.json"),
    path.join(tmp, "data/automation/post-performance.json"),
  );
  const written = await collectPostPerformance({
    root: tmp,
    ga,
    phase2Commits: {
      "2026-budget-fitness-trackers-checklist": {
        commit: "7a700bd",
        committedAt: "2026-12-24T02:57:25.000Z",
        kind: "batch",
        batch: "batch-01",
      },
    },
    now: new Date("2026-12-24T03:05:00.000Z"),
  });
  assert.equal(written.ok, true);
  for (const rel of [
    PERFORMANCE_SNAPSHOT_PATH,
    "data/automation/performance-feedback.md",
    POST_COHORTS_PATH,
    "data/automation/performance-learning.json",
  ]) {
    assert.ok(fs.existsSync(path.join(tmp, rel)), `${rel} written`);
  }
  const savedSnapshot = JSON.parse(fs.readFileSync(path.join(tmp, PERFORMANCE_SNAPSHOT_PATH), "utf8"));
  const savedLearning = JSON.parse(fs.readFileSync(path.join(tmp, "data/automation/performance-learning.json"), "utf8"));
  const savedCohorts = JSON.parse(fs.readFileSync(path.join(tmp, POST_COHORTS_PATH), "utf8"));
  assert.equal(savedSnapshot.schema, "aipick.post-performance/2");
  assert.equal(savedCohorts.posts["2026-budget-fitness-trackers-checklist"].cohort, "v2_phase2");
  assert.equal(savedLearning.snapshotGeneratedAt, savedSnapshot.generatedAt);
  assert.equal(savedLearning.snapshotSha256.length, 64);
  assert.equal(
    savedLearning.snapshotSha256,
    crypto.createHash("sha256").update(fs.readFileSync(path.join(tmp, PERFORMANCE_SNAPSHOT_PATH), "utf8")).digest("hex"),
  );
  assert.match(
    fs.readFileSync(path.join(tmp, "data/automation/performance-feedback.md"), "utf8"),
    /Search performance \(GSC\): not connected \(GSC_SITE_URL 미설정\)/,
  );
  fs.rmSync(tmp, { recursive: true, force: true });

  if (prevEnv !== undefined) process.env.GSC_SITE_URL = prevEnv;
}

console.log("performance-learning.test: OK");
