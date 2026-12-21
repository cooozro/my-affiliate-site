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

export const PERFORMANCE_SNAPSHOT_PATH = "data/automation/post-performance.json";
export const PERFORMANCE_FEEDBACK_PATH = "data/automation/performance-feedback.md";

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
  };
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
    postMetrics[post.slug] = metricFor(post.slug);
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
    };
    entry.posts += 1;
    entry.views7d += post.views7d;
    entry.views28d += post.views28d;
    entry.affiliateClicks28d += post.affiliateClicks28d;
    topicMap.set(post.topicId, entry);
  }
  const topicPerformance = [...topicMap.values()]
    .map((t) => ({
      ...t,
      avgViews7d: Math.round((t.views7d / Math.max(1, t.posts)) * 10) / 10,
      avgViews28d: Math.round((t.views28d / Math.max(1, t.posts)) * 10) / 10,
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

  const snapshot = {
    generatedAt,
    generatedAtKst: kstLabel(generatedAt),
    source: input.source ?? "ga4-live",
    connected,
    error: ga?.error ?? null,
    affiliateEventError: ga?.affiliateEventError ?? null,
    propertyIdMasked: ga?.propertyIdMasked ?? null,
    dateRanges: {
      week: "7daysAgo ~ today",
      month: "28daysAgo ~ today",
    },
    totals: ga?.totals ?? {
      views7d: 0,
      views28d: 0,
      activeUsers7d: 0,
      sessions7d: 0,
      affiliateClicks7d: 0,
      affiliateClicks28d: 0,
    },
    localeSplit: { enViews7d: enViews, koViews7d: koViews },
    posts: postMetrics,
    pages: [...pageMap.values()].sort((a, b) => b.views7d - a.views7d),
    topPosts,
    lowPosts,
    topicPerformance,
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
