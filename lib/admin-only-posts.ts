import type { AdminPostRow } from "@/lib/posts-admin";

/** Admin-only SEO audit report — never public, never manually publishable. */
export const SEO_AUDIT_REPORT_SLUG = "aipick-seo-precision-report";

/** Editorial / internal drafts — not automation buffer slots. */
export const ADMIN_DRAFT_EXCLUDE = new Set<string>([
  "welcome",
  "adsense-seo-checklist",
  SEO_AUDIT_REPORT_SLUG,
]);

/** Hard publish block — automation + admin UI must never go live. */
export const ADMIN_PUBLISH_BLOCKED = new Set<string>([
  "adsense-seo-checklist",
  SEO_AUDIT_REPORT_SLUG,
]);

/** Fallback legacy draft slugs (mirrors scripts/automation/posts-fs.mjs). */
export const LEGACY_DRAFT_FALLBACK_SLUGS = new Set<string>([
  "2026-power-banks-anker-737-review",
  "2026-gaming-consoles-buying-guide",
  "2026-washing-machines-buying-guide",
  "2026-robot-vacuums-ecovacs-deebot-x8-review",
  "oled-vs-qled-hdmi-2-1-screen-size-smart-os-2026",
  "2026-webcams-elgato-facecam-pro-review",
]);

export function isAdminPublishBlocked(slug: string): boolean {
  return ADMIN_PUBLISH_BLOCKED.has(slug);
}

/**
 * Pending automation queue draft — mirrors `listDrafts()` in
 * scripts/automation/posts-fs.mjs (en+ko present, automationBuffer !== false,
 * not internal/never-publish). manualOrigin drafts WITH automationBuffer:true
 * ARE published by the scheduler, so they count here too.
 */
export function isAutomationBufferDraft(row: AdminPostRow): boolean {
  if (!row.draft) return false;
  if (!row.hasEn || !row.hasKo) return false;
  if (ADMIN_DRAFT_EXCLUDE.has(row.slug)) return false;
  if (row.automationBuffer === false) return false;
  if ((row.tags ?? []).includes("internal")) return false;
  return true;
}

/** Draft shown in the top publish-queue block (ranked or deferred). */
export function isPublishQueueDraft(row: AdminPostRow): boolean {
  return (
    typeof row.publishQueueRank === "number" ||
    row.publishQueueStatus === "deferred" ||
    row.publishQueueStatus === "queued" ||
    row.publishQueueStatus === "next"
  );
}

/** Admin list sort — 작성일 only (never updatedAt when createdAt exists). */
export function adminPostWrittenIso(row: AdminPostRow): string {
  if (row.draft) {
    return row.createdAt ?? row.date;
  }
  return row.publishedAt ?? row.date;
}

function adminPostSortTime(row: AdminPostRow): number {
  const t = new Date(adminPostWrittenIso(row)).getTime();
  return Number.isNaN(t) ? 0 : t;
}

function byNewestFirst(a: AdminPostRow, b: AdminPostRow): number {
  const diff = adminPostSortTime(b) - adminPostSortTime(a);
  if (diff !== 0) return diff;
  return b.slug.localeCompare(a.slug);
}

/**
 * Admin Posts order:
 * 1. Pending publish-queue drafts — exact order publish-draft.mjs will pick
 *    (publishQueueRank asc; deferred publishAfter drafts after ranked ones).
 * 2. Published posts — newest first.
 * 3. Other drafts (not in the scheduler queue) — newest first.
 * 4. Admin-only special reports (SEO audit report, internal checklist) — bottom,
 *    so they never block the top of the list.
 */
export function sortAdminPostRows(rows: AdminPostRow[]): AdminPostRow[] {
  const queue = rows.filter(isPublishQueueDraft).sort((a, b) => {
    const ra = a.publishQueueRank ?? Number.MAX_SAFE_INTEGER;
    const rb = b.publishQueueRank ?? Number.MAX_SAFE_INTEGER;
    if (ra !== rb) return ra - rb;
    const da = a.deferredUntil ?? "";
    const db = b.deferredUntil ?? "";
    if (da !== db) return da.localeCompare(db);
    const timeDiff = adminPostSortTime(a) - adminPostSortTime(b);
    if (timeDiff !== 0) return timeDiff;
    return a.slug.localeCompare(b.slug);
  });

  const published = rows
    .filter(
      (row) =>
        !isPublishQueueDraft(row) &&
        !row.draft &&
        !isAdminPublishBlocked(row.slug),
    )
    .sort(byNewestFirst);

  const otherDrafts = rows
    .filter(
      (row) =>
        !isPublishQueueDraft(row) &&
        row.draft &&
        !isAdminPublishBlocked(row.slug),
    )
    .sort(byNewestFirst);

  const specialReports = rows
    .filter(
      (row) => !isPublishQueueDraft(row) && isAdminPublishBlocked(row.slug),
    )
    .sort(byNewestFirst);

  return [...queue, ...published, ...otherDrafts, ...specialReports];
}

export function isAdminPinnedPost(slug: string, queueSlugs: string[]): boolean {
  return queueSlugs.includes(slug);
}

/** Preview locale when EN file is missing (KO-only internal reports). */
export function adminPreviewLocale(post: {
  slug: string;
  hasEn: boolean;
  hasKo: boolean;
}): "en" | "ko" {
  if (isAdminPublishBlocked(post.slug)) return "ko";
  if (post.hasEn) return "en";
  return post.hasKo ? "ko" : "en";
}
