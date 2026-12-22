import "server-only";

import {
  coverApisReady,
  enrichPostsWithCover,
  refreshPostCover,
  removePostCover,
  uploadPostCover,
} from "@/lib/cover-admin";
import {
  commitPostChanges,
  deletePostOnGithub,
  fetchGaSummary,
  fetchGithubMainSha,
  readGithubFile,
  tryReadGithubJson,
  writeGithubFile,
} from "@/lib/admin-services";
import {
  assertGithubAdminConfigured,
  deletePostLocally,
  draftPostLocally,
  isServerlessRuntime,
  listPostsForAdminLive,
  publishPostLocally,
  readPostFile,
  slugExists,
  slugExistsAsync,
  usesRemotePostStore,
  writePostFile,
  type AdminPostRow,
} from "@/lib/posts-admin";
import fs from "fs";
import path from "path";
import {
  previewPublishSchedule,
  resolveDailyCap,
  TARGET_DRAFT_COUNT,
} from "@/lib/publish-schedule";
import {
  isAdminPublishBlocked,
  isAutomationBufferDraft,
  sortAdminPostRows,
} from "@/lib/admin-only-posts";
import {
  filterHealthIssuesForAdmin,
  filterManualReviewQueue,
  isManualReviewNoiseIssue,
  shouldHideReplenishBanner,
} from "@/lib/admin-alert-filter";
import matter from "gray-matter";
import { markdownBodyToHtml } from "@/lib/markdown-to-html";
import { notifySelahimAipickSync } from "@/lib/selahim-sync";
import { buildPublishedFrontmatter } from "../scripts/lib/publish-frontmatter.mjs";

export type AdminPublishQueueItem = {
  slug: string;
  rank: number | null;
  status: "next" | "queued" | "deferred";
  legacyDraft: boolean;
  dayOffset: number | null;
  deferredUntil: string | null;
  note: string;
  title?: string;
  topicId?: string;
};

export type AdminLatestPublished = {
  slug: string;
  title: string;
  publishedAt: string;
  publishedAtKst: string;
};

export type AutomationStatus = {
  mode: "publish-only";
  schedulerPaused: boolean;
  schedulerPausedReason: string | null;
  draftCount: number;
  targetDraftCount: number;
  cursorDraftNeeded: number;
  draftLabel: string;
  needsReplenish: boolean;
  replenishNote: string;
  cursorDraftPending: boolean;
  cursorDraftTopic: string | null;
  cursorDraftPendingSince: string | null;
  cursorDraftLastError: string | null;
  nextPublishAt: string | null;
  nextPublishAtKst: string | null;
  scheduledGapHours: number | null;
  gapLabel: string;
  slotOverdue: boolean;
  publishCountToday: number;
  maxPublishPerDay: number;
  lastPublishAt: string | null;
  lastPublishAtKst: string | null;
  latestPublished: AdminLatestPublished | null;
  publishQueue: AdminPublishQueueItem[];
  queueQuota: {
    todayKst: string;
    dailyCap: number;
    publishedToday: number;
    legacyToday: number;
    newQuotaLeft: number;
    legacyQuotaLeft: number;
    legacyRemaining: boolean;
  } | null;
  stateSource: "github" | "bundle";
  healthIssues: Array<{ code: string; message: string; severity: string }>;
  manualReviewQueue: Array<{
    order: number;
    slug: string;
    issues: string[];
    urls: { en: string; ko: string; admin: string };
  }>;
  lastDailyContentAuditKst: string | null;
  operationsBrief: {
    reportSlug: string;
    reportUpdatedAt: string | null;
    publishedPostCount: number;
    formatMix: Array<{ profile: string; count: number; ratio: number }>;
    formatRotationTarget: Array<{ profile: string; targetRatio: number }>;
    formatDeckRemaining: string[];
    uniqueTopicCount: number;
    scheduler: {
      maxPublishPerDay: number;
      targetDraftCount: number;
      nextPublishAtKst: string | null;
      scheduledGapHours: number | null;
      paused: boolean;
    };
    exposureChannels: string[];
    topicSelectionMethod: string[];
    keywordMethod: string[];
  };
};

async function readEnFrontmatter(
  slug: string,
): Promise<Record<string, unknown> | null> {
  const relativePath = `content/posts/${slug}/en.md`;
  try {
    if (usesRemotePostStore() && process.env.GITHUB_TOKEN?.trim()) {
      const { content } = await readGithubFile(relativePath);
      const matter = await import("gray-matter");
      return matter.default(content).data as Record<string, unknown>;
    }
    const filePath = path.join(process.cwd(), relativePath);
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, "utf8");
    const matter = await import("gray-matter");
    return matter.default(raw).data as Record<string, unknown>;
  } catch {
    return null;
  }
}

async function buildOperationsBrief(
  posts: AdminPostRow[],
  schedule: ReturnType<typeof previewPublishSchedule>,
  state: Record<string, unknown>,
  schedulerPaused: boolean,
) {
  const published = posts.filter(
    (post) => !post.draft && !isAdminPublishBlocked(post.slug),
  );

  const formatCounts = new Map<string, number>();
  for (const post of published) {
    const data = await readEnFrontmatter(post.slug);
    const profile =
      typeof data?.contentProfile === "string" ? data.contentProfile : "unknown";
    formatCounts.set(profile, (formatCounts.get(profile) ?? 0) + 1);
  }

  const total = published.length || 1;
  const formatMix = [...formatCounts.entries()]
    .map(([profile, count]) => ({
      profile,
      count,
      ratio: Math.round((count / total) * 100),
    }))
    .sort((a, b) => b.count - a.count);

  const uniqueTopicCount = new Set(
    (Array.isArray(state.usedTopicIds) ? state.usedTopicIds : []).filter(
      (v): v is string => typeof v === "string",
    ),
  ).size;

  const reportUpdatedAt = posts.find(
    (p) => p.slug === "aipick-seo-precision-report",
  )?.updatedAt;

  const { CONTENT_PROFILES } = await import(
    "../scripts/lib/content-profiles.mjs"
  );
  const targetRatio = Math.round(100 / CONTENT_PROFILES.length);
  const formatRotationTarget = CONTENT_PROFILES.map((profile: string) => ({
    profile,
    targetRatio,
  }));
  const formatDeckRemaining = Array.isArray(state.formatDeck)
    ? (state.formatDeck as unknown[]).filter(
        (p): p is string => typeof p === "string",
      )
    : [];

  return {
    reportSlug: "aipick-seo-precision-report",
    reportUpdatedAt: reportUpdatedAt ?? null,
    publishedPostCount: published.length,
    formatMix,
    formatRotationTarget,
    formatDeckRemaining,
    uniqueTopicCount,
    scheduler: {
      maxPublishPerDay: resolveDailyCap(state),
      targetDraftCount: TARGET_DRAFT_COUNT,
      nextPublishAtKst: schedulerPaused
        ? "중단됨"
        : schedule.nextPublishAtKst,
      scheduledGapHours: schedulerPaused ? null : schedule.scheduledGapHours,
      paused: schedulerPaused,
    },
    exposureChannels: [
      "Google Indexing API (EN/KO URL_UPDATED)",
      "IndexNow: global + Naver + Bing",
      "Sitemap/RSS warm fetch after publish",
      "GHA on-push index submission (admin publish 포함)",
    ],
    topicSelectionMethod: [
      "roadmap phase 기반 우선순위 (tier1 → tier2 → format rotation)",
      "동일 topic/category/cluster 3연속 방지",
      "taxonomy group spread로 미커버 제품군 우선",
    ],
    keywordMethod: [
      "contentProfile 템플릿 기반 섹션/의도 정합성",
      "SERP 구조 점수 + Guardian 무결성 게이트",
      "과도한 키워드 반복보다 문제 해결형 문맥 우선",
    ],
  };
}

function readLocalJson(filePath: string): Record<string, unknown> | null {
  if (!fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8")) as Record<
      string,
      unknown
    >;
  } catch {
    return null;
  }
}

async function loadAutomationState(): Promise<{
  state: Record<string, unknown>;
  source: "github" | "bundle";
}> {
  const localPath = path.join(process.cwd(), "data", "automation", "state.json");

  if (usesRemotePostStore()) {
    const remote = await tryReadGithubJson("data/automation/state.json");
    if (remote) {
      return { state: remote, source: "github" };
    }
  }

  return {
    state: readLocalJson(localPath) ?? {},
    source: "bundle",
  };
}

async function loadCursorDraftRequest(): Promise<Record<string, unknown> | null> {
  const localPath = path.join(
    process.cwd(),
    "data",
    "automation",
    "cursor-draft-request.json",
  );

  if (usesRemotePostStore()) {
    const remote = await tryReadGithubJson(
      "data/automation/cursor-draft-request.json",
    );
    if (remote) return remote;
  }

  return readLocalJson(localPath);
}

function countAutomationDrafts(posts: AdminPostRow[]): number {
  return posts.filter((post) => isAutomationBufferDraft(post)).length;
}

async function loadDailyContentAudit(): Promise<Record<string, unknown> | null> {
  const localPath = path.join(
    process.cwd(),
    "data",
    "automation",
    "daily-content-audit.json",
  );

  if (usesRemotePostStore()) {
    const remote = await tryReadGithubJson(
      "data/automation/daily-content-audit.json",
    );
    if (remote) return remote;
  }

  return readLocalJson(localPath);
}

type ManualReviewItem = {
  order: number;
  slug: string;
  issues: string[];
  urls: { en: string; ko: string; admin: string };
};

/** Re-check queued slugs with current integrity gate — stale audit JSON must not mislead admin. */
async function revalidateManualReviewQueue(
  items: ManualReviewItem[],
  posts: AdminPostRow[],
): Promise<ManualReviewItem[]> {
  if (items.length === 0) return [];

  const { integrityIssuesFlat, runPublishIntegrityGate } = await import(
    "../scripts/lib/publish-integrity.mjs"
  );
  const draftBySlug = new Map(posts.map((post) => [post.slug, post.draft]));
  const kept: ManualReviewItem[] = [];

  for (const item of items) {
    const draft = draftBySlug.get(item.slug) === true;
    if (!draft) continue;
    const phase = "draft";
    try {
      const result = runPublishIntegrityGate(process.cwd(), item.slug, {
        phase,
        applyRepair: false,
      });
      if (result.ok || result.exempt || result.neverPublish) continue;

      const issues = integrityIssuesFlat(result).filter(
        (issue: string) => !isManualReviewNoiseIssue(issue),
      );
      if (issues.length === 0) continue;

      kept.push({ ...item, issues });
    } catch {
      /* drop unreadable slugs */
    }
  }

  return kept.map((item, index) => ({ ...item, order: index + 1 }));
}

function isSchedulerPausedFromState(state: Record<string, unknown>): boolean {
  if (process.env.AIPICK_SCHEDULER_PAUSED === "true") return true;
  return state.schedulerPaused === true;
}

type PreloadedAdminContext = {
  posts?: AdminPostRow[];
  state?: Record<string, unknown>;
  stateSource?: "github" | "bundle";
};

function kstDateTimeString(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat("ko-KR", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(date);
}

/** Predict the exact order publish-draft.mjs will pick pending drafts. */
export async function computeAdminPublishQueue(
  posts: AdminPostRow[],
  state: Record<string, unknown>,
): Promise<{
  entries: AdminPublishQueueItem[];
  todayKst: string;
  dailyCap: number;
  publishedToday: number;
  legacyToday: number;
  newToday: number;
  newQuotaLeft: number;
  legacyQuotaLeft: number;
  legacyRemaining: boolean;
}> {
  const mod = await import("../scripts/lib/publish-queue.mjs");
  const descriptors = posts.map((post) => ({
    slug: post.slug,
    draft: post.draft,
    title: post.titleEn,
    titleKo: post.titleKo,
    tags: post.tags ?? [],
    topicId: post.topicId ?? null,
    topicCluster: post.topicCluster ?? null,
    contentAngle: post.contentAngle ?? null,
    category: post.category ?? null,
    contentProfile: post.contentProfile ?? null,
    automationBuffer: post.automationBuffer,
    manualOrigin: post.manualOrigin,
    legacyDraft: post.legacyDraft,
    publishAfter: post.publishAfter ?? null,
    scheduledPublishDate: post.scheduledPublishDate ?? null,
    createSortKey: post.queueCreatedAt,
    hasEn: post.hasEn,
    hasKo: post.hasKo,
    publishedAt: post.publishedAt ?? null,
    date: post.date,
  }));
  return mod.computePublishQueue(descriptors, state ?? {}) as unknown as {
    entries: AdminPublishQueueItem[];
    todayKst: string;
    dailyCap: number;
    publishedToday: number;
    legacyToday: number;
    newToday: number;
    newQuotaLeft: number;
    legacyQuotaLeft: number;
    legacyRemaining: boolean;
  };
}

function applyAdminPublishQueue(
  posts: AdminPostRow[],
  queue: { entries: AdminPublishQueueItem[] },
): AdminPostRow[] {
  const bySlug = new Map(queue.entries.map((entry) => [entry.slug, entry]));
  const withQueue = posts.map((post) => {
    const entry = bySlug.get(post.slug);
    if (!entry) return post;
    return {
      ...post,
      publishQueueRank: entry.rank ?? undefined,
      publishQueueStatus: entry.status,
      publishQueueNote: entry.note,
      deferredUntil: entry.deferredUntil ?? undefined,
    };
  });
  return sortAdminPostRows(withQueue);
}

export type AdminPerformanceView = {
  generatedAt?: string | null;
  generatedAtKst?: string | null;
  source?: string;
  connected?: boolean;
  error?: string | null;
  liveError?: string | null;
  affiliateEventError?: string | null;
  propertyIdMasked?: string | null;
  dateRanges?: { week: string; month: string };
  totals?: {
    views7d: number;
    views28d: number;
    activeUsers7d: number;
    sessions7d: number;
    affiliateClicks7d: number;
    affiliateClicks28d: number;
  };
  localeSplit?: { enViews7d: number; koViews7d: number };
  posts?: Record<
    string,
    {
      slug: string;
      views7d: number;
      views28d: number;
      viewsEn7d?: number;
      viewsKo7d?: number;
      activeUsers7d?: number;
      sessions7d?: number;
      affiliateClicks7d?: number;
      affiliateClicks28d?: number;
    }
  >;
  topPosts?: Array<{
    slug: string;
    title: string;
    titleKo?: string;
    topicId?: string;
    views7d: number;
    views28d: number;
    activeUsers7d?: number;
    affiliateClicks7d?: number;
    affiliateClicks28d?: number;
    ageDays?: number | null;
  }>;
  lowPosts?: Array<{
    slug: string;
    title: string;
    titleKo?: string;
    topicId?: string;
    views7d: number;
    views28d: number;
    ageDays?: number | null;
    zeroViews28d?: boolean;
  }>;
  topicPerformance?: Array<{
    topicId: string;
    posts: number;
    views7d: number;
    views28d: number;
    avgViews7d?: number;
    avgViews28d: number;
    affiliateClicks28d?: number;
  }>;
  feedback?: {
    hasTraffic?: boolean;
    text?: string;
    topTopics?: Array<{ topicId: string; posts: number; avgViews28d: number; views28d: number }>;
    lowTopics?: Array<{ topicId: string; posts: number }>;
    highViewsNoClicks?: string[];
    clickLeaders?: string[];
    bestLocale?: string | null;
  } | null;
};

async function fetchGaPostMetricsSafe(): Promise<Record<string, unknown>> {
  try {
    const mod = await import("../scripts/lib/ga-post-metrics.mjs");
    return (await mod.fetchGaPostMetrics()) as Record<string, unknown>;
  } catch (error) {
    return {
      connected: false,
      error: error instanceof Error ? error.message : String(error),
      pages7d: [],
      pages28d: [],
      affiliate7d: [],
      affiliate28d: [],
    };
  }
}

async function loadStoredPerformanceSnapshot(): Promise<AdminPerformanceView | null> {
  let raw: Record<string, unknown> | null = null;
  if (usesRemotePostStore()) {
    raw = await tryReadGithubJson("data/automation/post-performance.json");
  }
  if (!raw) {
    raw = readLocalJson(
      path.join(process.cwd(), "data", "automation", "post-performance.json"),
    );
  }
  return raw ? (raw as unknown as AdminPerformanceView) : null;
}

async function buildAdminPerformanceView(
  posts: AdminPostRow[],
  liveGa: Record<string, unknown>,
): Promise<AdminPerformanceView> {
  const { buildPostPerformanceSnapshot } = await import(
    "../scripts/lib/post-performance.mjs"
  );
  if (liveGa?.connected) {
    const descriptors = posts.map((post) => ({
      slug: post.slug,
      title: post.titleEn,
      titleKo: post.titleKo,
      draft: post.draft,
      publishedAt: post.publishedAt ?? null,
      date: post.date ?? null,
      topicId: post.topicId ?? null,
      topicCluster: post.topicCluster ?? null,
      contentAngle: post.contentAngle ?? null,
      category: post.category ?? null,
      contentProfile: post.contentProfile ?? null,
      tags: post.tags ?? [],
      manualOrigin: post.manualOrigin,
      legacyDraft: post.legacyDraft,
    }));
    return buildPostPerformanceSnapshot({
      ga: liveGa as never,
      posts: descriptors,
      source: "ga4-live",
    }) as unknown as AdminPerformanceView;
  }

  const stored = await loadStoredPerformanceSnapshot();
  if (stored) {
    return {
      ...stored,
      source: stored.source === "ga4-live" ? "stored-snapshot" : stored.source,
      liveError: (liveGa?.error as string | undefined) ?? null,
    };
  }

  return {
    generatedAt: null,
    generatedAtKst: null,
    source: "unavailable",
    connected: false,
    error: (liveGa?.error as string | undefined) ?? "GA4 not configured",
    liveError: (liveGa?.error as string | undefined) ?? null,
    propertyIdMasked: null,
    dateRanges: { week: "7daysAgo ~ today", month: "28daysAgo ~ today" },
    totals: {
      views7d: 0,
      views28d: 0,
      activeUsers7d: 0,
      sessions7d: 0,
      affiliateClicks7d: 0,
      affiliateClicks28d: 0,
    },
    localeSplit: { enViews7d: 0, koViews7d: 0 },
    posts: {},
    topPosts: [],
    lowPosts: [],
    topicPerformance: [],
    feedback: null,
  };
}

function attachPostPerformance(
  posts: AdminPostRow[],
  performance: AdminPerformanceView,
): AdminPostRow[] {
  const metrics = performance.posts ?? {};
  return posts.map((post) => {
    const m = metrics[post.slug];
    if (!m) return post;
    return {
      ...post,
      views7d: m.views7d ?? 0,
      views28d: m.views28d ?? 0,
      affiliateClicks7d: m.affiliateClicks7d ?? 0,
      affiliateClicks28d: m.affiliateClicks28d ?? 0,
    };
  });
}

export async function getAutomationStatus(
  preloaded?: PreloadedAdminContext,
): Promise<AutomationStatus> {
  const loadedState = preloaded?.state
    ? { state: preloaded.state, source: preloaded.stateSource ?? "bundle" }
    : await loadAutomationState();
  const state = loadedState.state;
  const stateSource = loadedState.source;
  const schedulerPaused = isSchedulerPausedFromState(state);
  const schedule = previewPublishSchedule(state);

  const posts = preloaded?.posts ?? (await listPostsForAdminLive());
  const draftCount = countAutomationDrafts(posts);

  const queue = await computeAdminPublishQueue(posts, state);

  const latestPublishedRow = [...posts]
    .filter((post) => !post.draft && !isAdminPublishBlocked(post.slug))
    .sort((a, b) => {
      const ta = new Date(a.publishedAt ?? a.date ?? 0).getTime();
      const tb = new Date(b.publishedAt ?? b.date ?? 0).getTime();
      return (Number.isNaN(tb) ? 0 : tb) - (Number.isNaN(ta) ? 0 : ta);
    })[0];
  const latestPublished: AdminLatestPublished | null = latestPublishedRow
    ? {
        slug: latestPublishedRow.slug,
        title: latestPublishedRow.titleKo || latestPublishedRow.titleEn || latestPublishedRow.slug,
        publishedAt: latestPublishedRow.publishedAt ?? latestPublishedRow.date ?? "",
        publishedAtKst: kstDateTimeString(latestPublishedRow.publishedAt ?? latestPublishedRow.date) ?? "",
      }
    : null;
  const lastPublishAt =
    typeof state.lastPublishAt === "string" ? state.lastPublishAt : null;

  const request = await loadCursorDraftRequest();
  const cursorDraftPending =
    !schedulerPaused && request?.status === "pending";
  const cursorDraftTopic =
    typeof (request?.topic as { id?: string } | undefined)?.id === "string"
      ? (request?.topic as { id: string }).id
      : null;
  const cursorDraftNeeded =
    cursorDraftPending && typeof request?.needed === "number"
      ? request.needed
      : 0;
  const cursorDraftPendingSince =
    cursorDraftPending && typeof request?.requestedAt === "string"
      ? request.requestedAt
      : null;
  const cursorDraftLastError =
    cursorDraftPending && typeof request?.lastError === "string"
      ? request.lastError
      : null;

  const cursorDraftPendingSinceMs =
    cursorDraftPendingSince != null
      ? Date.now() - new Date(cursorDraftPendingSince).getTime()
      : null;
  const cursorDraftPendingMinutes =
    cursorDraftPendingSinceMs != null
      ? Math.floor(cursorDraftPendingSinceMs / 60_000)
      : null;

  const draftLabel = schedulerPaused
    ? `${draftCount} / ${TARGET_DRAFT_COUNT} · 스케줄러 중단`
    : cursorDraftPending && cursorDraftNeeded > 0
      ? cursorDraftLastError
        ? `${draftCount} / ${TARGET_DRAFT_COUNT} (+${cursorDraftNeeded} 보충 재시도 중)`
        : cursorDraftPendingMinutes != null && cursorDraftPendingMinutes >= 20
          ? `${draftCount} / ${TARGET_DRAFT_COUNT} (+${cursorDraftNeeded} 보충 대기 ${cursorDraftPendingMinutes}분)`
          : `${draftCount} / ${TARGET_DRAFT_COUNT} (+${cursorDraftNeeded} 작성 중)`
      : `${draftCount} / ${TARGET_DRAFT_COUNT}`;

  const replenishNote = schedulerPaused
    ? "발행·임시글 자동화가 중단되었습니다. Selahim MONITOR에서 스케줄러 실행 시 workflow_dispatch로만 동작합니다."
    : cursorDraftPending
    ? cursorDraftLastError
      ? `Cursor API 보충이 실패해 GitHub Actions가 5분마다 재시도 중입니다${cursorDraftTopic ? ` (주제: ${cursorDraftTopic})` : ""}. OpenAI 키는 필요 없습니다 — 아래 실패 메시지를 확인하세요.`
      : cursorDraftPendingMinutes != null && cursorDraftPendingMinutes >= 20
        ? `임시글 보충 요청이 ${cursorDraftPendingMinutes}분째 대기 중입니다${cursorDraftTopic ? ` (주제: ${cursorDraftTopic})` : ""}. DeepSeek/Cursor API 한도·GHA 스케줄 지연일 수 있습니다.`
        : `GitHub Actions가 DeepSeek/Cursor로 임시글 보충 중${cursorDraftTopic ? ` (주제: ${cursorDraftTopic})` : ""}. 보통 5–20분 (한도에 따라 더 걸릴 수 있음).`
    : draftCount < TARGET_DRAFT_COUNT
      ? "임시글 1건 부족. publish-slot(약 5분마다)에서 작성 요청이 자동 등록됩니다."
      : "임시글 보관함 버퍼 충분. 발행·보충 모두 GitHub Actions에서 PC 없이 실행됩니다.";

  const lastHealthCheck = state.lastHealthCheck as
    | {
        issues?: Array<{ code: string; message: string; severity?: string }>;
      }
    | undefined;
  const healthIssues = filterHealthIssuesForAdmin(
    (lastHealthCheck?.issues ?? [])
      .filter(
        (issue) => issue.severity === "error" || issue.severity === "warning",
      )
      .map((issue) => ({
        code: issue.code,
        message: issue.message,
        severity: issue.severity ?? "info",
      })),
  );

  const dailyAudit = await loadDailyContentAudit();
  const manualReviewRaw = dailyAudit?.manualReview;
  const manualReviewQueue = await revalidateManualReviewQueue(
    filterManualReviewQueue(
      Array.isArray(manualReviewRaw)
        ? (manualReviewRaw as Array<{
            order?: number;
            slug: string;
            issues?: string[];
            urls?: { en?: string; ko?: string; admin?: string };
          }>).map((item, index) => ({
            order: item.order ?? index + 1,
            slug: item.slug,
            issues: Array.isArray(item.issues) ? item.issues : [],
            urls: {
              en: item.urls?.en ?? "",
              ko: item.urls?.ko ?? "",
              admin: item.urls?.admin ?? "https://www.aipick.shop/admin",
            },
          }))
        : [],
    ),
    posts,
  );

  const lastDailyContentAuditKst =
    typeof state.lastDailyContentAuditKst === "string"
      ? state.lastDailyContentAuditKst
      : typeof dailyAudit?.dateKst === "string"
        ? dailyAudit.dateKst
        : null;
  const operationsBrief = await buildOperationsBrief(
    posts,
    schedule,
    state,
    schedulerPaused,
  );

  const schedulerPausedReason =
    schedulerPaused && typeof state.schedulerPausedReason === "string"
      ? state.schedulerPausedReason
      : schedulerPaused
        ? "Scheduler paused"
        : null;

  return {
    mode: "publish-only",
    schedulerPaused,
    schedulerPausedReason,
    draftCount,
    targetDraftCount: TARGET_DRAFT_COUNT,
    cursorDraftNeeded: schedulerPaused ? 0 : cursorDraftNeeded,
    draftLabel,
    needsReplenish:
      !schedulerPaused &&
      (draftCount < TARGET_DRAFT_COUNT || cursorDraftPending) &&
      !shouldHideReplenishBanner(request),
    replenishNote,
    cursorDraftPending,
    cursorDraftTopic: schedulerPaused ? null : cursorDraftTopic,
    cursorDraftPendingSince: schedulerPaused ? null : cursorDraftPendingSince,
    cursorDraftLastError: schedulerPaused ? null : cursorDraftLastError,
    nextPublishAt: schedulerPaused ? null : schedule.nextPublishAt,
    nextPublishAtKst: schedulerPaused
      ? "중단됨 (Selahim dispatch only)"
      : schedule.nextPublishAtKst,
    scheduledGapHours: schedulerPaused ? null : schedule.scheduledGapHours,
    gapLabel: schedulerPaused ? "—" : schedule.gapLabel,
    slotOverdue: schedulerPaused ? false : schedule.slotOverdue,
    publishCountToday: schedule.publishCountToday,
    maxPublishPerDay: schedule.dailyCap,
    lastPublishAt,
    lastPublishAtKst: kstDateTimeString(lastPublishAt),
    latestPublished,
    publishQueue: queue.entries,
    queueQuota: {
      todayKst: queue.todayKst,
      dailyCap: queue.dailyCap,
      publishedToday: queue.publishedToday,
      legacyToday: queue.legacyToday,
      newQuotaLeft: queue.newQuotaLeft,
      legacyQuotaLeft: queue.legacyQuotaLeft,
      legacyRemaining: queue.legacyRemaining,
    },
    stateSource,
    healthIssues,
    manualReviewQueue,
    lastDailyContentAuditKst,
    operationsBrief,
  };
}

function kstDateString(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

export async function getAdminPosts() {
  const posts = await listPostsForAdminLive();
  const { state } = await loadAutomationState();
  const queue = await computeAdminPublishQueue(posts, state);
  const queued = applyAdminPublishQueue(posts, queue);
  return enrichPostsWithCover(queued);
}

export async function getAdminAnalytics() {
  return fetchGaSummary();
}

export function getAdminAutomationStatus() {
  return getAutomationStatus();
}

function fallbackFingerprint(
  posts: AdminPostRow[],
  automation: AutomationStatus,
): string {
  const head = posts[0]?.slug ?? "";
  return [
    posts.length,
    automation.publishCountToday,
    automation.lastPublishAt ?? "",
    automation.draftCount,
    automation.latestPublished?.slug ?? "",
    head,
  ].join("|");
}

/** Single request payload for /api/admin/posts (no cache, live GitHub + GA4). */
export async function getAdminDashboardData() {
  const [rawPosts, automationState, analytics, liveGa, mainSha] =
    await Promise.all([
      listPostsForAdminLive(),
      loadAutomationState(),
      fetchGaSummary(),
      fetchGaPostMetricsSafe(),
      fetchGithubMainSha(),
    ]);

  const { state, source: stateSource } = automationState;
  const queue = await computeAdminPublishQueue(rawPosts, state);
  const queued = applyAdminPublishQueue(rawPosts, queue);
  const covered = (await enrichPostsWithCover(queued)) as AdminPostRow[];
  const performance = await buildAdminPerformanceView(covered, liveGa);
  const posts = attachPostPerformance(covered, performance);
  const automation = await getAutomationStatus({
    posts,
    state,
    stateSource,
  });
  const fingerprint = mainSha?.sha ?? fallbackFingerprint(posts, automation);

  return {
    posts,
    analytics,
    performance,
    automation,
    coverApisReady: coverApisReady(),
    mutations: {
      mode: (isServerlessRuntime() ? "github" : "local") as "github" | "local",
      githubConfigured: Boolean(process.env.GITHUB_TOKEN?.trim()),
    },
    fingerprint,
    mainSha: mainSha?.sha ?? null,
    mainCommittedAt: mainSha?.committedAt ?? null,
    refreshedAt: new Date().toISOString(),
  };
}

/** Lightweight change probe for admin auto-refresh (1 GitHub API call). */
export async function getAdminProbe() {
  const mainSha = await fetchGithubMainSha();
  return {
    fingerprint: mainSha?.sha ?? null,
    mainSha: mainSha?.sha ?? null,
    committedAt: mainSha?.committedAt ?? null,
    checkedAt: new Date().toISOString(),
  };
}

async function materializePostRootForValidation(slug: string): Promise<string> {
  if (slugExists(slug)) return process.cwd();
  if (!(usesRemotePostStore() && process.env.GITHUB_TOKEN?.trim())) {
    throw new Error(`Post not found: ${slug}`);
  }
  const os = await import("node:os");
  const fs = await import("node:fs");
  const path = await import("node:path");
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "aipick-pub-"));
  const dir = path.join(tmpRoot, "content", "posts", slug);
  fs.mkdirSync(dir, { recursive: true });
  let wrote = false;
  for (const locale of ["en", "ko"] as const) {
    try {
      const { content } = await readGithubFile(
        `content/posts/${slug}/${locale}.md`,
      );
      fs.writeFileSync(path.join(dir, `${locale}.md`), content, "utf8");
      wrote = true;
    } catch {
      /* locale may be missing */
    }
  }
  if (!wrote) throw new Error(`Post not found: ${slug}`);
  return tmpRoot;
}

async function validateForPublish(slug: string): Promise<string[]> {
  const { integrityIssuesFlat, runPublishIntegrityGate } = await import(
    "../scripts/lib/publish-integrity.mjs"
  );
  const root = await materializePostRootForValidation(slug);
  try {
    const { repairRelatedGuidesForPost } = await import(
      "../scripts/lib/related-guides.mjs"
    );
    repairRelatedGuidesForPost(root, slug, { includeDrafts: true });
  } catch {
    /* best-effort */
  }
  const { state } = await loadAutomationState();
  const applyRepair = !usesRemotePostStore();
  const result = runPublishIntegrityGate(root, slug, {
    phase: "publish",
    state,
    applyRepair,
  });
  return integrityIssuesFlat(result);
}

export async function publishPost(slug: string) {
  if (isAdminPublishBlocked(slug)) {
    throw new Error(
      `${slug}는 어드민/내부 전용 글입니다. 발행할 수 없습니다. Preview로만 확인하세요.`,
    );
  }

  if (!(await slugExistsAsync(slug))) {
    throw new Error(`Post not found: ${slug}`);
  }

  const { repairModelDeepDiveBody } = await import(
    "../scripts/lib/repair-model-deep-dive-body.mjs"
  );

  const issues = await validateForPublish(slug);
  const repairableOnly =
    issues.length > 0 &&
    issues.every((msg) =>
      /in-body product\/lifestyle image|Who should buy|이런 분께 추천|Who should skip|이런 분은 패스/i.test(
        msg,
      ),
    );
  if (issues.length > 0 && !repairableOnly) {
    throw new Error(issues.join("\n"));
  }

  if (usesRemotePostStore()) {
    assertGithubAdminConfigured();
    const publishDate = kstDateString();
    const updatedAt = new Date().toISOString();
    await commitPostChanges(slug, `admin: publish ${slug}`, (locale, data, content) => {
      const repaired = repairModelDeepDiveBody(data, content, locale);
      const next = buildPublishedFrontmatter(data, locale, {
        publishDate,
        updatedAt,
      }) as Record<string, unknown>;
      return { data: next, content: repaired.body };
    });
    void notifySelahimAipickSync({ slug, refillBuffer: false });
    return { mode: "github" as const };
  }

  for (const locale of ["en", "ko"] as const) {
    try {
      const { data, content } = readPostFile(slug, locale);
      const repaired = repairModelDeepDiveBody(data, content, locale);
      if (repaired.repairs.length > 0) {
        writePostFile(slug, locale, data, repaired.body);
      }
    } catch {
      /* locale file may be missing */
    }
  }
  publishPostLocally(slug);
  void notifySelahimAipickSync({ slug, refillBuffer: false });
  return { mode: "local" as const };
}

export async function draftPost(slug: string) {
  if (!(await slugExistsAsync(slug))) {
    throw new Error(`Post not found: ${slug}`);
  }

  if (usesRemotePostStore()) {
    assertGithubAdminConfigured();
    const updatedAt = new Date().toISOString();
    await commitPostChanges(slug, `admin: draft ${slug}`, (_locale, data, content) => ({
      data: {
        ...data,
        draft: true,
        updatedAt,
        createdAt: data.createdAt ?? updatedAt,
      },
      content,
    }));
    void notifySelahimAipickSync({ slug, refillBuffer: false });
    return { mode: "github" as const };
  }

  draftPostLocally(slug);
  void notifySelahimAipickSync({ slug, refillBuffer: false });
  return { mode: "local" as const };
}

export async function deletePost(slug: string) {
  if (usesRemotePostStore()) {
    assertGithubAdminConfigured();
    await deletePostOnGithub(slug);
    void notifySelahimAipickSync({ slug, refillBuffer: false });
    return { mode: "github" as const };
  }

  if (!slugExists(slug)) {
    throw new Error(`Post not found: ${slug}`);
  }

  deletePostLocally(slug);
  void notifySelahimAipickSync({ slug, refillBuffer: false });
  return { mode: "local" as const };
}

export function getPostPreview(slug: string, locale: "en" | "ko") {
  return readPostFile(slug, locale);
}

/** Raw markdown file (frontmatter + body) for admin clipboard / HTML edit. */
export async function getPostCopyMarkdown(
  slug: string,
  locale: "en" | "ko",
): Promise<string> {
  const relativePath = `content/posts/${slug}/${locale}.md`;

  if (usesRemotePostStore() && process.env.GITHUB_TOKEN?.trim()) {
    try {
      const { content } = await readGithubFile(relativePath);
      return content;
    } catch {
      const fallbackLocale = locale === "ko" ? "en" : "ko";
      const fallbackPath = `content/posts/${slug}/${fallbackLocale}.md`;
      const { content } = await readGithubFile(fallbackPath);
      return content;
    }
  }

  const filePath = path.join(process.cwd(), relativePath);
  if (fs.existsSync(filePath)) {
    return fs.readFileSync(filePath, "utf8");
  }

  const fallbackLocale = locale === "ko" ? "en" : "ko";
  const fallbackPath = path.join(
    process.cwd(),
    "content",
    "posts",
    slug,
    `${fallbackLocale}.md`,
  );
  if (!fs.existsSync(fallbackPath)) {
    throw new Error(`Locale file not found: ${slug}/${locale}.md`);
  }
  return fs.readFileSync(fallbackPath, "utf8");
}

export type AdminPostContentBundle = {
  slug: string;
  locale: "en" | "ko";
  markdown: string;
  body: string;
  html: string;
  title: string;
};

/** Markdown + rendered HTML for admin edit/copy (all posts). */
export async function getAdminPostContentBundle(
  slug: string,
  locale: "en" | "ko",
): Promise<AdminPostContentBundle> {
  const markdown = await getPostCopyMarkdown(slug, locale);
  const parsed = matter(markdown);
  const body = String(parsed.content ?? "").trim();
  const looksLikeHtml = /^</.test(body);

  return {
    slug,
    locale,
    markdown,
    body,
    html: looksLikeHtml ? body : markdownBodyToHtml(body),
    title: String(parsed.data?.title ?? slug),
  };
}

/**
 * Save post content from admin HTML/Markdown editor.
 * - HTML mode stores the HTML fragment as the markdown body.
 * - Markdown mode accepts full file (with frontmatter) or body-only.
 */
export async function saveAdminPostContent(
  slug: string,
  locale: "en" | "ko",
  payload: { markdown?: string; html?: string; mode?: "markdown" | "html" },
): Promise<{ mode: "local" | "github" }> {
  const relativePath = `content/posts/${slug}/${locale}.md`;
  const existingRaw = await getPostCopyMarkdown(slug, locale);
  const existing = matter(existingRaw);
  const data: Record<string, unknown> = {
    ...existing.data,
    updatedAt: new Date().toISOString(),
  };

  let nextMarkdown: string;
  const mode = payload.mode ?? (payload.markdown != null ? "markdown" : "html");

  if (mode === "markdown") {
    if (typeof payload.markdown !== "string" || !payload.markdown.trim()) {
      throw new Error("markdown is required");
    }
    if (payload.markdown.trimStart().startsWith("---")) {
      const reparsed = matter(payload.markdown);
      nextMarkdown = matter.stringify(reparsed.content, {
        ...reparsed.data,
        updatedAt: data.updatedAt,
      });
    } else {
      nextMarkdown = matter.stringify(payload.markdown.trim(), data);
    }
  } else {
    if (typeof payload.html !== "string" || !payload.html.trim()) {
      throw new Error("html is required");
    }
    nextMarkdown = matter.stringify(payload.html.trim(), data);
  }

  if (usesRemotePostStore()) {
    assertGithubAdminConfigured();
    let sha: string | undefined;
    try {
      const existingFile = await readGithubFile(relativePath);
      sha = existingFile.sha;
    } catch {
      sha = undefined;
    }
    const { writeGithubFile } = await import("@/lib/admin-services");
    await writeGithubFile(
      relativePath,
      nextMarkdown,
      `chore(admin): update HTML/content for ${slug}`,
      sha,
    );
    void notifySelahimAipickSync({ slug, refillBuffer: false });
    return { mode: "github" };
  }

  const filePath = path.join(process.cwd(), relativePath);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(
    filePath,
    nextMarkdown.endsWith("\n") ? nextMarkdown : `${nextMarkdown}\n`,
    "utf8",
  );
  void notifySelahimAipickSync({ slug, refillBuffer: false });
  return { mode: "local" };
}

function slugifyManual(input: string): string {
  return input
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
}

/** Admin manual write — excluded from automation buffer / scheduler counts. */
export async function createManualPost(input: {
  slug?: string;
  titleEn: string;
  titleKo?: string;
  bodyEn?: string;
  bodyKo?: string;
}): Promise<{ slug: string; mode: "local" | "github" }> {
  const titleEn = input.titleEn.trim();
  if (!titleEn) throw new Error("titleEn is required");

  const baseSlug = slugifyManual(input.slug?.trim() || titleEn);
  if (!baseSlug) throw new Error("slug is required");

  let slug = baseSlug;
  let n = 2;
  while (slugExists(slug)) {
    slug = `${baseSlug}-${n}`;
    n += 1;
  }

  const now = new Date().toISOString();
  const date = kstDateString();
  const shared = {
    draft: true,
    date,
    createdAt: now,
    updatedAt: now,
    manualOrigin: true,
    automationBuffer: false,
    writingProvider: "manual",
    contentProfile: "editorial",
  };

  const writeLocale = (locale: "en" | "ko", title: string, body: string) => {
    writePostFile(
      slug,
      locale,
      {
        ...shared,
        title,
      },
      body.trim() || `<p>${title}</p>`,
    );
  };

  if (usesRemotePostStore()) {
    assertGithubAdminConfigured();
    for (const locale of ["en", "ko"] as const) {
      const title = locale === "en" ? titleEn : (input.titleKo?.trim() || titleEn);
      const body =
        locale === "en"
          ? (input.bodyEn?.trim() || `<p>${titleEn}</p>`)
          : (input.bodyKo?.trim() || input.bodyEn?.trim() || `<p>${title}</p>`);
      const serialized = matter.stringify(body, { ...shared, title });
      await writeGithubFile(
        `content/posts/${slug}/${locale}.md`,
        serialized,
        `admin: create manual ${slug} (${locale})`,
      );
    }
    void notifySelahimAipickSync({ slug, refillBuffer: false });
    return { slug, mode: "github" };
  }

  writeLocale("en", titleEn, input.bodyEn?.trim() || `<p>${titleEn}</p>`);
  writeLocale(
    "ko",
    input.titleKo?.trim() || titleEn,
    input.bodyKo?.trim() || input.bodyEn?.trim() || `<p>${input.titleKo?.trim() || titleEn}</p>`,
  );
  void notifySelahimAipickSync({ slug, refillBuffer: false });
  return { slug, mode: "local" };
}

export async function uploadCoverImage(
  slug: string,
  file: { buffer: Buffer; mimeType: string; originalName?: string },
) {
  return uploadPostCover(slug, file);
}

export async function refreshCoverImage(slug: string) {
  return refreshPostCover(slug);
}

export async function removeCoverImage(slug: string) {
  return removePostCover(slug);
}

export { coverApisReady };
