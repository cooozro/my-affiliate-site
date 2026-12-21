/**
 * Offline checks for:
 *  - admin publish-queue prediction (matches publish-draft.mjs selection order)
 *  - per-post performance snapshot feedback helpers
 *
 * Run: node scripts/test/admin-publish-queue.test.mjs
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import matter from "gray-matter";

import { computePublishQueue, isPublishQueueDraft } from "../lib/publish-queue.mjs";
import {
  buildPostPerformanceSnapshot,
  buildWriterPerformanceFeedback,
  getTopicPerformanceScores,
  parseBlogPagePath,
  PERFORMANCE_SNAPSHOT_PATH,
} from "../lib/post-performance.mjs";
import { listDrafts, pickDraftForPublish, isDraftDeferred, isNeverPublishSlug, hasRemainingLegacyDrafts, countPublishedOnKstDate, countPublishedLegacyOnKstDate, readPost } from "../automation/posts-fs.mjs";
import { inferPostTopic, getPublishTopicHistory } from "../lib/infer-post-topic.mjs";
import { kstDateString } from "../automation/state.mjs";

const ROOT = process.cwd();

// ---------- 1. descriptors from real content ----------
const postsDir = path.join(ROOT, "content", "posts");
const descriptors = [];
for (const slug of fs.readdirSync(postsDir)) {
  const dir = path.join(postsDir, slug);
  if (!fs.statSync(dir).isDirectory()) continue;
  const enPath = path.join(dir, "en.md");
  const koPath = path.join(dir, "ko.md");
  const hasEn = fs.existsSync(enPath);
  const hasKo = fs.existsSync(koPath);
  if (!hasEn && !hasKo) continue;
  const en = hasEn ? matter(fs.readFileSync(enPath, "utf8")).data : {};
  const ko = hasKo ? matter(fs.readFileSync(koPath, "utf8")).data : {};
  const primary = hasEn ? en : ko;
  descriptors.push({
    slug,
    draft: Boolean(primary.draft),
    title: primary.title ?? slug,
    tags: Array.isArray(primary.tags) ? primary.tags.map(String) : [],
    topicId: primary.topicId ?? null,
    topicCluster: primary.topicCluster ?? null,
    contentAngle: primary.contentAngle ?? null,
    category: primary.category ?? null,
    contentProfile: primary.contentProfile ?? null,
    automationBuffer: primary.automationBuffer,
    manualOrigin: primary.manualOrigin === true || primary.writingProvider === "manual",
    legacyDraft: primary.legacyDraft,
    publishAfter: primary.publishAfter ?? null,
    scheduledPublishDate: primary.scheduledPublishDate ?? null,
    createSortKey:
      primary.createdAt ?? (hasEn ? fs.statSync(enPath).mtime.toISOString() : undefined),
    hasEn,
    hasKo,
    publishedAt: primary.publishedAt ?? null,
    date: primary.date ?? null,
  });
}

const state = JSON.parse(
  fs.readFileSync(path.join(ROOT, "data", "automation", "state.json"), "utf8"),
);

const predicted = computePublishQueue(descriptors, state);
const predictedOrder = predicted.entries
  .filter((e) => typeof e.rank === "number")
  .map((e) => e.slug);

// Reference simulation using the real automation modules (listDrafts + pickDraftForPublish).
{
  const today = kstDateString();
  const drafts = listDrafts();
  const legacyToday = countPublishedLegacyOnKstDate(today);
  const publishedToday = countPublishedOnKstDate(today);
  const legacyRemaining = hasRemainingLegacyDrafts();
  const legacyInQueue = drafts.some((d) => d.legacyDraft);
  const newToday = Math.max(0, publishedToday - legacyToday);
  let nq = Math.max(0, 4 - newToday);
  let lq = legacyRemaining && legacyToday < 1 ? 1 : 0;

  let remaining = drafts.filter(
    (d) => !isDraftDeferred(d.slug) && !isNeverPublishSlug(d.slug),
  );
  const initialHistory = getPublishTopicHistory(state);
  let history = [...initialHistory];
  const reference = [];
  let day = 0;

  while (remaining.length > 0 && day < 30) {
    let pickedThisDay = 0;
    while (true) {
      const allowed = remaining.filter((d) => (d.legacyDraft ? lq > 0 : nq > 0));
      if (allowed.length === 0) break;
      const simState = {
        ...state,
        history: history.map((h) => ({
          action: "publish",
          slug: h.slug ?? "",
          topic: { id: h.id, category: h.category, cluster: h.cluster },
          at: h.at,
        })),
        publishTopicHistory: [],
      };
      const picked = pickDraftForPublish(allowed, simState);
      if (!picked) {
        remaining = [];
        break;
      }
      reference.push({ slug: picked.slug, dayOffset: day });
      pickedThisDay += 1;
      if (picked.legacyDraft) lq -= 1;
      else nq -= 1;
      const { data } = readPost(picked.slug, "en");
      const topic = inferPostTopic(picked.slug, data);
      history = [
        ...history,
        { id: topic.id, category: topic.category, cluster: topic.cluster, at: new Date().toISOString() },
      ].slice(-30);
      remaining = remaining.filter((d) => d.slug !== picked.slug);
    }
    day += 1;
    nq = 4;
    lq = remaining.some((d) => d.legacyDraft) ? 1 : 0;
    if (pickedThisDay === 0) break;
  }

  assert.deepEqual(
    predictedOrder,
    reference.map((r) => r.slug),
    "admin publish queue order must match publish-draft.mjs selection order",
  );
  for (const entry of predicted.entries) {
    if (typeof entry.rank !== "number") continue;
    const ref = reference[entry.rank - 1];
    assert.equal(entry.dayOffset, ref.dayOffset, `dayOffset mismatch for ${entry.slug}`);
  }
}

// ---------- 2. synthetic: legacy quota + deferred + never-publish ----------
{
  const now = new Date("2026-12-21T04:00:00Z"); // 13:00 KST
  const base = {
    hasEn: true,
    hasKo: true,
    tags: [],
    contentProfile: "buying-guide",
    date: "2026-12-20",
  };
  const syntheticPosts = [
    { ...base, slug: "legacy-a", draft: true, legacyDraft: true, automationBuffer: true, createdAt: "2026-08-01T00:00:00Z", topicId: "washing-machines" },
    { ...base, slug: "new-old", draft: true, automationBuffer: true, createdAt: "2026-12-19T00:00:00Z", topicId: "portable-projectors" },
    { ...base, slug: "new-new", draft: true, automationBuffer: true, createdAt: "2026-12-20T00:00:00Z", topicId: "monitor-light-bars" },
    { ...base, slug: "deferred-x", draft: true, automationBuffer: true, createdAt: "2026-12-18T00:00:00Z", topicId: "space-heaters", publishAfter: "2026-12-25" },
    { ...base, slug: "aipick-seo-precision-report", draft: true, automationBuffer: true, createdAt: "2026-12-01T00:00:00Z" },
    { ...base, slug: "old-nonbuffer", draft: true, automationBuffer: false, createdAt: "2026-12-01T00:00:00Z", topicId: "budget-monitors" },
    { ...base, slug: "pub-1", draft: false, publishedAt: "2026-12-21T03:00:00Z", topicId: "bluetooth-speakers" },
    { ...base, slug: "pub-legacy", draft: false, legacyDraft: true, publishedAt: "2026-12-21T03:30:00Z", topicId: "gaming-consoles" },
  ];
  const syntheticState = { history: [] };
  const q = computePublishQueue(syntheticPosts, syntheticState, { now });
  const ranked = q.entries.filter((e) => typeof e.rank === "number");
  assert.deepEqual(
    ranked.map((e) => e.slug),
    ["new-old", "new-new", "legacy-a"],
    "today new quota; legacy draft waits for next day's legacy slot",
  );
  assert.equal(ranked[0].status, "next");
  assert.equal(ranked[2].dayOffset, 1);
  const deferred = q.entries.find((e) => e.slug === "deferred-x");
  assert.equal(deferred.status, "deferred");
  assert.equal(deferred.rank, null);
  assert.equal(deferred.deferredUntil, "2026-12-25");
  assert.equal(q.entries.some((e) => e.slug === "aipick-seo-precision-report"), false);
  assert.equal(q.entries.some((e) => e.slug === "old-nonbuffer"), false);
  assert.equal(
    isPublishQueueDraft({ ...syntheticPosts[0] }),
    true,
  );
}

// ---------- 3. performance snapshot helpers ----------
{
  assert.deepEqual(parseBlogPagePath("/en/blog/my-slug/?x=1"), { locale: "en", slug: "my-slug" });
  assert.deepEqual(parseBlogPagePath("/ko/blog/other"), { locale: "ko", slug: "other" });
  assert.equal(parseBlogPagePath("/en/about"), null);

  const now = new Date("2026-12-21T04:00:00Z");
  const ga = {
    connected: true,
    error: null,
    fetchedAt: now.toISOString(),
    propertyIdMasked: "12…34",
    affiliateEventError: null,
    pages7d: [
      { path: "/en/blog/top-post", views: 40, activeUsers: 30, sessions: 32 },
      { path: "/ko/blog/top-post", views: 10, activeUsers: 8, sessions: 9 },
      { path: "/en/blog/zero-post", views: 0, activeUsers: 0, sessions: 0 },
    ],
    pages28d: [
      { path: "/en/blog/top-post", views: 120 },
      { path: "/ko/blog/top-post", views: 30 },
    ],
    affiliate7d: [{ path: "/en/blog/top-post", events: 3 }],
    affiliate28d: [{ path: "/en/blog/top-post", events: 9 }],
    totals: {
      views7d: 50,
      views28d: 150,
      activeUsers7d: 38,
      sessions7d: 41,
      affiliateClicks7d: 3,
      affiliateClicks28d: 9,
    },
  };
  const posts = [
    { slug: "top-post", title: "Top Post", draft: false, publishedAt: "2026-12-01T00:00:00Z", topicId: "power-banks", contentProfile: "buying-guide" },
    { slug: "zero-post", title: "Zero Post", draft: false, publishedAt: "2026-12-01T00:00:00Z", topicId: "robot-vacuums", contentProfile: "buying-guide" },
    { slug: "draft-post", title: "Draft", draft: true, topicId: "laptops" },
  ];
  const snap = buildPostPerformanceSnapshot({ ga, posts, now, source: "ga4-live" });
  assert.equal(snap.connected, true);
  assert.equal(snap.posts["top-post"].views7d, 50);
  assert.equal(snap.posts["top-post"].views28d, 150);
  assert.equal(snap.posts["top-post"].affiliateClicks28d, 9);
  assert.equal(snap.posts["zero-post"].views28d, 0);
  assert.equal(snap.topPosts[0].slug, "top-post");
  assert.ok(snap.lowPosts.some((p) => p.slug === "zero-post" && p.zeroViews28d === true));
  assert.ok(snap.feedback.text.includes("top-post"));
  assert.ok(snap.feedback.text.includes("power-banks"));
  assert.ok(snap.feedback.text.includes("robot-vacuums"));

  // topic scores: top topic gets positive bonus, zero-view topic gets penalty
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "aipick-perf-"));
  const snapPath = path.join(tmpRoot, PERFORMANCE_SNAPSHOT_PATH);
  fs.mkdirSync(path.dirname(snapPath), { recursive: true });
  fs.writeFileSync(snapPath, JSON.stringify(snap), "utf8");
  const scores = getTopicPerformanceScores(tmpRoot);
  assert.ok(scores["power-banks"] > 0, `power-banks score ${scores["power-banks"]}`);
  assert.ok(scores["robot-vacuums"] < 0, `robot-vacuums score ${scores["robot-vacuums"]}`);
  assert.equal(
    buildWriterPerformanceFeedback(snap),
    snap.feedback.text,
  );
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}

// ---------- 4. disconnected snapshot → neutral feedback ----------
{
  const snap = buildPostPerformanceSnapshot({
    ga: { connected: false, error: "GA4_PROPERTY_ID 미설정" },
    posts: [],
    source: "ga4-live",
  });
  assert.equal(snap.connected, false);
  assert.ok(snap.feedback.text.includes("unavailable"));
  assert.deepEqual(getTopicPerformanceScores(ROOT + "/__missing__"), {});
}

console.log("admin-publish-queue.test: OK");
console.log(`predicted queue (${predictedOrder.length}): ${predictedOrder.join(" -> ")}`);
