/**
 * Publish-time frontmatter finalization.
 *
 * - Timestamps (`updatedAt` / `publishedAt`) must be real UTC ISO instants
 *   from `new Date().toISOString()`. Never build them from a KST wall-clock
 *   Date (that produced a Z-tagged timestamp 9 hours in the future).
 * - Site-engine expands `{{today}}` / `{{today_ko}}` / `{{today_locale}}` in
 *   the markdown body at render time, but frontmatter `description` is
 *   emitted verbatim into meta/OG tags — so those placeholders must be
 *   resolved to the actual KST publish date when a draft goes live.
 */

const TODAY_PLACEHOLDER_RE = /\{\{\s*(today|today_ko|today_locale)\s*\}\}/gi;
const KST_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Format a KST calendar date (`YYYY-MM-DD`) as the site's "today" text. */
export function formatPublishDate(locale, dateKst) {
  const match = KST_DATE_RE.exec(String(dateKst ?? ""));
  const instant = match
    ? new Date(`${match[0]}T12:00:00+09:00`)
    : new Date();
  return new Intl.DateTimeFormat(locale === "ko" ? "ko-KR" : "en-US", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "long",
    day: "numeric",
  }).format(instant);
}

/** Replace `{{today}}` / `{{today_ko}}` / `{{today_locale}}` with the publish date. */
export function resolveTodayPlaceholders(value, locale, dateKst) {
  if (typeof value !== "string" || !value.includes("{{")) return value;
  return value.replace(TODAY_PLACEHOLDER_RE, (_match, token) => {
    const targetLocale =
      String(token).toLowerCase() === "today_ko" ? "ko" : locale;
    return formatPublishDate(targetLocale, dateKst);
  });
}

/**
 * Build frontmatter for a draft that is going live.
 *
 * @param {Record<string, any>} data current frontmatter
 * @param {"en"|"ko"} locale
 * @param {{ publishDate: string, updatedAt: string }} options
 *   publishDate = KST calendar date (YYYY-MM-DD),
 *   updatedAt = real UTC ISO instant (`new Date().toISOString()`)
 */
export function buildPublishedFrontmatter(
  data,
  locale,
  { publishDate, updatedAt },
) {
  const next = {
    ...data,
    draft: false,
    date: publishDate,
    updatedAt,
    publishedAt: updatedAt,
  };
  if (typeof data?.description === "string") {
    next.description = resolveTodayPlaceholders(
      data.description,
      locale,
      publishDate,
    );
  }
  delete next.createdAt;
  return next;
}
