"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
} from "react";
import Link from "next/link";
import {
  adminPreviewLocale,
  isAdminPinnedPost,
  isAdminPublishBlocked,
} from "@/lib/admin-only-posts";
import { AdminHtmlEditorModal } from "@/components/admin/admin-html-editor-modal";

type AdminPostRow = {
  slug: string;
  titleEn: string;
  titleKo: string;
  draft: boolean;
  date: string;
  updatedAt?: string;
  publishedAt?: string;
  createdAt?: string;
  hasEn: boolean;
  hasKo: boolean;
  liveData?: boolean;
  automationBuffer?: boolean;
  manualOrigin?: boolean;
  coverImage?: string;
  coverFilename?: string;
  coverImageAlt?: string;
  coverImageAltKo?: string;
  coverPreviewUrl?: string;
  coverStatus: "ok" | "missing" | "flagged" | "no-meta" | "github-only";
  coverFlagReason?: string;
  coverImageProvider?: string;
  coverImageAssetId?: string | number;
  publishQueueRank?: number;
  publishQueueStatus?: "next" | "queued" | "deferred";
  publishQueueNote?: string;
  deferredUntil?: string | null;
  views7d?: number;
  views28d?: number;
  affiliateClicks7d?: number;
  affiliateClicks28d?: number;
};

function adminWrittenDateLabel(post: AdminPostRow): string {
  const raw = post.draft
    ? (post.createdAt ?? post.date)
    : (post.publishedAt ?? post.date);
  if (!raw) return "—";
  return raw.slice(0, 10);
}

function queueDraftList(posts: AdminPostRow[]): AdminPostRow[] {
  return posts
    .filter(
      (post) =>
        typeof post.publishQueueRank === "number" ||
        post.publishQueueStatus === "deferred",
    )
    .sort((a, b) => {
      const ra = a.publishQueueRank ?? Number.MAX_SAFE_INTEGER;
      const rb = b.publishQueueRank ?? Number.MAX_SAFE_INTEGER;
      if (ra !== rb) return ra - rb;
      return a.slug.localeCompare(b.slug);
    });
}

type PostFilter = "all" | "cover-issues";

type GaSummary = {
  activeUsers7d: number;
  sessions7d: number;
  pageViews7d: number;
  activeUsers28d: number;
};

type PostPerformanceView = {
  generatedAt?: string | null;
  generatedAtKst?: string | null;
  source?: string;
  connected?: boolean;
  error?: string | null;
  liveError?: string | null;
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
    bestLocale?: string | null;
    highViewsNoClicks?: string[];
    clickLeaders?: string[];
  } | null;
};

type PublishQueueItem = {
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

type AutomationStatus = {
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
  lastPublishAtKst?: string | null;
  latestPublished?: {
    slug: string;
    title: string;
    publishedAt: string;
    publishedAtKst: string;
  } | null;
  publishQueue?: PublishQueueItem[];
  queueQuota?: {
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

export function AdminDashboard() {
  const [posts, setPosts] = useState<AdminPostRow[]>([]);
  const [analytics, setAnalytics] = useState<GaSummary | null>(null);
  const [performance, setPerformance] = useState<PostPerformanceView | null>(null);
  const [automation, setAutomation] = useState<AutomationStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [lastRefreshedAt, setLastRefreshedAt] = useState<string | null>(null);
  const [refreshBusy, setRefreshBusy] = useState(false);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [mutations, setMutations] = useState<{
    mode: "github" | "local";
    githubConfigured: boolean;
  } | null>(null);
  const [postFilter, setPostFilter] = useState<PostFilter>("all");
  const [coverApisReady, setCoverApisReady] = useState(true);
  const [coverBusy, setCoverBusy] = useState<string | null>(null);
  const [copyDoneSlug, setCopyDoneSlug] = useState<string | null>(null);
  const [copyBusy, setCopyBusy] = useState<string | null>(null);
  const [htmlCopyDoneSlug, setHtmlCopyDoneSlug] = useState<string | null>(null);
  const [htmlCopyBusy, setHtmlCopyBusy] = useState<string | null>(null);
  const [htmlEditor, setHtmlEditor] = useState<{
    slug: string;
    locale: "en" | "ko";
    title: string;
  } | null>(null);
  const [uploadSlug, setUploadSlug] = useState<string | null>(null);
  const [imageVersion, setImageVersion] = useState(0);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const publishTriggerRef = useRef(false);
  const fingerprintRef = useRef<string | null>(null);
  const loadSeqRef = useRef(0);
  const autoRefreshRef = useRef(true);
  const probeCountRef = useRef(0);

  async function maybeTriggerOverduePublish(
    slotOverdue: boolean,
    schedulerPaused: boolean,
  ) {
    if (!slotOverdue || schedulerPaused || publishTriggerRef.current) return;

    const storageKey = "admin-publish-slot-trigger";
    const last = Number(sessionStorage.getItem(storageKey) ?? "0");
    const now = Date.now();
    if (now - last < 10 * 60 * 1000) return;

    publishTriggerRef.current = true;
    try {
      const response = await fetch("/api/admin/trigger-publish-slot", {
        method: "POST",
        credentials: "same-origin",
      });
      if (response.ok) {
        sessionStorage.setItem(storageKey, String(now));
      }
    } catch {
      /* ignore — cron or next admin visit will retry */
    } finally {
      publishTriggerRef.current = false;
    }
  }

  const loadData = useCallback(async (options: { silent?: boolean } = {}) => {
    const silent = options.silent === true;
    const seq = ++loadSeqRef.current;
    if (!silent) setLoading(true);
    setError("");

    let response: Response;
    try {
      response = await fetch("/api/admin/posts", {
        credentials: "same-origin",
        cache: "no-store",
        headers: { "Cache-Control": "no-cache" },
      });
    } catch {
      if (seq === loadSeqRef.current) {
        setError("네트워크 오류로 어드민 데이터를 불러오지 못했습니다.");
        setLoading(false);
      }
      return;
    }
    if (seq !== loadSeqRef.current) return;

    if (!response.ok) {
      let detail = `HTTP ${response.status}`;
      try {
        const body = (await response.json()) as { error?: string };
        if (body.error) detail = body.error;
      } catch {
        /* ignore */
      }
      setError(
        response.status === 401
          ? "세션이 만료되었습니다. /admin/login 에서 다시 로그인하세요."
          : `Failed to load admin data: ${detail}`,
      );
      setLoading(false);
      return;
    }
    const data = (await response.json()) as {
      posts: AdminPostRow[];
      analytics: GaSummary | null;
      performance?: PostPerformanceView | null;
      automation: AutomationStatus;
      coverApisReady?: boolean;
      mutations?: { mode: "github" | "local"; githubConfigured: boolean };
      fingerprint?: string | null;
      refreshedAt?: string;
    };
    if (seq !== loadSeqRef.current) return;
    setPosts(data.posts);
    setAnalytics(data.analytics);
    setPerformance(data.performance ?? null);
    setAutomation(data.automation);
    if (data.fingerprint) fingerprintRef.current = data.fingerprint;
    setLastRefreshedAt(data.refreshedAt ?? new Date().toISOString());
    void maybeTriggerOverduePublish(
      data.automation.slotOverdue,
      data.automation.schedulerPaused,
    );
    setCoverApisReady(data.coverApisReady ?? true);
    setMutations(data.mutations ?? null);
    setLoading(false);
  }, []);

  const checkForUpdates = useCallback(async () => {
    if (document.visibilityState === "hidden") return;
    try {
      const response = await fetch("/api/admin/posts/probe", {
        credentials: "same-origin",
        cache: "no-store",
        headers: { "Cache-Control": "no-cache" },
      });
      if (!response.ok) return;
      const probe = (await response.json()) as {
        fingerprint?: string | null;
      };
      const current = fingerprintRef.current;
      const next = probe.fingerprint ?? null;
      probeCountRef.current += 1;
      if (next && next !== current) {
        await loadData({ silent: true });
      } else if (!next && probeCountRef.current % 4 === 0) {
        // Probe unavailable (no GitHub API) — fall back to a periodic silent reload.
        await loadData({ silent: true });
      }
    } catch {
      /* ignore — next poll retries */
    }
  }, [loadData]);

  useEffect(() => {
    // Initial load on mount — external data fetch, not derived state.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadData();
  }, [loadData]);

  useEffect(() => {
    autoRefreshRef.current = autoRefresh;
  }, [autoRefresh]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      if (autoRefreshRef.current) void checkForUpdates();
    }, 30_000);
    const onFocus = () => {
      if (autoRefreshRef.current) void checkForUpdates();
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible" && autoRefreshRef.current) {
        void checkForUpdates();
      }
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [checkForUpdates]);

  async function copyReportMarkdown(slug: string, locale: "en" | "ko") {
    setCopyBusy(slug);
    setMessage("");
    setError("");

    try {
      const response = await fetch(
        `/api/admin/posts/${slug}/copy?locale=${locale}`,
        { credentials: "same-origin" },
      );
      const data = (await response.json()) as { text?: string; error?: string };

      if (!response.ok || !data.text) {
        setError(data.error ?? "복사에 실패했습니다.");
        return;
      }

      await navigator.clipboard.writeText(data.text);
      setCopyDoneSlug(slug);
      setMessage(`마크다운 전체가 클립보드에 복사되었습니다. (${slug})`);
      window.setTimeout(() => {
        setCopyDoneSlug((current) => (current === slug ? null : current));
      }, 2500);
    } catch {
      setError("클립보드 복사에 실패했습니다. 브라우저 권한을 확인하세요.");
    } finally {
      setCopyBusy(null);
    }
  }

  async function copyReportHtml(slug: string, locale: "en" | "ko") {
    setHtmlCopyBusy(slug);
    setMessage("");
    setError("");

    try {
      const response = await fetch(
        `/api/admin/posts/${slug}/content?locale=${locale}&format=html`,
        { credentials: "same-origin" },
      );
      const data = (await response.json()) as { html?: string; error?: string };

      if (!response.ok || !data.html) {
        setError(data.error ?? "HTML 복사에 실패했습니다.");
        return;
      }

      await navigator.clipboard.writeText(data.html);
      setHtmlCopyDoneSlug(slug);
      setMessage(`HTML 전체가 클립보드에 복사되었습니다. (${slug})`);
      window.setTimeout(() => {
        setHtmlCopyDoneSlug((current) => (current === slug ? null : current));
      }, 2500);
    } catch {
      setError("클립보드 복사에 실패했습니다. 브라우저 권한을 확인하세요.");
    } finally {
      setHtmlCopyBusy(null);
    }
  }

  async function runAction(slug: string, action: "publish" | "draft" | "delete") {
    setMessage("");
    setError("");

    if (action === "delete") {
      const confirmed = window.confirm(`Delete "${slug}" permanently?`);
      if (!confirmed) return;
    }

    const response = await fetch(`/api/admin/posts/${slug}`, {
      method: action === "delete" ? "DELETE" : "PATCH",
      headers:
        action === "delete" ? undefined : { "Content-Type": "application/json" },
      body: action === "delete" ? undefined : JSON.stringify({ action }),
    });

    const data = (await response.json()) as {
      error?: string;
      mode?: "local" | "github";
    };

    if (!response.ok) {
      setError(data.error ?? "Action failed");
      return;
    }

    const deployNote =
      data.mode === "github"
        ? " GitHub commit sent — Vercel redeploy may take 1–2 minutes."
        : "";
    setMessage(
      `${action === "publish" ? "Published" : action === "draft" ? "Moved to draft" : "Deleted"}: ${slug}.${deployNote}`,
    );
    await loadData({ silent: true });
  }

  async function runCoverUpload(slug: string, file: File) {
    setCoverBusy(slug);
    setMessage("");
    setError("");

    const form = new FormData();
    form.append("file", file);

    const response = await fetch(`/api/admin/posts/${slug}/cover`, {
      method: "POST",
      body: form,
    });

    const data = (await response.json()) as {
      error?: string;
      mode?: "local" | "github";
      coverImage?: string;
      coverFilename?: string;
      coverPreviewUrl?: string;
    };

    setCoverBusy(null);

    if (!response.ok) {
      setError(data.error ?? "이미지 업로드 실패");
      return;
    }

    const deployNote =
      data.mode === "github"
        ? " GitHub 저장 완료 — 미리보기는 GitHub 이미지를 표시합니다. 라이브 사이트는 Vercel 재배포 후 반영."
        : "";
    setMessage(
      `커버 업로드: ${slug}${data.coverFilename ? ` (${data.coverFilename})` : ""}.${deployNote}`,
    );
    setImageVersion((v) => v + 1);
    setPosts((prev) =>
      prev.map((p) =>
        p.slug === slug
          ? {
              ...p,
              coverImage: data.coverImage ?? p.coverImage,
              coverFilename: data.coverFilename ?? p.coverFilename,
              coverPreviewUrl: data.coverPreviewUrl ?? p.coverPreviewUrl,
              coverStatus: "github-only",
              coverFlagReason: "방금 업로드 — GitHub 미리보기",
              coverImageProvider: "admin-upload",
            }
          : p,
      ),
    );
    await loadData({ silent: true });
  }

  function openCoverUpload(slug: string) {
    setUploadSlug(slug);
    fileInputRef.current?.click();
  }

  function onCoverFileSelected(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    const slug = uploadSlug;
    event.target.value = "";
    setUploadSlug(null);
    if (!file || !slug) return;
    void runCoverUpload(slug, file);
  }

  async function runCoverAction(slug: string, action: "refresh-cover" | "remove-cover") {
    if (action === "remove-cover") {
      const confirmed = window.confirm(`"${slug}" 커버 이미지를 삭제할까요?`);
      if (!confirmed) return;
    }

    setCoverBusy(slug);
    setMessage("");
    setError("");

    const response = await fetch(`/api/admin/posts/${slug}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action }),
    });

    const data = (await response.json()) as {
      error?: string;
      mode?: "local" | "github";
      coverImage?: string;
    };

    setCoverBusy(null);

    if (!response.ok) {
      setError(data.error ?? "Cover action failed");
      return;
    }

    const deployNote =
      data.mode === "github"
        ? " GitHub commit 완료 — Vercel 재배포 후 1–2분 내 라이브 반영."
        : "";
    setMessage(
      action === "refresh-cover"
        ? `커버 교체: ${slug}${data.coverImage ? ` → ${data.coverImage}` : ""}.${deployNote}`
        : `커버 삭제: ${slug}.${deployNote}`,
    );
    setImageVersion((v) => v + 1);
    await loadData({ silent: true });
  }

  const coverIssueCount = posts.filter((p) => p.coverStatus !== "ok").length;
  const queueDrafts = queueDraftList(posts);
  const pinnedBufferSlugs = queueDrafts.map((post) => post.slug);
  const visiblePosts =
    postFilter === "cover-issues"
      ? posts.filter((p) => p.coverStatus !== "ok")
      : posts;

  async function logout() {
    await fetch("/api/admin/auth", { method: "DELETE" });
    window.location.href = "/";
  }

  if (loading) {
    return <p className="text-sm text-muted-foreground">Loading admin...</p>;
  }

  const lastRefreshedLabel = lastRefreshedAt
    ? new Intl.DateTimeFormat("ko-KR", {
        timeZone: "Asia/Seoul",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hour12: false,
      }).format(new Date(lastRefreshedAt))
    : null;

  async function manualRefresh() {
    setRefreshBusy(true);
    try {
      await loadData({ silent: true });
    } finally {
      setRefreshBusy(false);
    }
  }

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Admin</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Traffic overview and post management for aipick.shop
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs text-muted-foreground">
            {lastRefreshedLabel ? `마지막 갱신 ${lastRefreshedLabel} KST` : ""}
            {autoRefresh ? " · 30초 자동 확인" : " · 자동 확인 꺼짐"}
          </span>
          <button
            type="button"
            onClick={() => setAutoRefresh((v) => !v)}
            className={`rounded-lg border px-3 py-2 text-xs transition hover:bg-muted ${autoRefresh ? "border-emerald-500/50 text-emerald-700 dark:text-emerald-300" : "border-border"}`}
          >
            {autoRefresh ? "자동 갱신 ON" : "자동 갱신 OFF"}
          </button>
          <button
            type="button"
            disabled={refreshBusy}
            onClick={() => void manualRefresh()}
            className="rounded-lg border border-border px-3 py-2 text-xs transition hover:bg-muted disabled:opacity-40"
          >
            {refreshBusy ? "확인 중…" : "지금 새로고침"}
          </button>
          <button
            type="button"
            onClick={() => void logout()}
            className="rounded-lg border border-border px-3 py-2 text-sm transition hover:bg-muted"
          >
            Log out
          </button>
        </div>
      </div>

      {mutations?.mode === "github" && !mutations.githubConfigured ? (
        <p className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm text-amber-100">
          Vercel 배포에서는 글 발행·삭제가 GitHub API로 동작합니다.{" "}
          <strong>GITHUB_TOKEN</strong>을 Vercel 환경변수에 추가한 뒤 재배포하세요.
        </p>
      ) : null}

      <section className="rounded-xl border border-border bg-surface p-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-lg font-semibold">Google Analytics</h2>
          <a
            href="https://analytics.google.com/"
            target="_blank"
            rel="noreferrer"
            className="text-sm text-accent underline-offset-4 hover:underline"
          >
            Open GA4 dashboard
          </a>
        </div>

        {analytics ? (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <MetricCard label="Active users (7d)" value={analytics.activeUsers7d} />
            <MetricCard label="Sessions (7d)" value={analytics.sessions7d} />
            <MetricCard label="Page views (7d)" value={analytics.pageViews7d} />
            <MetricCard label="Active users (28d)" value={analytics.activeUsers28d} />
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">
            Live GA summary needs{" "}
            <code className="rounded bg-muted px-1 py-0.5 text-xs">GA4_PROPERTY_ID</code>{" "}
            and Analytics Data API access for your service account. Tracking tag{" "}
            <code className="rounded bg-muted px-1 py-0.5 text-xs">G-EBRFDG46GW</code>{" "}
            is already installed on the public site.
          </p>
        )}

        <div className="mt-6 border-t border-border pt-4">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-base font-semibold">글별 성과 지표 (GA4 조회수 · 제휴 클릭)</h3>
            <p className="text-xs text-muted-foreground">
              {performance?.connected
                ? `${performance.source === "ga4-live" ? "실시간 GA4" : "저장 스냅샷"}${performance.propertyIdMasked ? ` · property ${performance.propertyIdMasked}` : ""}${performance.generatedAtKst ? ` · 기준 ${performance.generatedAtKst}` : ""}${performance.dateRanges ? ` · ${performance.dateRanges.week} / ${performance.dateRanges.month}` : ""}`
                : "성과 데이터 없음"}
            </p>
          </div>

          {performance?.connected ? (
            <div className="space-y-4">
              <div className="grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
                <MetricCard label="블로그 조회 (7d)" value={performance.totals?.views7d ?? 0} />
                <MetricCard label="블로그 조회 (28d)" value={performance.totals?.views28d ?? 0} />
                <MetricCard label="제휴 클릭 (7d)" value={performance.totals?.affiliateClicks7d ?? 0} />
                <MetricCard label="제휴 클릭 (28d)" value={performance.totals?.affiliateClicks28d ?? 0} />
              </div>

              <div className="grid gap-4 lg:grid-cols-2">
                <div className="rounded-lg border border-border bg-background p-4 text-sm">
                  <p className="font-medium">인기 글 TOP (조회 7일 / 28일)</p>
                  {(performance.topPosts ?? []).filter((p) => p.views7d > 0 || p.views28d > 0).length > 0 ? (
                    <ol className="mt-2 space-y-2">
                      {(performance.topPosts ?? [])
                        .filter((p) => p.views7d > 0 || p.views28d > 0)
                        .map((p, index) => (
                          <li key={p.slug} className="flex flex-wrap items-baseline justify-between gap-2 border-b border-border/40 pb-1 last:border-0">
                            <span className="min-w-0 flex-1 truncate">
                              <span className="mr-1 text-xs text-muted-foreground">{index + 1}.</span>
                              {p.titleKo || p.title || p.slug}
                              <span className="ml-1 font-mono text-[10px] text-muted-foreground">{p.slug}</span>
                            </span>
                            <span className="whitespace-nowrap text-xs tabular-nums">
                              <strong className="text-foreground">{p.views7d}</strong> / {p.views28d}
                              {(p.affiliateClicks28d ?? 0) > 0 ? (
                                <span className="ml-1 text-emerald-600 dark:text-emerald-400">클릭 {p.affiliateClicks28d}</span>
                              ) : null}
                            </span>
                          </li>
                        ))}
                    </ol>
                  ) : (
                    <p className="mt-2 text-xs text-muted-foreground">아직 블로그 조회 데이터가 없습니다.</p>
                  )}
                </div>

                <div className="rounded-lg border border-border bg-background p-4 text-sm">
                  <p className="font-medium">저성과 글 (개선 필요 · 28일 조회 낮은 순)</p>
                  {(performance.lowPosts ?? []).length > 0 ? (
                    <ul className="mt-2 space-y-2">
                      {(performance.lowPosts ?? []).slice(0, 8).map((p) => (
                        <li key={p.slug} className="flex flex-wrap items-baseline justify-between gap-2 border-b border-border/40 pb-1 last:border-0">
                          <span className="min-w-0 flex-1 truncate">
                            {p.titleKo || p.title || p.slug}
                            <span className="ml-1 font-mono text-[10px] text-muted-foreground">{p.slug}</span>
                          </span>
                          <span className="whitespace-nowrap text-xs tabular-nums text-muted-foreground">
                            7d {p.views7d} / 28d <strong className={p.views28d === 0 ? "text-red-600 dark:text-red-400" : "text-foreground"}>{p.views28d}</strong>
                            {typeof p.ageDays === "number" ? <span className="ml-1">({p.ageDays}일)</span> : null}
                          </span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="mt-2 text-xs text-muted-foreground">발행 3일 이상 된 글이 없거나 데이터가 없습니다.</p>
                  )}
                </div>
              </div>

              {(performance.topicPerformance ?? []).length > 0 ? (
                <div className="rounded-lg border border-border bg-background p-4 text-sm">
                  <p className="font-medium">주제별 성과 (평균 28일 조회)</p>
                  <div className="mt-2 flex flex-wrap gap-2 text-xs">
                    {(performance.topicPerformance ?? []).slice(0, 8).map((t) => (
                      <span key={t.topicId} className="rounded-full border border-border px-2 py-1 text-muted-foreground">
                        {t.topicId} · {t.posts}편 · 평균 {t.avgViews28d}
                      </span>
                    ))}
                  </div>
                  <p className="mt-2 text-[11px] text-muted-foreground">
                    이 지표는 글작성 모듈(주제 선정 가중치 · 프롬프트 · CTA 개선)에 자동 피드백됩니다.
                    {performance.feedback?.bestLocale ? ` 우세 언어: ${performance.feedback.bestLocale.toUpperCase()}` : ""}
                  </p>
                </div>
              ) : null}

              {performance.feedback?.text ? (
                <details className="rounded-lg border border-border bg-background p-4 text-xs">
                  <summary className="cursor-pointer font-medium text-foreground">
                    글작성 모듈 피드백 요약 보기
                  </summary>
                  <pre className="mt-2 whitespace-pre-wrap font-sans text-xs text-muted-foreground">
                    {performance.feedback.text}
                  </pre>
                </details>
              ) : null}
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">
              글별 성과 지표를 불러오지 못했습니다.
              {performance?.error ? ` (${performance.error})` : ""} — Vercel 환경변수/Secrets·GitHub Actions Secrets에{" "}
              <code className="rounded bg-muted px-1 py-0.5 text-xs">GA4_PROPERTY_ID</code>와{" "}
              <code className="rounded bg-muted px-1 py-0.5 text-xs">GOOGLE_SERVICE_ACCOUNT_JSON</code>이 필요합니다.
              작업 스케줄러(<code className="rounded bg-muted px-1 py-0.5 text-xs">post-performance-daily.yml</code>)가 매일 스냅샷을 갱신합니다.
            </p>
          )}
        </div>
      </section>

      {automation ? (
        <section className="rounded-xl border border-border bg-surface p-5">
          <h2 className="mb-3 text-lg font-semibold">발행 스케줄 · 임시글 보관함</h2>
          <div className="grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-3">
            <MetricCard
              label="임시글 보관함"
              value={automation.draftLabel}
            />
            <MetricCard
              label="발행 글 수"
              value={automation.operationsBrief.publishedPostCount}
            />
            <MetricCard
              label="오늘 발행"
              value={`${automation.publishCountToday} / ${automation.maxPublishPerDay}`}
            />
            <MetricCard
              label="다음 발행 (KST)"
              value={automation.nextPublishAtKst ?? "미정"}
            />
            <MetricCard label="다음 간격" value={automation.gapLabel} />
            <MetricCard
              label="최근 발행 (KST)"
              value={
                automation.lastPublishAtKst ??
                automation.latestPublished?.publishedAtKst ??
                "—"
              }
            />
          </div>
          {automation.latestPublished ? (
            <p className="mt-3 text-xs text-muted-foreground">
              최근 발행 글:{" "}
              <strong className="text-foreground">
                {automation.latestPublished.title}
              </strong>{" "}
              ({automation.latestPublished.slug}) · {automation.latestPublished.publishedAtKst}
            </p>
          ) : null}
          {automation.queueQuota ? (
            <p className="mt-1 text-xs text-muted-foreground">
              오늘({automation.queueQuota.todayKst}) 발행 {automation.queueQuota.publishedToday}편 / 상한 {automation.queueQuota.dailyCap} · 남은 신규 슬롯 {automation.queueQuota.newQuotaLeft} · legacy 슬롯 {automation.queueQuota.legacyQuotaLeft}{" "}
              (아래 Posts 최상단 순서 = publish-draft.mjs 실제 선택 순서)
            </p>
          ) : null}
          {automation.schedulerPaused ? (
            <p className="mt-3 rounded-lg border border-violet-500/40 bg-violet-500/10 px-4 py-3 text-sm font-medium text-violet-800 dark:text-violet-200">
              스케줄러 중단됨 — 자동 발행·임시글 보충 없음. Selahim MONITOR에서
              스케줄러 실행 시 GitHub workflow_dispatch로만 동작합니다.
              {automation.schedulerPausedReason
                ? ` (${automation.schedulerPausedReason})`
                : null}
            </p>
          ) : automation.slotOverdue ? (
            <p className="mt-3 rounded-lg border border-red-500/40 bg-red-500/10 px-4 py-3 text-sm font-medium text-red-600 dark:text-red-400">
              예정 시각이 지났습니다. Selahim에서 publish-slot을 dispatch하거나
              이 페이지 접속 시 workflow를 한 번 요청합니다 (자동 cron 없음).
            </p>
          ) : null}
          {automation.healthIssues && automation.healthIssues.length > 0 ? (
            <div className="mt-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm">
              <p className="font-medium text-amber-100">자동 점검 알림</p>
              <ul className="mt-2 list-inside list-disc text-foreground">
                {automation.healthIssues.map((issue) => (
                  <li key={issue.code}>{issue.message}</li>
                ))}
              </ul>
            </div>
          ) : null}
          {automation.manualReviewQueue.length > 0 ? (
            <div className="mt-3 rounded-lg border border-red-500/40 bg-red-500/10 px-4 py-3 text-sm">
              <p className="font-medium text-red-600 dark:text-red-400">
                일일 콘텐츠 검열 — 수동 확인 필요 (
                {automation.lastDailyContentAuditKst ?? "—"})
              </p>
              <ol className="mt-3 list-decimal space-y-3 pl-5 text-foreground">
                {automation.manualReviewQueue.map((item) => (
                  <li key={item.slug}>
                    <span className="font-medium">{item.slug}</span>
                    <ul className="mt-1 list-inside list-disc text-xs text-muted-foreground">
                      {item.issues.slice(0, 3).map((issue) => (
                        <li key={issue}>{issue}</li>
                      ))}
                    </ul>
                    <p className="mt-1 text-xs">
                      <a
                        href={item.urls.en}
                        className="text-blue-600 underline dark:text-blue-400"
                        target="_blank"
                        rel="noreferrer"
                      >
                        EN
                      </a>
                      {" · "}
                      <a
                        href={item.urls.ko}
                        className="text-blue-600 underline dark:text-blue-400"
                        target="_blank"
                        rel="noreferrer"
                      >
                        KO
                      </a>
                      {" · "}
                      <a
                        href={item.urls.admin}
                        className="text-blue-600 underline dark:text-blue-400"
                      >
                        Admin
                      </a>
                    </p>
                  </li>
                ))}
              </ol>
            </div>
          ) : null}
          {automation.stateSource === "bundle" && mutations?.mode === "github" ? (
            <p className="mt-3 text-xs text-muted-foreground">
              스케줄 state는 배포 번들 기준입니다. GITHUB_TOKEN 설정 시 GitHub
              최신 state를 우선 표시합니다.
            </p>
          ) : null}
          {automation.needsReplenish ? (
            <p className="mt-4 rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm text-foreground">
              {automation.replenishNote}
              {automation.cursorDraftPendingSince ? (
                <>
                  <br />
                  대기 시작:{" "}
                  {new Intl.DateTimeFormat("ko-KR", {
                    timeZone: "Asia/Seoul",
                    dateStyle: "medium",
                    timeStyle: "short",
                  }).format(new Date(automation.cursorDraftPendingSince))}
                </>
              ) : null}
              {automation.cursorDraftLastError ? (
                <>
                  <br />
                  <span className="text-amber-200">
                    최근 실패: {automation.cursorDraftLastError}
                  </span>
                </>
              ) : null}
              <br />
              {automation.cursorDraftPending
                ? "GitHub Actions가 pending 신청을 재시도합니다 (DeepSeek → Cursor → OpenAI, PC 불필요)."
                : "아직 작성 요청 전이면 다음 publish-slot에서 자동 등록됩니다."}
            </p>
          ) : automation.schedulerPaused ? (
            <p className="mt-4 text-sm text-muted-foreground">
              {automation.replenishNote}
            </p>
          ) : (
            <p className="mt-4 text-sm text-muted-foreground">
              임시글 보관함 버퍼가 충분합니다. Selahim 스케줄러 실행 시
              publish-slot workflow_dispatch로 발행합니다. 아래 Posts에서 Draft
              배지 글을 Preview로 검토한 뒤 발행 여부를 판단하세요.
            </p>
          )}
          {queueDrafts.length > 0 ? (
            <div className="mt-4 rounded-lg border border-border/70 bg-background p-4 text-sm">
              <p className="font-medium">임시글 보관함 · 발행 예정 순서 (publish-draft.mjs 선택 순)</p>
              <p className="mt-1 text-xs text-muted-foreground">
                #1이 다음 발행 후보입니다. 자동 발행 전 Preview로 확인하세요.
                보류(publishAfter) 글은 순번 뒤에 표시됩니다.
              </p>
              <ul className="mt-3 space-y-2">
                {queueDrafts.map((post) => (
                  <li
                    key={post.slug}
                    className="flex flex-wrap items-center justify-between gap-2 border-b border-border/40 pb-2 last:border-0 last:pb-0"
                  >
                    <span className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                          typeof post.publishQueueRank === "number"
                            ? post.publishQueueRank === 1
                              ? "bg-emerald-500/20 text-emerald-700 dark:text-emerald-300"
                              : "bg-sky-500/15 text-sky-700 dark:text-sky-300"
                            : "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                        }`}
                      >
                        {typeof post.publishQueueRank === "number"
                          ? `#${post.publishQueueRank}`
                          : "보류"}
                      </span>
                      <span className="font-medium">
                        {post.titleKo || post.titleEn || post.slug}
                      </span>
                      <span className="font-mono text-[10px] text-muted-foreground">
                        {post.slug}
                      </span>
                      {post.publishQueueNote ? (
                        <span className="text-[11px] text-muted-foreground">
                          · {post.publishQueueNote}
                        </span>
                      ) : null}
                    </span>
                    <a
                      href={`/admin/preview/${post.slug}`}
                      className="text-xs text-blue-600 underline dark:text-blue-400"
                    >
                      Preview
                    </a>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          <div className="mt-4 rounded-lg border border-border/70 bg-background p-4 text-sm">
            <p className="font-medium">운영 핵심 요약 (SEO 정밀 분석 연동)</p>
            <p className="mt-1 text-xs text-muted-foreground">
              대상 리포트: <code>{automation.operationsBrief.reportSlug}</code>
              {automation.operationsBrief.reportUpdatedAt
                ? ` · 갱신 ${new Date(automation.operationsBrief.reportUpdatedAt).toLocaleString("ko-KR", { timeZone: "Asia/Seoul" })}`
                : ""}
            </p>
            <div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
              <MetricCard
                label="발행 글 수"
                value={automation.operationsBrief.publishedPostCount}
              />
              <MetricCard
                label="토픽 커버 수"
                value={automation.operationsBrief.uniqueTopicCount}
              />
              <MetricCard
                label="일 최대 발행"
                value={automation.operationsBrief.scheduler.maxPublishPerDay}
              />
              <MetricCard
                label="버퍼 목표"
                value={automation.operationsBrief.scheduler.targetDraftCount}
              />
            </div>
            <p className="mt-3 text-xs text-muted-foreground">
              스케줄: 다음 발행 {automation.operationsBrief.scheduler.nextPublishAtKst ?? "미정"} / 간격{" "}
              {automation.operationsBrief.scheduler.scheduledGapHours ?? "—"}h
            </p>
            <p className="mt-3 text-xs font-medium">포맷 비율 — 누적 발행 (legacy)</p>
            <ul className="mt-1 list-inside list-disc text-xs text-muted-foreground">
              {automation.operationsBrief.formatMix.map((item) => (
                <li key={item.profile}>
                  {item.profile}: {item.count}건 ({item.ratio}%)
                </li>
              ))}
            </ul>
            <p className="mt-3 text-xs font-medium">
              작성 로테이션 목표 (6포맷 균등 ~
              {automation.operationsBrief.formatRotationTarget[0]?.targetRatio ?? 17}
              % each, model-deep-dive 포함)
            </p>
            <ul className="mt-1 list-inside list-disc text-xs text-muted-foreground">
              {automation.operationsBrief.formatRotationTarget.map((item) => (
                <li key={item.profile}>
                  {item.profile}: 목표 ~{item.targetRatio}%
                </li>
              ))}
            </ul>
            {automation.operationsBrief.formatDeckRemaining.length > 0 ? (
              <p className="mt-2 text-xs text-muted-foreground">
                다음 formatDeck:{" "}
                {automation.operationsBrief.formatDeckRemaining.join(" → ")}
              </p>
            ) : null}
            <p className="mt-3 text-xs font-medium">주제 선정 로직</p>
            <ul className="mt-1 list-inside list-disc text-xs text-muted-foreground">
              {automation.operationsBrief.topicSelectionMethod.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
            <p className="mt-3 text-xs font-medium">키워드/작성 기준</p>
            <ul className="mt-1 list-inside list-disc text-xs text-muted-foreground">
              {automation.operationsBrief.keywordMethod.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
            <p className="mt-3 text-xs font-medium">노출(수집) 로직</p>
            <ul className="mt-1 list-inside list-disc text-xs text-muted-foreground">
              {automation.operationsBrief.exposureChannels.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          </div>
        </section>
      ) : null}

      {message ? (
        <p className="rounded-lg border border-green-500/30 bg-green-500/10 px-4 py-3 text-sm text-green-700 dark:text-green-300">
          {message}
        </p>
      ) : null}
      {error ? (
        <p className="rounded-lg border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-600 dark:text-red-300 whitespace-pre-wrap">
          {error}
        </p>
      ) : null}

      <section className="rounded-xl border border-border bg-surface p-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-lg font-semibold">Posts</h2>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => {
                window.open(
                  "/admin/write",
                  "_blank",
                  "noopener,noreferrer,width=1200,height=900",
                );
              }}
              className="rounded-lg border border-violet-500/50 bg-violet-500/15 px-3 py-1.5 text-xs font-medium text-violet-800 dark:text-violet-200"
            >
              수동 글쓰기
            </button>
            <button
              type="button"
              onClick={() => setPostFilter("all")}
              className={`rounded-lg border px-3 py-1.5 text-xs ${
                postFilter === "all"
                  ? "border-accent bg-accent/10 text-accent"
                  : "border-border hover:bg-muted"
              }`}
            >
              전체 ({posts.length})
            </button>
            <button
              type="button"
              onClick={() => setPostFilter("cover-issues")}
              className={`rounded-lg border px-3 py-1.5 text-xs ${
                postFilter === "cover-issues"
                  ? "border-amber-500 bg-amber-500/15 text-amber-800 dark:text-amber-200"
                  : "border-border hover:bg-muted"
              }`}
            >
              커버 이슈 ({coverIssueCount})
            </button>
          </div>
        </div>

      {mutations?.mode === "github" && !mutations.githubConfigured ? (
        <p className="mb-4 rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm text-amber-100">
          커버 업로드·발행·삭제는 <strong>GITHUB_TOKEN</strong>이 필요합니다. Vercel
          환경변수에 추가 후 재배포하세요.
        </p>
      ) : null}

        <p className="mb-4 text-xs text-muted-foreground">
          <strong>수정 / HTML 전체복사</strong>: 발행·임시글 모두 HTML/Markdown 편집과
          렌더 HTML 복사가 가능합니다. <strong>MD 복사</strong>는 마크다운 원본입니다.{" "}
          <strong>커버 교체</strong>: 파일 선택 창이 열립니다. 기존 파일명이 있으면 같은
          이름으로 덮어씁니다. <strong>자동 검색</strong>은 Pexels/Pixabay API가 있을
          때만 사용합니다.
        </p>

        <input
          ref={fileInputRef}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          className="hidden"
          onChange={onCoverFileSelected}
        />

        <div className="overflow-x-auto">
          <table className="min-w-full text-left text-sm">
            <thead className="border-b border-border text-muted-foreground">
              <tr>
                <th className="px-3 py-2 font-medium">Cover</th>
                <th className="px-3 py-2 font-medium">Slug</th>
                <th className="px-3 py-2 font-medium">Title (EN)</th>
                <th className="px-3 py-2 font-medium">Status</th>
                <th className="px-3 py-2 font-medium">성과 7d / 28d</th>
                <th className="px-3 py-2 font-medium">작성일</th>
                <th className="px-3 py-2 font-medium">Locales</th>
                <th className="px-3 py-2 font-medium">Actions</th>
              </tr>
            </thead>
            <tbody>
              {visiblePosts.map((post) => {
                const publishBlocked = isAdminPublishBlocked(post.slug);
                const previewLocale = adminPreviewLocale(post);
                const pinned = isAdminPinnedPost(post.slug, pinnedBufferSlugs);

                return (
                <tr key={post.slug} className="border-b border-border/60">
                  <td className="px-3 py-3 align-top">
                    <CoverCell post={post} imageVersion={imageVersion} />
                  </td>
                  <td className="px-3 py-3 font-mono text-xs">
                    {pinned ? (
                      <span className="mr-1" title="목록 상단 고정">
                        📌
                      </span>
                    ) : null}
                    {post.slug}
                  </td>
                  <td className="px-3 py-3">
                    {publishBlocked ? post.titleKo : post.titleEn}
                  </td>
                  <td className="px-3 py-3">
                    {publishBlocked ? (
                      <span className="rounded-full bg-violet-500/15 px-2 py-1 text-xs font-medium text-violet-700 dark:text-violet-300">
                        Admin-only
                        {!post.draft ? " · 발행됨" : ""}
                      </span>
                    ) : (
                    <span
                      className={`rounded-full px-2 py-1 text-xs font-medium ${
                        post.draft
                          ? "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                          : "bg-green-500/15 text-green-700 dark:text-green-300"
                      }`}
                    >
                      {post.draft ? "Draft" : "Published"}
                    </span>
                    )}
                    {typeof post.publishQueueRank === "number" ? (
                      <span
                        className={`ml-1 inline-flex rounded-full px-2 py-1 text-xs font-medium ${
                          post.publishQueueRank === 1
                            ? "bg-emerald-500/20 text-emerald-700 dark:text-emerald-300"
                            : "bg-sky-500/15 text-sky-700 dark:text-sky-300"
                        }`}
                        title={post.publishQueueNote}
                      >
                        발행 예정 #{post.publishQueueRank}
                      </span>
                    ) : post.publishQueueStatus === "deferred" ? (
                      <span className="ml-1 inline-flex rounded-full bg-amber-500/15 px-2 py-1 text-xs font-medium text-amber-700 dark:text-amber-300">
                        발행 보류
                      </span>
                    ) : null}
                  </td>
                  <td className="px-3 py-3 text-muted-foreground">
                    {post.draft ? (
                      <span className="text-xs">—</span>
                    ) : (
                      <div className="text-xs leading-snug tabular-nums">
                        <span className="font-medium text-foreground">
                          {(post.views7d ?? 0).toLocaleString()}
                        </span>{" / "}
                        {(post.views28d ?? 0).toLocaleString()}
                        {(post.affiliateClicks28d ?? 0) > 0 ? (
                          <span className="ml-1 text-[10px] text-emerald-600 dark:text-emerald-400">
                            클릭 {post.affiliateClicks28d}
                          </span>
                        ) : null}
                      </div>
                    )}
                  </td>
                  <td className="px-3 py-3 text-muted-foreground">
                    {adminWrittenDateLabel(post)}
                  </td>
                  <td className="px-3 py-3 text-muted-foreground">
                    {post.hasEn ? "EN" : "—"}
                    {post.hasKo ? " / KO" : ""}
                  </td>
                  <td className="px-3 py-3">
                    <div className="flex flex-wrap gap-2">
                      {post.manualOrigin ? (
                        <button
                          type="button"
                          onClick={() => {
                            window.open(
                              `/admin/write/${post.slug}`,
                              "_blank",
                              "noopener,noreferrer,width=1200,height=900",
                            );
                          }}
                          className="rounded border border-violet-500/50 bg-violet-500/15 px-2 py-1 text-xs font-medium text-violet-800 hover:bg-violet-500/25 dark:text-violet-200"
                        >
                          수동편집
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() =>
                            setHtmlEditor({
                              slug: post.slug,
                              locale: previewLocale,
                              title: post.titleKo || post.titleEn || post.slug,
                            })
                          }
                          className="rounded border border-violet-500/50 bg-violet-500/15 px-2 py-1 text-xs font-medium text-violet-800 hover:bg-violet-500/25 dark:text-violet-200"
                        >
                          수정
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={htmlCopyBusy === post.slug}
                        onClick={() =>
                          void copyReportHtml(post.slug, previewLocale)
                        }
                        className="rounded border border-violet-500/40 px-2 py-1 text-xs text-violet-700 hover:bg-violet-500/10 disabled:opacity-40 dark:text-violet-300"
                      >
                        {htmlCopyBusy === post.slug
                          ? "…"
                          : htmlCopyDoneSlug === post.slug
                            ? "HTML 복사됨"
                            : "HTML 전체복사"}
                      </button>
                      <button
                        type="button"
                        disabled={copyBusy === post.slug}
                        onClick={() =>
                          void copyReportMarkdown(post.slug, previewLocale)
                        }
                        className="rounded border border-border px-2 py-1 text-xs hover:bg-muted disabled:opacity-40"
                      >
                        {copyBusy === post.slug
                          ? "…"
                          : copyDoneSlug === post.slug
                            ? "MD 복사됨"
                            : "MD 복사"}
                      </button>
                      <Link
                        href={`/admin/preview/${post.slug}?locale=${previewLocale}`}
                        target="_blank"
                        className="rounded border border-border px-2 py-1 text-xs hover:bg-muted"
                      >
                        Preview
                      </Link>
                      {!post.draft && !publishBlocked ? (
                        <a
                          href={`/en/blog/${post.slug}`}
                          target="_blank"
                          rel="noreferrer"
                          className="rounded border border-border px-2 py-1 text-xs hover:bg-muted"
                        >
                          Live
                        </a>
                      ) : null}
                      {post.draft && !publishBlocked ? (
                        <button
                          type="button"
                          onClick={() => void runAction(post.slug, "publish")}
                          className="rounded border border-border px-2 py-1 text-xs hover:bg-muted"
                        >
                          Publish
                        </button>
                      ) : null}
                      {!post.draft ? (
                        <button
                          type="button"
                          onClick={() => void runAction(post.slug, "draft")}
                          className="rounded border border-border px-2 py-1 text-xs hover:bg-muted"
                        >
                          {publishBlocked ? "Draft로 되돌리기" : "Draft"}
                        </button>
                      ) : null}
                      <button
                        type="button"
                        onClick={() => void runAction(post.slug, "delete")}
                        className="rounded border border-red-500/40 px-2 py-1 text-xs text-red-600 hover:bg-red-500/10 dark:text-red-300"
                      >
                        Delete
                      </button>
                      <button
                        type="button"
                        disabled={
                          coverBusy === post.slug ||
                          (mutations?.mode === "github" && !mutations.githubConfigured)
                        }
                        onClick={() => openCoverUpload(post.slug)}
                        className="rounded border border-sky-500/40 px-2 py-1 text-xs text-sky-700 hover:bg-sky-500/10 disabled:opacity-40 dark:text-sky-300"
                      >
                        {coverBusy === post.slug ? "…" : "커버 교체"}
                      </button>
                      <button
                        type="button"
                        disabled={coverBusy === post.slug || !coverApisReady}
                        title={
                          coverApisReady
                            ? "Pexels/Pixabay에서 자동 검색"
                            : "API 키 미설정"
                        }
                        onClick={() => void runCoverAction(post.slug, "refresh-cover")}
                        className="rounded border border-border px-2 py-1 text-xs text-muted-foreground hover:bg-muted disabled:opacity-40"
                      >
                        자동 검색
                      </button>
                      {post.coverImage ? (
                        <button
                          type="button"
                          disabled={coverBusy === post.slug}
                          onClick={() => void runCoverAction(post.slug, "remove-cover")}
                          className="rounded border border-amber-500/40 px-2 py-1 text-xs text-amber-800 hover:bg-amber-500/10 disabled:opacity-40 dark:text-amber-200"
                        >
                          커버 삭제
                        </button>
                      ) : null}
                    </div>
                  </td>
                </tr>
              );
              })}
              {visiblePosts.length === 0 ? (
                <tr>
                  <td
                    colSpan={8}
                    className="px-3 py-8 text-center text-muted-foreground"
                  >
                    {postFilter === "cover-issues"
                      ? "커버 이슈가 있는 글이 없습니다."
                      : "글이 없습니다."}
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      </section>

      <AdminHtmlEditorModal
        open={Boolean(htmlEditor)}
        slug={htmlEditor?.slug ?? ""}
        locale={htmlEditor?.locale ?? "ko"}
        title={htmlEditor?.title ?? ""}
        onClose={() => setHtmlEditor(null)}
        onSaved={(msg) => {
          setMessage(msg);
          setError("");
        }}
        onError={(msg) => {
          setError(msg);
          setMessage("");
        }}
      />
    </div>
  );
}

function CoverCell({
  post,
  imageVersion,
}: {
  post: AdminPostRow;
  imageVersion: number;
}) {
  const statusStyles: Record<AdminPostRow["coverStatus"], string> = {
    ok: "bg-green-500/15 text-green-700 dark:text-green-300",
    missing: "bg-red-500/15 text-red-700 dark:text-red-300",
    flagged: "bg-amber-500/15 text-amber-800 dark:text-amber-200",
    "no-meta": "bg-muted text-muted-foreground",
    "github-only": "bg-sky-500/15 text-sky-800 dark:text-sky-200",
  };

  const statusLabel: Record<AdminPostRow["coverStatus"], string> = {
    ok: "OK",
    missing: "누락",
    flagged: "오류",
    "no-meta": "없음",
    "github-only": "GitHub",
  };

  const imgSrc = post.coverPreviewUrl
    ? `${post.coverPreviewUrl}${post.coverPreviewUrl.includes("?") ? "&" : "?"}v=${imageVersion}`
    : post.coverImage
      ? `${post.coverImage}${post.coverImage.includes("?") ? "&" : "?"}v=${imageVersion}`
      : undefined;

  return (
    <div className="flex max-w-[220px] flex-col gap-1.5">
      {imgSrc ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={imgSrc}
          alt={post.coverImageAlt ?? ""}
          className="h-16 w-28 rounded border border-border object-cover"
        />
      ) : (
        <div className="flex h-16 w-28 items-center justify-center rounded border border-dashed border-border text-xs text-muted-foreground">
          No image
        </div>
      )}
      {post.coverFilename ? (
        <p
          className="break-all font-mono text-[10px] leading-snug text-foreground"
          title={post.coverFilename}
        >
          {post.coverFilename}
        </p>
      ) : null}
      {post.coverImageAlt ? (
        <p className="text-[10px] leading-snug text-muted-foreground" title={post.coverImageAlt}>
          <span className="font-medium text-foreground/80">ALT:</span> {post.coverImageAlt}
        </p>
      ) : null}
      {post.coverImageAltKo ? (
        <p
          className="text-[10px] leading-snug text-muted-foreground"
          title={post.coverImageAltKo}
        >
          <span className="font-medium text-foreground/80">ALT KO:</span>{" "}
          {post.coverImageAltKo}
        </p>
      ) : null}
      <span
        className={`inline-flex w-fit rounded-full px-2 py-0.5 text-[10px] font-medium ${statusStyles[post.coverStatus]}`}
        title={post.coverFlagReason}
      >
        {statusLabel[post.coverStatus]}
      </span>
      {post.coverFlagReason ? (
        <p className="text-[10px] leading-snug text-muted-foreground">
          {post.coverFlagReason}
        </p>
      ) : null}
    </div>
  );
}

function MetricCard({
  label,
  value,
}: {
  label: string;
  value: number | string;
}) {
  return (
    <div className="rounded-lg border border-border bg-background p-4">
      <p className="text-xs uppercase tracking-wide text-muted-foreground">{label}</p>
      <p className="mt-2 text-lg font-semibold">{typeof value === "number" ? value.toLocaleString() : value}</p>
    </div>
  );
}
