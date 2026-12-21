/**
 * Predict the automation publish order for admin (Posts list top section).
 *
 * Mirrors `scripts/automation/posts-fs.mjs` (listDrafts) + `publish-draft.mjs`
 * (daily quota: 4 new + 1 legacy draft/day, topic diversity / taxonomy spread)
 * WITHOUT touching the filesystem — callers pass post descriptors that already
 * carry frontmatter fields. This keeps the admin order identical to what the
 * next publish-slot runs will actually pick.
 */

import { PRODUCT_TOPICS, POST_TOPIC_IDS } from "./product-taxonomy.mjs";
import { inferPostTopic, getPublishTopicHistory } from "./infer-post-topic.mjs";
import {
  wouldViolateTopicDiversity,
  wouldViolateTaxonomyGroupSpread,
} from "./topic-diversity.mjs";
import { getRoadmapPhase } from "./content-roadmap.mjs";
import {
  MAX_PUBLISH_PER_DAY,
  MAX_LEGACY_PUBLISH_PER_DAY,
} from "./publish-schedule.mjs";

/** Must match scripts/automation/posts-fs.mjs NEVER_PUBLISH_SLUGS. */
export const NEVER_PUBLISH_SLUGS = new Set([
  "welcome",
  "adsense-seo-checklist",
  "aipick-seo-precision-report",
]);

/** Fallback list from posts-fs.mjs LEGACY_DRAFT_SLUGS (when legacyDraft flag missing). */
export const LEGACY_DRAFT_FALLBACK_SLUGS = new Set([
  "2026-power-banks-anker-737-review",
  "2026-gaming-consoles-buying-guide",
  "2026-washing-machines-buying-guide",
  "2026-robot-vacuums-ecovacs-deebot-x8-review",
  "oled-vs-qled-hdmi-2-1-screen-size-smart-os-2026",
  "2026-webcams-elgato-facecam-pro-review",
]);

const MAX_FUTURE_DAYS = 30;

/**
 * @typedef {{
 *   slug: string,
 *   draft?: boolean,
 *   title?: string,
 *   tags?: string[],
 *   topicId?: string | null,
 *   topicCluster?: string | null,
 *   contentAngle?: string | null,
 *   category?: string | null,
 *   contentProfile?: string | null,
 *   automationBuffer?: boolean,
 *   manualOrigin?: boolean,
 *   legacyDraft?: boolean,
 *   publishAfter?: string | null,
 *   scheduledPublishDate?: string | null,
 *   createSortKey?: string,
 *   hasEn?: boolean,
 *   hasKo?: boolean,
 *   publishedAt?: string | null,
 *   date?: string | null,
 * }} QueuePostDescriptor
 */

function kstDateString(date = new Date()) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

function isLegacyDraftPost(slug, descriptor) {
  if (descriptor?.legacyDraft === true) return true;
  if (descriptor?.legacyDraft === false) return false;
  return LEGACY_DRAFT_FALLBACK_SLUGS.has(slug);
}

function postTopic(descriptor) {
  return inferPostTopic(descriptor.slug, {
    title: descriptor.title ?? descriptor.titleEn ?? "",
    tags: descriptor.tags ?? [],
    topicId: descriptor.topicId ?? undefined,
    topicCluster: descriptor.topicCluster ?? undefined,
    contentAngle: descriptor.contentAngle ?? undefined,
    category: descriptor.category ?? undefined,
  });
}

function topicDefFor(topic) {
  return (
    PRODUCT_TOPICS.find((t) => t.id === topic.id) ?? {
      id: topic.id,
      category: topic.category,
      topicCluster: topic.cluster,
    }
  );
}

/** Synthetic topic coverage equivalent to getTopicFormatCoverage(). */
function buildCoverageFromDescriptors(posts) {
  const coverage = new Map();
  for (const post of posts) {
    if (post.hasEn === false) continue;
    const inferred = postTopic(post);
    const topicId =
      typeof post.topicId === "string" && post.topicId.trim()
        ? post.topicId.trim()
        : inferred.id;
    if (!POST_TOPIC_IDS.has(topicId)) continue;
    const profile = String(post.contentProfile ?? "buying-guide");
    const entry = coverage.get(topicId) ?? {
      publishedFormats: new Set(),
      draftFormats: new Set(),
      slugs: [],
    };
    if (post.draft) entry.draftFormats.add(profile);
    else entry.publishedFormats.add(profile);
    entry.slugs.push(post.slug);
    coverage.set(topicId, entry);
  }
  return coverage;
}

/** Mirrors listDrafts() candidate filter in scripts/automation/posts-fs.mjs. */
export function isPublishQueueDraft(post) {
  if (!post?.draft) return false;
  if (post.hasEn === false || post.hasKo === false) return false;
  if (NEVER_PUBLISH_SLUGS.has(post.slug)) return false;
  if (post.automationBuffer === false) return false;
  if (Array.isArray(post.tags) && post.tags.includes("internal")) return false;
  return true;
}

export function deferredUntilDate(post) {
  const raw = post?.publishAfter ?? post?.scheduledPublishDate ?? null;
  if (!raw) return null;
  const scheduled = String(raw).slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(scheduled) ? scheduled : null;
}

function isDeferred(post, todayKst) {
  if (NEVER_PUBLISH_SLUGS.has(post.slug)) return true;
  if (post.automationBuffer === false) return true;
  if (Array.isArray(post.tags) && post.tags.includes("internal")) return true;
  const until = deferredUntilDate(post);
  return Boolean(until && until > todayKst);
}

function createdSortValue(post) {
  return (
    post.createSortKey ??
    post.createdAt ??
    (post.draft ? "9999-12-31T23:59:59.999Z" : post.date ?? "")
  );
}

function compareByCreatedAsc(a, b) {
  const ca = String(createdSortValue(a));
  const cb = String(createdSortValue(b));
  if (ca !== cb) return ca < cb ? -1 : 1;
  return a.slug.localeCompare(b.slug);
}

function pickNext(candidates, history, roadmapPhase, coverage) {
  for (const draft of candidates) {
    const topic = draft.topic;
    const topicDef = topicDefFor(topic);
    const violation = wouldViolateTopicDiversity(
      {
        id: topic.id,
        category: topic.category,
        topicCluster: topicDef.topicCluster ?? topic.cluster,
      },
      history,
    );
    const taxViolation = wouldViolateTaxonomyGroupSpread(
      topicDef,
      roadmapPhase,
      coverage,
    );
    if (!violation.blocked && !taxViolation.blocked) {
      return draft;
    }
  }
  return null;
}

function countPublishedForQuota(posts, todayKst) {
  let publishedToday = 0;
  let legacyToday = 0;
  for (const post of posts) {
    if (post.draft) continue;
    if (post.hasEn === false) continue;
    if (NEVER_PUBLISH_SLUGS.has(post.slug)) continue;
    const pubKst = post.publishedAt
      ? kstDateString(new Date(post.publishedAt))
      : String(post.date ?? "").slice(0, 10);
    if (pubKst !== todayKst) continue;
    publishedToday += 1;
    if (isLegacyDraftPost(post.slug, post)) legacyToday += 1;
  }
  return { publishedToday, legacyToday };
}

/**
 * @param {QueuePostDescriptor[]} posts — every post row (draft + published)
 * @param {Record<string, unknown>} [state] — data/automation/state.json
 * @param {{ now?: Date }} [options]
 */
export function computePublishQueue(posts, state = {}, options = {}) {
  const now = options.now ?? new Date();
  const todayKst = kstDateString(now);

  const coverage = buildCoverageFromDescriptors(posts);
  const roadmapPhase = getRoadmapPhase(coverage);

  const allQueueDrafts = posts.filter(isPublishQueueDraft);
  const legacyRemaining = posts.some(
    (p) => p.draft && isLegacyDraftPost(p.slug, p),
  );
  const legacyInQueue = allQueueDrafts.some((p) =>
    isLegacyDraftPost(p.slug, p),
  );
  const { publishedToday, legacyToday } = countPublishedForQuota(
    posts,
    todayKst,
  );
  const newToday = Math.max(0, publishedToday - legacyToday);
  const newQuotaLeft = Math.max(0, MAX_PUBLISH_PER_DAY - newToday);
  const legacyQuotaLeft =
    legacyRemaining && legacyToday < MAX_LEGACY_PUBLISH_PER_DAY
      ? Math.max(0, MAX_LEGACY_PUBLISH_PER_DAY - legacyToday)
      : 0;
  const dailyCap =
    MAX_PUBLISH_PER_DAY +
    (legacyRemaining && (legacyInQueue || legacyToday > 0)
      ? MAX_LEGACY_PUBLISH_PER_DAY
      : 0);

  const active = [];
  const deferred = [];
  for (const post of allQueueDrafts) {
    if (isDeferred(post, todayKst)) {
      deferred.push(post);
    } else {
      active.push(post);
    }
  }
  active.sort(compareByCreatedAsc);
  deferred.sort(compareByCreatedAsc);

  const withTopics = active.map((post) => ({
    descriptor: post,
    slug: post.slug,
    legacyDraft: isLegacyDraftPost(post.slug, post),
    topic: postTopic(post),
  }));

  let remaining = [...withTopics];
  let history = [...getPublishTopicHistory(state)];
  let dayOffset = 0;
  let nq = newQuotaLeft;
  let lq = legacyQuotaLeft;
  const ordered = [];

  while (remaining.length > 0 && dayOffset < MAX_FUTURE_DAYS) {
    let pickedThisDay = 0;

    while (true) {
      const allowed = remaining.filter((d) =>
        d.legacyDraft ? lq > 0 : nq > 0,
      );
      if (allowed.length === 0) break;

      const picked = pickNext(allowed, history, roadmapPhase, coverage);
      if (!picked) {
        // Topic diversity / taxonomy spread blocks every quota-allowed draft.
        // History does not change until a publish, so stop simulating.
        remaining = [];
        break;
      }

      ordered.push({
        slug: picked.slug,
        legacyDraft: picked.legacyDraft,
        dayOffset,
        topicId: picked.topic.id,
      });
      pickedThisDay += 1;
      if (picked.legacyDraft) lq -= 1;
      else nq -= 1;

      const topicDef = topicDefFor(picked.topic);
      history = [
        ...history,
        {
          id: picked.topic.id,
          category: picked.topic.category,
          cluster: topicDef.topicCluster ?? picked.topic.cluster,
          at: now.toISOString(),
        },
      ].slice(-30);
      remaining = remaining.filter((d) => d.slug !== picked.slug);
    }

    dayOffset += 1;
    nq = MAX_PUBLISH_PER_DAY;
    lq = remaining.some((d) => d.legacyDraft)
      ? MAX_LEGACY_PUBLISH_PER_DAY
      : 0;

    if (pickedThisDay === 0) break;
  }

  const rankBySlug = new Map();
  const entries = [];

  ordered.forEach((item, index) => {
    const descriptor = posts.find((p) => p.slug === item.slug);
    let note = "";
    if (index === 0) {
      note = item.dayOffset === 0 ? "다음 발행 예정" : "다음 발행 슬롯 대기 (오늘 할당량 소진)";
    } else if (item.dayOffset === 0) {
      note = "오늘 발행 대기";
    } else if (item.legacyDraft) {
      note = "legacy 초안 슬롯 (하루 1편)";
    } else {
      note = `오늘 할당량 소진 — ${item.dayOffset}일 후 슬롯`;
    }
    const entry = {
      slug: item.slug,
      rank: index + 1,
      status: index === 0 ? "next" : "queued",
      legacyDraft: item.legacyDraft,
      dayOffset: item.dayOffset,
      deferredUntil: null,
      note,
      title: descriptor?.title ?? item.slug,
      topicId: item.topicId,
    };
    entries.push(entry);
    rankBySlug.set(item.slug, entry);
  });

  for (const post of deferred) {
    const until = deferredUntilDate(post);
    const entry = {
      slug: post.slug,
      rank: null,
      status: "deferred",
      legacyDraft: isLegacyDraftPost(post.slug, post),
      dayOffset: null,
      deferredUntil: until,
      note: until ? `publishAfter ${until} 이후 발행` : "발행 보류",
      title: post.title ?? post.slug,
      topicId: postTopic(post).id,
    };
    entries.push(entry);
    rankBySlug.set(post.slug, entry);
  }

  return {
    todayKst,
    roadmapPhase,
    dailyCap,
    publishedToday,
    legacyToday,
    newToday,
    newQuotaLeft,
    legacyQuotaLeft,
    legacyRemaining,
    legacyInQueue,
    entries,
    rankBySlug,
  };
}
