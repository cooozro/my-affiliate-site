/**
 * Per-post performance snapshot (GA4 page views + affiliate_click events).
 *
 * A snapshot is written to data/automation/post-performance.json by
 * scripts/automation/post-performance.mjs. The admin dashboard reads it live or
 * falls back to this committed snapshot, and the writing module
 * (prompts / topic selection / CTA guidance) consumes its feedback section.
 */

import fs from "fs";
import path from "path";
import { inferPostTopic } from "./infer-post-topic.mjs";
import { THRESHOLDS } from "./performance-learning.mjs";

export const PERFORMANCE_SNAPSHOT_PATH = "data/automation/post-performance.json";
export const PERFORMANCE_FEEDBACK_PATH = "data/automation/performance-feedback.md";
export const PERFORMANCE_SCHEMA = "aipick.post-performance/2";

export { buildPerformanceLearning } from "./performance-learning.mjs";

const COHORT_ORDER = ["v1_legacy", "v2_phase2", "v2_new", "noindex_hold"];

function numOrZero(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function roundTo(value, digits) {
  if (value == null || !Number.isFinite(Number(value))) return null;
  const factor = 10 ** digits;
  return Math.round(Number(value) * factor) / factor;
}

const NEVER_PUBLISH_SLUGS = new Set([
  "welcome",
  "adsense-seo-checklist",
  "aipick-seo-precision-report",
]);

function kstLabel(iso) {
  if (!iso) return "";
  return new Intl.DateTimeFormat("ko-KR", {
    timeZone: "Asia/Seoul",
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(iso));
}

function dayAge(publishedAt, now) {
  if (!publishedAt) return null;
  const ms = now.getTime() - new Date(publishedAt).getTime();
  if (!Number.isFinite(ms)) return null;
  return Math.floor(ms / 86_400_000);
}

/** `/en/blog/slug` or `/ko/blog/slug/` → { locale, slug } */
export function parseBlogPagePath(pagePath) {
  const clean = String(pagePath ?? "").split(/[?#]/)[0].replace(/\/+$/, "");
  const match = clean.match(/^\/(en|ko)\/blog\/([^/]+)$/);
  if (!match) return null;
  return { locale: match[1], slug: match[2] };
}

function toPostDescriptor(post) {
  const topicId =
    post.topicId ||
    inferPostTopic(post.slug, {
      title: post.title ?? post.titleEn ?? "",
      tags: post.tags ?? [],
      contentAngle: post.contentAngle ?? undefined,
      category: post.category ?? undefined,
      topicCluster: post.topicCluster ?? undefined,
    }).id;
  return {
    slug: post.slug,
    title: post.title ?? post.titleEn ?? post.titleKo ?? post.slug,
    titleKo: post.titleKo ?? "",
    draft: Boolean(post.draft),
    publishedAt: post.publishedAt ?? null,
    date: post.date ?? null,
    topicId,
    contentProfile: post.contentProfile ?? "unknown",
    manualOrigin: Boolean(post.manualOrigin),
    legacyDraft: Boolean(post.legacyDraft),
    noindex: post.noindex === true,
  };
}

function summarizeCohortEntries(entries) {
  let posts = 0;
  let indexable = 0;
  let views28d = 0;
  let impressions28d = 0;
  let clicks28d = 0;
  let positionWeight = 0;
  let positionSum = 0;
  for (const entry of entries) {
    posts += 1;
    if (entry.indexable !== false) indexable += 1;
    views28d += numOrZero(entry.views28d);
    const imp = numOrZero(entry.impressions28d);
    impressions28d += imp;
    clicks28d += numOrZero(entry.clicks28d);
    if (imp > 0 && entry.position28d != null && Number.isFinite(Number(entry.position28d))) {
      positionWeight += imp;
      positionSum += Number(entry.position28d) * imp;
    }
  }
  return {
    posts,
    indexable,
    views28d,
    impressions28d,
    clicks28d,
    avgCtr: impressions28d > 0 ? roundTo(clicks28d / impressions28d, 4) : null,
    avgPosition: positionWeight > 0 ? roundTo(positionSum / positionWeight, 1) : null,
  };
}

function buildCohortSummary(postMetrics) {
  const entries = Object.values(postMetrics);
  const summary = {};
  for (const cohort of COHORT_ORDER) {
    const members = entries.filter((p) => p.cohort === cohort);
    const base = summarizeCohortEntries(members);
    if (cohort === "v2_phase2") {
      const byBatch = {};
      for (const member of members) {
        const batch = member.batch ?? "unassigned";
        (byBatch[batch] ??= []).push(member);
      }
      summary[cohort] = {
        ...base,
        byBatch: Object.fromEntries(
          Object.keys(byBatch)
            .sort()
            .map((batch) => [batch, summarizeCohortEntries(byBatch[batch])]),
        ),
      };
    } else {
      summary[cohort] = base;
    }
  }
  return summary;
}

/**
 * Build the performance snapshot from raw GA4 rows + post descriptors.
 *
 * @param {{
 *   ga: Awaited<ReturnType<typeof import('./ga-post-metrics.mjs').fetchGaPostMetrics>>,
 *   posts: Array<Record<string, unknown>>,
 *   now?: Date,
 *   source?: string,
 * }} input
 */
export function buildPostPerformanceSnapshot(input) {
  const { ga, posts } = input;
  const now = input.now ?? new Date();
  const generatedAt = ga?.fetchedAt ?? now.toISOString();
  const connected = Boolean(ga?.connected);

  const gscRaw = input.gsc ?? { connected: false, error: "GSC_SITE_URL 미설정" };
  const gscConnected = Boolean(gscRaw?.connected);
  const previous = input.previous && typeof input.previous === "object" ? input.previous : null;
  const preserveGsc = !gscConnected && Boolean(previous?.gsc?.connected);
  const cohortsBySlug = input.cohorts?.posts ?? {};
  const gscBySlug = gscConnected ? gscRaw.bySlug ?? {} : {};
  const gscPages = gscConnected ? gscRaw.pages ?? {} : {};
  const previousPosts = previous?.posts ?? {};
  const previousPages = Array.isArray(previous?.pages) ? previous.pages : [];

  const gscForSlug = (slug) => {
    if (gscConnected) return gscBySlug[slug] ?? null;
    if (!preserveGsc) return null;
    const p = previousPosts[slug];
    if (!p) return null;
    return {
      impressions7d: p.impressions7d ?? 0,
      clicks7d: p.clicks7d ?? 0,
      ctr7d: p.ctr7d ?? null,
      position7d: p.position7d ?? null,
      impressions28d: p.impressions28d ?? 0,
      clicks28d: p.clicks28d ?? 0,
      ctr28d: p.ctr28d ?? null,
      position28d: p.position28d ?? null,
      topQueries: Array.isArray(p.topQueries) ? p.topQueries : [],
    };
  };

  const cohortFor = (post) => {
    const entry = cohortsBySlug[post.slug];
    if (entry) {
      return {
        cohort: entry.cohort ?? "v1_legacy",
        phase2Bucket: entry.phase2Bucket ?? null,
        batch: entry.batch ?? null,
        indexable: entry.indexable !== false,
      };
    }
    const cohort = post.noindex ? "noindex_hold" : "v1_legacy";
    return {
      cohort,
      phase2Bucket: null,
      batch: null,
      indexable: !post.draft && !post.noindex && cohort !== "noindex_hold",
    };
  };

  const bySlug = new Map();
  const ensure = (slug) => {
    if (!bySlug.has(slug)) {
      bySlug.set(slug, {
        slug,
        views7d: 0,
        views28d: 0,
        viewsEn7d: 0,
        viewsKo7d: 0,
        activeUsers7d: 0,
        sessions7d: 0,
        affiliateClicks7d: 0,
        affiliateClicks28d: 0,
      });
    }
    return bySlug.get(slug);
  };

  const pageMap = new Map();
  const ensurePage = (pagePath, parsed) => {
    if (!pageMap.has(pagePath)) {
      pageMap.set(pagePath, {
        path: pagePath,
        locale: parsed?.locale ?? null,
        slug: parsed?.slug ?? null,
        views7d: 0,
        views28d: 0,
        activeUsers7d: 0,
        sessions7d: 0,
        affiliateClicks7d: 0,
        affiliateClicks28d: 0,
      });
    }
    return pageMap.get(pagePath);
  };

  for (const row of ga?.pages7d ?? []) {
    const parsed = parseBlogPagePath(row.path);
    if (!parsed) continue;
    const page = ensurePage(row.path, parsed);
    page.views7d = row.views;
    page.activeUsers7d = row.activeUsers ?? 0;
    page.sessions7d = row.sessions ?? 0;
    const post = ensure(parsed.slug);
    post.views7d += row.views;
    post.activeUsers7d += row.activeUsers ?? 0;
    post.sessions7d += row.sessions ?? 0;
    if (parsed.locale === "en") post.viewsEn7d += row.views;
    else post.viewsKo7d += row.views;
  }
  for (const row of ga?.pages28d ?? []) {
    const parsed = parseBlogPagePath(row.path);
    if (!parsed) continue;
    const page = ensurePage(row.path, parsed);
    page.views28d = row.views;
    const post = ensure(parsed.slug);
    post.views28d += row.views;
  }
  for (const row of ga?.affiliate7d ?? []) {
    const parsed = parseBlogPagePath(row.path);
    if (!parsed) continue;
    const page = ensurePage(row.path, parsed);
    page.affiliateClicks7d = row.events;
    const post = ensure(parsed.slug);
    post.affiliateClicks7d += row.events;
  }
  for (const row of ga?.affiliate28d ?? []) {
    const parsed = parseBlogPagePath(row.path);
    if (!parsed) continue;
    const page = ensurePage(row.path, parsed);
    page.affiliateClicks28d = row.events;
    const post = ensure(parsed.slug);
    post.affiliateClicks28d += row.events;
  }

  const descriptors = posts.map(toPostDescriptor);
  const published = descriptors.filter(
    (post) => !post.draft && !NEVER_PUBLISH_SLUGS.has(post.slug),
  );

  const metricFor = (slug) =>
    bySlug.get(slug) ?? {
      slug,
      views7d: 0,
      views28d: 0,
      viewsEn7d: 0,
      viewsKo7d: 0,
      activeUsers7d: 0,
      sessions7d: 0,
      affiliateClicks7d: 0,
      affiliateClicks28d: 0,
    };

  const postMetrics = {};
  for (const post of descriptors) {
    const baseMetric = metricFor(post.slug);
    const cohortInfo = cohortFor(post);
    const gsc = gscForSlug(post.slug);
    const impressions7d = numOrZero(gsc?.impressions7d);
    const clicks7d = numOrZero(gsc?.clicks7d);
    const impressions28d = numOrZero(gsc?.impressions28d);
    const clicks28d = numOrZero(gsc?.clicks28d);
    postMetrics[post.slug] = {
      ...baseMetric,
      impressions7d,
      clicks7d,
      ctr7d: gsc?.ctr7d ?? (impressions7d > 0 ? roundTo(clicks7d / impressions7d, 4) : null),
      position7d: gsc?.position7d ?? null,
      impressions28d,
      clicks28d,
      ctr28d: gsc?.ctr28d ?? (impressions28d > 0 ? roundTo(clicks28d / impressions28d, 4) : null),
      position28d: gsc?.position28d ?? null,
      topQueries: Array.isArray(gsc?.topQueries) ? gsc.topQueries : [],
      cohort: cohortInfo.cohort,
      phase2Bucket: cohortInfo.phase2Bucket,
      batch: cohortInfo.batch,
      contentProfile: post.contentProfile,
      topicId: post.topicId,
      indexable: cohortInfo.indexable,
      publishedAt: post.publishedAt ?? post.date ?? null,
      ageDays: dayAge(post.publishedAt ?? post.date ?? null, now),
    };
  }

  const publishedWithMetrics = published.map((post) => {
    const m = metricFor(post.slug);
    const publishedIso = post.publishedAt ?? post.date ?? null;
    return {
      slug: post.slug,
      title: post.title,
      titleKo: post.titleKo,
      topicId: post.topicId,
      contentProfile: post.contentProfile,
      publishedAt: post.publishedAt ?? post.date ?? null,
      ageDays: dayAge(publishedIso, now),
      views7d: m.views7d,
      views28d: m.views28d,
      activeUsers7d: m.activeUsers7d,
      sessions7d: m.sessions7d,
      affiliateClicks7d: m.affiliateClicks7d,
      affiliateClicks28d: m.affiliateClicks28d,
    };
  });

  const topPosts = [...publishedWithMetrics]
    .sort(
      (a, b) =>
        b.views7d - a.views7d ||
        b.views28d - a.views28d ||
        b.affiliateClicks28d - a.affiliateClicks28d ||
        a.slug.localeCompare(b.slug),
    )
    .slice(0, 8);

  const lowPosts = [...publishedWithMetrics]
    .filter((p) => (p.ageDays ?? 0) >= 3)
    .sort(
      (a, b) =>
        a.views28d - b.views28d ||
        a.views7d - b.views7d ||
        b.affiliateClicks28d - a.affiliateClicks28d,
    )
    .slice(0, 12)
    .map((p) => ({ ...p, zeroViews28d: p.views28d === 0 }));

  const topicMap = new Map();
  for (const post of publishedWithMetrics) {
    const entry = topicMap.get(post.topicId) ?? {
      topicId: post.topicId,
      posts: 0,
      views7d: 0,
      views28d: 0,
      affiliateClicks28d: 0,
      impressions28d: 0,
      clicks28d: 0,
    };
    entry.posts += 1;
    entry.views7d += post.views7d;
    entry.views28d += post.views28d;
    entry.affiliateClicks28d += post.affiliateClicks28d;
    const gm = postMetrics[post.slug] ?? {};
    entry.impressions28d += numOrZero(gm.impressions28d);
    entry.clicks28d += numOrZero(gm.clicks28d);
    topicMap.set(post.topicId, entry);
  }
  const topicPerformance = [...topicMap.values()]
    .map((t) => ({
      ...t,
      avgViews7d: Math.round((t.views7d / Math.max(1, t.posts)) * 10) / 10,
      avgViews28d: Math.round((t.views28d / Math.max(1, t.posts)) * 10) / 10,
      avgCtr: t.impressions28d > 0 ? roundTo(t.clicks28d / t.impressions28d, 4) : null,
    }))
    .sort(
      (a, b) =>
        b.avgViews28d - a.avgViews28d ||
        b.views28d - a.views28d ||
        a.topicId.localeCompare(b.topicId),
    );

  const enViews = publishedWithMetrics.reduce(
    (acc, p) => acc + (metricFor(p.slug).viewsEn7d ?? 0),
    0,
  );
  const koViews = publishedWithMetrics.reduce(
    (acc, p) => acc + (metricFor(p.slug).viewsKo7d ?? 0),
    0,
  );

  const gscTotals = gscConnected
    ? gscRaw.totals ?? {}
    : preserveGsc
      ? {
          impressions7d: previous.totals?.impressions7d,
          impressions28d: previous.totals?.impressions28d,
          clicks7d: previous.totals?.clicks7d,
          clicks28d: previous.totals?.clicks28d,
        }
      : {};
  const gscLocale = gscConnected
    ? gscRaw.localeSplit ?? {}
    : preserveGsc
      ? {
          enImpressions7d: previous.localeSplit?.enImpressions7d,
          koImpressions7d: previous.localeSplit?.koImpressions7d,
          enImpressions28d: previous.localeSplit?.enImpressions28d,
          koImpressions28d: previous.localeSplit?.koImpressions28d,
        }
      : {};

  const pages = [...pageMap.values()]
    .map((page) => {
      const g =
        (gscConnected ? gscPages[page.path] : null) ??
        (preserveGsc ? previousPages.find((p) => p.path === page.path) : null);
      const impressions7d = numOrZero(g?.impressions7d);
      const clicks7d = numOrZero(g?.clicks7d);
      const impressions28d = numOrZero(g?.impressions28d);
      const clicks28d = numOrZero(g?.clicks28d);
      return {
        ...page,
        impressions7d,
        clicks7d,
        ctr7d: g?.ctr7d ?? (impressions7d > 0 ? roundTo(clicks7d / impressions7d, 4) : null),
        position7d: g?.position7d ?? null,
        impressions28d,
        clicks28d,
        ctr28d: g?.ctr28d ?? (impressions28d > 0 ? roundTo(clicks28d / impressions28d, 4) : null),
        position28d: g?.position28d ?? null,
      };
    })
    .sort((a, b) => b.views7d - a.views7d);

  const gscBlock = {
    connected: gscConnected,
    propertyUri: gscRaw?.propertyUri ?? null,
    fetchedAt: gscRaw?.fetchedAt ?? null,
    lagDays: gscRaw?.lagDays ?? THRESHOLDS.GSC_LAG_DAYS,
    windows: gscRaw?.windows ?? { week: "7d", month: "28d" },
    error: gscRaw?.error ?? null,
    ...(preserveGsc
      ? { preservedFrom: previous.gsc?.fetchedAt ?? previous.generatedAt ?? null }
      : {}),
    ...(gscConnected ? { byQuery: Array.isArray(gscRaw.byQuery) ? gscRaw.byQuery : [] } : {}),
  };

  const indexing = input.indexing ?? {
    connected: false,
    inspectedAt: null,
    error: gscConnected ? "URL Inspection 관찰자 미가동(PR-A2)" : "GSC_SITE_URL 미설정",
    bySlug: {},
  };

  const baseTotals = ga?.totals ?? {
    views7d: 0,
    views28d: 0,
    activeUsers7d: 0,
    sessions7d: 0,
    affiliateClicks7d: 0,
    affiliateClicks28d: 0,
  };
  const snapshot = {
    schema: PERFORMANCE_SCHEMA,
    generatedAt,
    generatedAtKst: kstLabel(generatedAt),
    source: input.source ?? "ga4-live",
    connected,
    error: ga?.error ?? null,
    affiliateEventError: ga?.affiliateEventError ?? null,
    propertyIdMasked: ga?.propertyIdMasked ?? null,
    gsc: gscBlock,
    indexing,
    dateRanges: {
      week: "7daysAgo ~ today",
      month: "28daysAgo ~ today",
    },
    totals: {
      ...baseTotals,
      impressions7d: numOrZero(gscTotals.impressions7d),
      impressions28d: numOrZero(gscTotals.impressions28d),
      clicks7d: numOrZero(gscTotals.clicks7d),
      clicks28d: numOrZero(gscTotals.clicks28d),
      engagementRate7d: baseTotals.engagementRate7d ?? null,
      avgSessionSec7d: baseTotals.avgSessionSec7d ?? null,
    },
    localeSplit: {
      enViews7d: enViews,
      koViews7d: koViews,
      enImpressions7d: numOrZero(gscLocale.enImpressions7d),
      koImpressions7d: numOrZero(gscLocale.koImpressions7d),
      enImpressions28d: numOrZero(gscLocale.enImpressions28d),
      koImpressions28d: numOrZero(gscLocale.koImpressions28d),
    },
    posts: postMetrics,
    pages,
    topPosts,
    lowPosts,
    topicPerformance,
    cohorts: buildCohortSummary(postMetrics),
    feedback: null,
  };
  snapshot.feedback = buildPerformanceFeedbackObject(snapshot);
  return snapshot;
}

/**
 * Feedback object handed to the writing module (topic pick, prompt, CTA).
 */
export function buildPerformanceFeedbackObject(snapshot) {
  const totals = snapshot?.totals ?? { views7d: 0, views28d: 0, affiliateClicks7d: 0, affiliateClicks28d: 0 };
  const topicPerformance = snapshot?.topicPerformance ?? [];
  const topPosts = snapshot?.topPosts ?? [];
  const lowPosts = snapshot?.lowPosts ?? [];
  const connected = Boolean(snapshot?.connected);
  const hasTraffic = connected && (totals.views28d > 0 || totals.views7d > 0);

  const topTopics = hasTraffic
    ? topicPerformance.filter((t) => t.views28d > 0).slice(0, 4)
    : [];
  const lowTopics = hasTraffic
    ? topicPerformance
        .filter((t) => t.views28d === 0)
        .slice(-4)
        .reverse()
        .map((t) => ({ topicId: t.topicId, posts: t.posts }))
    : [];

  const highViewsNoClicks = hasTraffic
    ? topPosts
        .filter((p) => p.views7d >= 10 && p.affiliateClicks7d === 0)
        .slice(0, 4)
        .map((p) => p.slug)
    : [];
  const clickLeaders = hasTraffic
    ? [...topPosts]
        .filter((p) => p.affiliateClicks28d > 0)
        .sort((a, b) => b.affiliateClicks28d - a.affiliateClicks28d)
        .slice(0, 4)
        .map((p) => p.slug)
    : [];

  const localeSplit = snapshot?.localeSplit ?? { enViews7d: 0, koViews7d: 0 };
  const bestLocale =
    localeSplit.enViews7d === 0 && localeSplit.koViews7d === 0
      ? null
      : localeSplit.enViews7d >= localeSplit.koViews7d
        ? "en"
        : "ko";

  const gscPosts = Object.values(snapshot?.posts ?? {}).filter(
    (p) => p && p.slug && p.indexable !== false && p.cohort !== "noindex_hold",
  );
  const gscConnected = Boolean(snapshot?.gsc?.connected);
  const lowCtrHighImpression = gscConnected
    ? gscPosts
        .filter(
          (p) =>
            numOrZero(p.impressions28d) >= THRESHOLDS.MIN_IMPRESSIONS_IMPROVE &&
            p.ctr28d != null &&
            Number(p.ctr28d) < THRESHOLDS.LOW_CTR,
        )
        .sort(
          (a, b) =>
            numOrZero(b.impressions28d) - numOrZero(a.impressions28d) ||
            a.slug.localeCompare(b.slug),
        )
        .slice(0, 8)
        .map((p) => ({
          slug: p.slug,
          title: snapshot?.topPosts?.find((t) => t.slug === p.slug)?.title ?? p.slug,
          impressions28d: numOrZero(p.impressions28d),
          ctr28d: p.ctr28d,
          position28d: p.position28d ?? null,
        }))
    : [];
  const strikingDistance = gscConnected
    ? gscPosts
        .filter((p) => {
          const pos = p.position28d == null ? null : Number(p.position28d);
          return (
            numOrZero(p.impressions28d) >= THRESHOLDS.MIN_IMPRESSIONS_IMPROVE &&
            pos != null &&
            pos >= THRESHOLDS.STRIKING_POSITION_MIN &&
            pos <= THRESHOLDS.STRIKING_POSITION_MAX
          );
        })
        .sort(
          (a, b) =>
            numOrZero(b.impressions28d) - numOrZero(a.impressions28d) ||
            a.slug.localeCompare(b.slug),
        )
        .slice(0, 8)
        .map((p) => ({
          slug: p.slug,
          title: snapshot?.topPosts?.find((t) => t.slug === p.slug)?.title ?? p.slug,
          impressions28d: numOrZero(p.impressions28d),
          position28d: p.position28d ?? null,
        }))
    : [];
  const notIndexed = snapshot?.indexing?.connected
    ? Object.entries(snapshot.indexing.bySlug ?? {})
        .filter(([, v]) => v?.verdict === "NOT_INDEXED")
        .map(([slug, v]) => ({ slug, coverageState: v.coverageState ?? null }))
    : [];
  const topQueries = [];
  const seenQueries = new Set();
  for (const q of snapshot?.gsc?.byQuery ?? []) {
    if (!q?.query || seenQueries.has(q.query)) continue;
    seenQueries.add(q.query);
    topQueries.push(q.query);
    if (topQueries.length >= 8) break;
  }
  const gscFeedback = {
    connected: gscConnected,
    topQueries,
    lowCtrHighImpression,
    strikingDistance,
    notIndexed,
  };

  const feedback = {
    hasTraffic,
    generatedAt: snapshot?.generatedAt ?? null,
    topTopics: topTopics.map((t) => ({
      topicId: t.topicId,
      posts: t.posts,
      avgViews28d: t.avgViews28d,
      views28d: t.views28d,
    })),
    lowTopics,
    topPosts: topPosts
      .filter((p) => p.views28d > 0 || p.views7d > 0)
      .slice(0, 5)
      .map((p) => ({
        slug: p.slug,
        title: p.title,
        views7d: p.views7d,
        views28d: p.views28d,
        affiliateClicks28d: p.affiliateClicks28d,
      })),
    lowPosts: lowPosts
      .slice(0, 5)
      .map((p) => ({
        slug: p.slug,
        title: p.title,
        views7d: p.views7d,
        views28d: p.views28d,
        ageDays: p.ageDays,
      })),
    highViewsNoClicks,
    clickLeaders,
    bestLocale,
    localeSplit,
    gsc: gscFeedback,
  };
  feedback.text = buildWriterPerformanceFeedback(snapshot, feedback);
  return feedback;
}

/**
 * Concise Markdown section injected into writer prompts (user prompt / Cursor
 * prompt) and saved as data/automation/performance-feedback.md.
 */
export function buildWriterPerformanceFeedback(snapshot, feedbackInput) {
  const feedback = feedbackInput ?? buildPerformanceFeedbackObject(snapshot);
  if (!snapshot?.connected) {
    return `PERFORMANCE FEEDBACK (GA4): unavailable (${snapshot?.error ?? "GA4 not connected"}). Write by editorial standards only.`;
  }
  if (!feedback.hasTraffic) {
    return "PERFORMANCE FEEDBACK (GA4): connected but no blog traffic recorded yet. Keep building coverage; no topic bias applied.";
  }

  const lines = [];
  lines.push(
    `PERFORMANCE FEEDBACK (GA4, ${snapshot.dateRanges?.week ?? "7d"} / ${snapshot.dateRanges?.month ?? "28d"}, generated ${snapshot.generatedAtKst ?? snapshot.generatedAt}):`,
  );
  lines.push(
    `- Blog totals: 7d ${snapshot.totals.views7d} views / 28d ${snapshot.totals.views28d} views; affiliate_click 7d ${snapshot.totals.affiliateClicks7d} / 28d ${snapshot.totals.affiliateClicks28d}. Language split (7d): EN ${snapshot.localeSplit.enViews7d} vs KO ${snapshot.localeSplit.koViews7d}.`,
  );

  if (feedback.topTopics.length > 0) {
    lines.push(
      `- Strong topics (repeat depth, fresh angles, similar format): ${feedback.topTopics
        .map((t) => `${t.topicId} (avg 28d ${t.avgViews28d}, total ${t.views28d})`)
        .join("; ")}.`,
    );
  }
  if (feedback.topPosts.length > 0) {
    lines.push(
      `- Top articles: ${feedback.topPosts
        .map((p) => `"${p.title}" [${p.slug}] 7d ${p.views7d} / 28d ${p.views28d} views, ${p.affiliateClicks28d} clicks`)
        .join(" | ")}.`,
    );
  }
  if (feedback.lowTopics.length > 0) {
    lines.push(
      `- Weak coverage (zero 28d views — do not clone the same thin angle; only revisit with a clearly better comparison, fresher prices, deeper FAQ): ${feedback.lowTopics
        .map((t) => `${t.topicId} (${t.posts} post)`)
        .join(", ")}.`,
    );
  }
  if (feedback.lowPosts.length > 0) {
    lines.push(
      `- Low-performing posts (avoid repeating their angle/outline): ${feedback.lowPosts
        .map((p) => `"${p.title}" 28d ${p.views28d}`)
        .join(" | ")}.`,
    );
  }
  if (feedback.clickLeaders.length > 0) {
    lines.push(
      `- Affiliate click leaders (copy their comparison-table/CTA placement): ${feedback.clickLeaders.join(", ")}.`,
    );
  }
  if (feedback.highViewsNoClicks.length > 0) {
    lines.push(
      `- Views but no affiliate clicks (improve CTA context: concrete price/lowest-price line, who-should-buy verdict box, clearer comparison table — stay AdSense-safe, no hard-sell): ${feedback.highViewsNoClicks.join(", ")}.`,
    );
  }
  if (feedback.bestLocale) {
    lines.push(
      `- Priority language: ${feedback.bestLocale === "en" ? "English" : "Korean"} (more traffic in 7d) — keep both locales complete, put extra model/price detail where traffic is stronger.`,
    );
  }

  const gsc = feedback.gsc ?? { connected: false };
  if (gsc.connected) {
    const imp = numOrZero(snapshot.totals?.impressions28d);
    const clicks = numOrZero(snapshot.totals?.clicks28d);
    if (imp > 0) {
      let posWeight = 0;
      let posSum = 0;
      for (const p of Object.values(snapshot.posts ?? {})) {
        const pImp = numOrZero(p?.impressions28d);
        if (pImp > 0 && p?.position28d != null && Number.isFinite(Number(p.position28d))) {
          posWeight += pImp;
          posSum += Number(p.position28d) * pImp;
        }
      }
      const avgPos = posWeight > 0 ? roundTo(posSum / posWeight, 1) : null;
      const ctrPct = ((clicks / imp) * 100).toFixed(1);
      const queryPart = (gsc.topQueries ?? []).length
        ? ` — top queries: ${gsc.topQueries.slice(0, 3).map((q) => `"${q}"`).join(", ")}`
        : "";
      lines.push(
        `- Search performance (GSC 28d, final): impressions ${imp} / clicks ${clicks} / CTR ${ctrPct}% / avg position ${avgPos ?? "n/a"}${queryPart}.`,
      );
      if ((gsc.lowCtrHighImpression ?? []).length > 0) {
        lines.push(
          `- High impressions but low CTR (title/meta/lead candidates): ${gsc.lowCtrHighImpression
            .map(
              (p) =>
                `"${p.title}" [${p.slug}] imp ${p.impressions28d} ctr ${(Number(p.ctr28d) * 100).toFixed(1)}% pos ${p.position28d ?? "n/a"}`,
            )
            .join(" | ")}.`,
        );
      }
      if ((gsc.strikingDistance ?? []).length > 0) {
        lines.push(
          `- Striking distance (4–20, add H2 answer): ${gsc.strikingDistance
            .map((p) => `"${p.title}" [${p.slug}] imp ${p.impressions28d} pos ${p.position28d ?? "n/a"}`)
            .join(" | ")}.`,
        );
      }
      if ((gsc.notIndexed ?? []).length > 0) {
        lines.push(
          `- Not indexed: ${gsc.notIndexed.map((p) => p.slug).join(", ")}.`,
        );
      }
    } else {
      lines.push(
        "- Brand-new visibility: GSC connected, no impressions yet — keep building coverage, no topic bias applied.",
      );
    }
  } else {
    lines.push(
      `- Search performance (GSC): not connected (${snapshot.gsc?.error ?? "GSC_SITE_URL 미설정"}) — GA4 only.`,
    );
  }

  lines.push(
    "- Use this feedback only to sharpen topic choice, structure, comparison data, FAQ and CTA. Never paste traffic numbers or GA metrics into the article body.",
  );
  return lines.join("\n");
}

/** Read the committed snapshot from disk (write scripts / topic picker). */
export function loadPerformanceSnapshot(root = process.cwd()) {
  try {
    const file = path.join(root, PERFORMANCE_SNAPSHOT_PATH);
    if (!fs.existsSync(file)) return null;
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

/** Markdown feedback section for prompts; empty string when no snapshot. */
export function loadPerformancePromptSection(root = process.cwd()) {
  const snapshot = loadPerformanceSnapshot(root);
  if (!snapshot) return "";
  const text =
    snapshot.feedback?.text ?? buildWriterPerformanceFeedback(snapshot);
  return text ? `\n## PERFORMANCE FEEDBACK (GA4 — use, never quote numbers in body)\n${text}\n` : "";
}

/**
 * Gentle topic-selection bonus from snapshot topic performance.
 * Empty object until GA4 shows real traffic.
 * @returns {Record<string, number>}
 */
export function getTopicPerformanceScores(root = process.cwd()) {
  const snapshot = loadPerformanceSnapshot(root);
  if (!snapshot?.connected) return {};
  const totalViews =
    (snapshot.totals?.views28d ?? 0) + (snapshot.totals?.views7d ?? 0);
  if (totalViews <= 0) return {};

  const topics = Array.isArray(snapshot.topicPerformance)
    ? snapshot.topicPerformance
    : [];
  const maxAvg = Math.max(0, ...topics.map((t) => Number(t.avgViews28d) || 0));
  const scores = {};
  for (const t of topics) {
    const avg = Number(t.avgViews28d) || 0;
    if (avg <= 0) {
      scores[t.topicId] = -3;
    } else if (maxAvg > 0) {
      const ratio = avg / maxAvg;
      scores[t.topicId] = ratio >= 0.6 ? 4 : Math.max(1, Math.round(ratio * 3));
    }
  }
  return scores;
}

export function performanceSnapshotMeta(snapshot) {
  if (!snapshot) return null;
  return {
    generatedAt: snapshot.generatedAt ?? null,
    generatedAtKst: snapshot.generatedAtKst ?? null,
    source: snapshot.source ?? null,
    connected: Boolean(snapshot.connected),
    error: snapshot.error ?? null,
  };
}
