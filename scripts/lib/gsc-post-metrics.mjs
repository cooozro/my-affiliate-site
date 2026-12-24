/**
 * Google Search Console (Search Analytics) per-post metrics.
 *
 * Reads 3 reports from the same service account used for GA4:
 *   1. 7d  page                         (clicks, impressions, ctr, position)
 *   2. 28d page                         (clicks, impressions, ctr, position)
 *   3. 28d page × query (25k rows/page, paginated)
 *
 * Fail-closed: when GSC_SITE_URL is not set (or the API fails) the result is
 * { connected: false, error } and the caller keeps the previous snapshot's GSC
 * columns instead of overwriting them with zeros.
 *
 * Env: GSC_SITE_URL, GOOGLE_SERVICE_ACCOUNT_JSON.
 */

import crypto from "crypto";
import { parseBlogPagePath } from "./post-performance.mjs";

export const GSC_SCOPE = "https://www.googleapis.com/auth/webmasters.readonly";
export const GSC_LAG_DAYS = 3;
export const GSC_ROW_LIMIT = 25_000;
export const GSC_TOP_QUERIES_PER_POST = 5;
export const GSC_MIN_QUERY_IMPRESSIONS = 30;
export const GSC_MAX_QUERY_LENGTH = 80;
export const GSC_ALLOWED_HOSTS = Object.freeze(["aipick.shop", "www.aipick.shop"]);

const EMPTY_BASE = (fetchedAt, propertyUri = null) => ({
  connected: false,
  error: null,
  propertyUri,
  fetchedAt,
  lagDays: GSC_LAG_DAYS,
  windows: { week: "7d", month: "28d" },
  dateRanges: null,
  bySlug: {},
  pages: {},
  byQuery: [],
  totals: { impressions7d: 0, clicks7d: 0, impressions28d: 0, clicks28d: 0 },
  localeSplit: {
    enImpressions7d: 0,
    koImpressions7d: 0,
    enImpressions28d: 0,
    koImpressions28d: 0,
  },
  counts: { pageRows7d: 0, pageRows28d: 0, queryRows: 0, droppedHostRows: 0, nonBlogRows: 0 },
});

/** Strip markup/control characters and cap length (public repo safety). */
export function cleanQuery(raw) {
  let q = String(raw ?? "")
    .normalize("NFKC")
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, " ")
    .replace(/[<>]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (q.length > GSC_MAX_QUERY_LENGTH) q = q.slice(0, GSC_MAX_QUERY_LENGTH).trim();
  return q;
}

export function isAllowedGscHost(hostname) {
  return GSC_ALLOWED_HOSTS.includes(String(hostname ?? "").toLowerCase());
}

function round(value, digits) {
  if (value == null || !Number.isFinite(Number(value))) return null;
  const factor = 10 ** digits;
  return Math.round(Number(value) * factor) / factor;
}

/** YYYY-MM-DD in UTC. */
export function dateStringUtc(date) {
  return new Date(date).toISOString().slice(0, 10);
}

function addDaysUtc(date, days) {
  return new Date(new Date(date).getTime() + days * 86_400_000);
}

/** GSC final data lags ~3 days: window ends at today-3. */
export function gscWindowDates(now = new Date(), lagDays = GSC_LAG_DAYS) {
  const end = addDaysUtc(new Date(now), -lagDays);
  return {
    week: { startDate: dateStringUtc(addDaysUtc(end, -6)), endDate: dateStringUtc(end) },
    month: { startDate: dateStringUtc(addDaysUtc(end, -27)), endDate: dateStringUtc(end) },
  };
}

function normalizeUrlRow(row) {
  const pageUrl = String(row?.keys?.[0] ?? "");
  let url;
  try {
    url = new URL(pageUrl);
  } catch {
    return { kind: "dropped" };
  }
  if (!isAllowedGscHost(url.hostname)) return { kind: "dropped" };
  const parsed = parseBlogPagePath(url.pathname);
  if (!parsed) return { kind: "nonBlog" };
  return {
    kind: "ok",
    path: url.pathname.replace(/\/+$/, ""),
    locale: parsed.locale,
    slug: parsed.slug,
    clicks: Number(row.clicks) || 0,
    impressions: Number(row.impressions) || 0,
    position: Number.isFinite(Number(row.position)) ? Number(row.position) : null,
  };
}

function aggregatePageRows(rows, target, suffix, countsKey) {
  for (const row of rows ?? []) {
    const norm = normalizeUrlRow(row);
    if (norm.kind === "dropped") {
      if (norm.kind === "dropped") target.counts.droppedHostRows += 1;
      continue;
    }
    if (norm.kind === "nonBlog") {
      target.counts.nonBlogRows += 1;
      continue;
    }
    target.counts[countsKey] += 1;
    const locKey = norm.locale === "en" ? "en" : "ko";

    // per page
    const page = (target.pages[norm.path] ??= {
      path: norm.path,
      locale: norm.locale,
      slug: norm.slug,
      impressions7d: 0,
      clicks7d: 0,
      ctr7d: null,
      position7d: null,
      impressions28d: 0,
      clicks28d: 0,
      ctr28d: null,
      position28d: null,
      _posSum7d: 0,
      _posSum28d: 0,
    });
    page[`impressions${suffix}`] += norm.impressions;
    page[`clicks${suffix}`] += norm.clicks;
    if (norm.position != null) page[`_posSum${suffix}`] += norm.position * norm.impressions;

    // per slug
    const slugEntry = (target.bySlug[norm.slug] ??= {
      slug: norm.slug,
      impressions7d: 0,
      clicks7d: 0,
      ctr7d: null,
      position7d: null,
      impressions28d: 0,
      clicks28d: 0,
      ctr28d: null,
      position28d: null,
      topQueries: [],
      _posSum7d: 0,
      _posSum28d: 0,
      _queries: new Map(),
    });
    slugEntry[`impressions${suffix}`] += norm.impressions;
    slugEntry[`clicks${suffix}`] += norm.clicks;
    if (norm.position != null) slugEntry[`_posSum${suffix}`] += norm.position * norm.impressions;

    target.totals[`impressions${suffix}`] += norm.impressions;
    target.totals[`clicks${suffix}`] += norm.clicks;
    target.localeSplit[`${locKey}Impressions${suffix}`] += norm.impressions;
  }
}

function finalizeMetrics(entry, prefix) {
  const imp = entry[`impressions${prefix}`];
  const clicks = entry[`clicks${prefix}`];
  entry[`ctr${prefix}`] = imp > 0 ? round(clicks / imp, 4) : null;
  entry[`position${prefix}`] =
    imp > 0 ? round(entry[`_posSum${prefix}`] / imp, 1) : null;
  return { imp, clicks };
}

/**
 * Aggregate raw Search Analytics rows into per-slug / per-page / per-query
 * metrics. Pure function (used by tests with fixtures).
 *
 * @param {{ pageRows7d?: Array<any>, pageRows28d?: Array<any>, queryRows?: Array<any> }} input
 */
export function aggregateGscRows(input = {}) {
  const target = {
    bySlug: {},
    pages: {},
    totals: { impressions7d: 0, clicks7d: 0, impressions28d: 0, clicks28d: 0 },
    localeSplit: {
      enImpressions7d: 0,
      koImpressions7d: 0,
      enImpressions28d: 0,
      koImpressions28d: 0,
    },
    counts: { pageRows7d: 0, pageRows28d: 0, queryRows: 0, droppedHostRows: 0, nonBlogRows: 0 },
  };

  aggregatePageRows(input.pageRows7d ?? [], target, "7d", "pageRows7d");
  aggregatePageRows(input.pageRows28d ?? [], target, "28d", "pageRows28d");

  for (const row of input.queryRows ?? []) {
    const norm = normalizeUrlRow(row);
    if (norm.kind === "dropped") {
      target.counts.droppedHostRows += 1;
      continue;
    }
    if (norm.kind === "nonBlog") {
      target.counts.nonBlogRows += 1;
      continue;
    }
    target.counts.queryRows += 1;
    const query = cleanQuery(row?.keys?.[1] ?? "");
    if (!query) continue;
    const slugEntry = (target.bySlug[norm.slug] ??= {
      slug: norm.slug,
      impressions7d: 0,
      clicks7d: 0,
      ctr7d: null,
      position7d: null,
      impressions28d: 0,
      clicks28d: 0,
      ctr28d: null,
      position28d: null,
      topQueries: [],
      _posSum7d: 0,
      _posSum28d: 0,
      _queries: new Map(),
    });
    const qEntry = slugEntry._queries.get(query) ?? {
      query,
      impressions: 0,
      clicks: 0,
      positionSum: 0,
      positionWeight: 0,
    };
    qEntry.impressions += norm.impressions;
    qEntry.clicks += norm.clicks;
    if (norm.position != null) {
      qEntry.positionSum += norm.position * norm.impressions;
      qEntry.positionWeight += norm.impressions;
    }
    slugEntry._queries.set(query, qEntry);
  }

  const byQueryMap = new Map();

  for (const slugEntry of Object.values(target.bySlug)) {
    finalizeMetrics(slugEntry, "7d");
    finalizeMetrics(slugEntry, "28d");
    const queries = [...slugEntry._queries.values()]
      .filter((q) => q.impressions >= GSC_MIN_QUERY_IMPRESSIONS)
      .sort(
        (a, b) =>
          b.impressions - a.impressions ||
          b.clicks - a.clicks ||
          a.query.localeCompare(b.query),
      )
      .slice(0, GSC_TOP_QUERIES_PER_POST);
    slugEntry.topQueries = queries.map((q) => q.query);

    for (const q of slugEntry._queries.values()) {
      if (q.impressions < GSC_MIN_QUERY_IMPRESSIONS) continue;
      const agg = byQueryMap.get(q.query) ?? {
        query: q.query,
        impressions28d: 0,
        clicks28d: 0,
        positionSum: 0,
        positionWeight: 0,
        pages: new Map(),
      };
      agg.impressions28d += q.impressions;
      agg.clicks28d += q.clicks;
      agg.positionSum += q.positionSum;
      agg.positionWeight += q.positionWeight;
      agg.pages.set(
        slugEntry.slug,
        (agg.pages.get(slugEntry.slug) ?? 0) + q.impressions,
      );
      byQueryMap.set(q.query, agg);
    }

    delete slugEntry._queries;
    delete slugEntry._posSum7d;
    delete slugEntry._posSum28d;
  }

  for (const page of Object.values(target.pages)) {
    finalizeMetrics(page, "7d");
    finalizeMetrics(page, "28d");
    delete page._posSum7d;
    delete page._posSum28d;
  }

  const byQuery = [...byQueryMap.values()]
    .map((agg) => {
      let bestPage = null;
      let bestImpressions = 0;
      for (const [slug, impressions] of agg.pages.entries()) {
        if (impressions > bestImpressions) {
          bestPage = slug;
          bestImpressions = impressions;
        }
      }
      return {
        query: agg.query,
        impressions28d: agg.impressions28d,
        clicks28d: agg.clicks28d,
        ctr28d: agg.impressions28d > 0 ? round(agg.clicks28d / agg.impressions28d, 4) : null,
        position28d:
          agg.positionWeight > 0 ? round(agg.positionSum / agg.positionWeight, 1) : null,
        bestPage,
      };
    })
    .sort(
      (a, b) =>
        b.impressions28d - a.impressions28d ||
        b.clicks28d - a.clicks28d ||
        a.query.localeCompare(b.query),
    )
    .slice(0, 100);

  return {
    bySlug: target.bySlug,
    pages: target.pages,
    byQuery,
    totals: target.totals,
    localeSplit: target.localeSplit,
    counts: target.counts,
  };
}

async function getGoogleAccessToken(scopes, fetchImpl = fetch) {
  const raw = process.env.GOOGLE_SERVICE_ACCOUNT_JSON?.trim();
  if (!raw) return { token: null, error: "GOOGLE_SERVICE_ACCOUNT_JSON 미설정" };

  let creds;
  try {
    creds = JSON.parse(raw);
  } catch {
    return { token: null, error: "GOOGLE_SERVICE_ACCOUNT_JSON JSON 파싱 실패" };
  }

  const now = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT" })).toString("base64url");
  const claim = Buffer.from(
    JSON.stringify({
      iss: creds.client_email,
      scope: scopes.join(" "),
      aud: "https://oauth2.googleapis.com/token",
      iat: now,
      exp: now + 3600,
    }),
  ).toString("base64url");
  const unsigned = `${header}.${claim}`;
  const sign = crypto.createSign("RSA-SHA256");
  sign.update(unsigned);
  sign.end();
  const signature = sign.sign(creds.private_key).toString("base64url");
  const jwt = `${unsigned}.${signature}`;

  try {
    const response = await fetchImpl("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion: jwt,
      }),
      cache: "no-store",
    });
    if (!response.ok) {
      const body = await response.text().catch(() => "");
      return {
        token: null,
        error: `OAuth 토큰 실패 HTTP ${response.status}: ${String(body).slice(0, 120)}`,
      };
    }
    const data = await response.json();
    if (!data.access_token) return { token: null, error: "OAuth 응답에 access_token 없음" };
    return { token: data.access_token };
  } catch (error) {
    return { token: null, error: error instanceof Error ? error.message : String(error) };
  }
}

async function searchAnalyticsQuery(siteUrl, token, body, fetchImpl) {
  const endpoint = `https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(siteUrl)}/searchAnalytics/query`;
  const rows = [];
  let startRow = 0;
  const maxPages = 20;
  for (let page = 0; page < maxPages; page += 1) {
    const response = await fetchImpl(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ ...body, startRow, rowLimit: GSC_ROW_LIMIT }),
      cache: "no-store",
    });
    if (!response.ok) {
      const text = await response.text().catch(() => "");
      throw new Error(`GSC HTTP ${response.status}: ${String(text).slice(0, 180)}`);
    }
    const data = await response.json();
    const pageRows = Array.isArray(data?.rows) ? data.rows : [];
    rows.push(...pageRows);
    if (pageRows.length < GSC_ROW_LIMIT) break;
    startRow += pageRows.length;
  }
  return rows;
}

/**
 * @param {{
 *   now?: Date,
 *   siteUrl?: string,
 *   token?: string,
 *   fetchImpl?: typeof fetch,
 * }} [options]
 */
export async function fetchGscPostMetrics(options = {}) {
  const now = options.now ?? new Date();
  const fetchedAt = now.toISOString();
  const siteUrl = String(options.siteUrl ?? process.env.GSC_SITE_URL ?? "").trim();
  const base = EMPTY_BASE(fetchedAt, siteUrl || null);

  if (!siteUrl) {
    return { ...base, error: "GSC_SITE_URL 미설정" };
  }

  const fetchImpl = options.fetchImpl ?? fetch;
  let token = options.token ?? null;
  if (!token) {
    const auth = await getGoogleAccessToken([GSC_SCOPE], fetchImpl);
    if (!auth.token) return { ...base, error: auth.error ?? "OAuth 토큰 획득 실패" };
    token = auth.token;
  }

  const dateRanges = gscWindowDates(now);
  try {
    const [pageRows7d, pageRows28d, queryRows] = await Promise.all([
      searchAnalyticsQuery(
        siteUrl,
        token,
        {
          startDate: dateRanges.week.startDate,
          endDate: dateRanges.week.endDate,
          dimensions: ["page"],
          dataState: "final",
          searchType: "web",
        },
        fetchImpl,
      ),
      searchAnalyticsQuery(
        siteUrl,
        token,
        {
          startDate: dateRanges.month.startDate,
          endDate: dateRanges.month.endDate,
          dimensions: ["page"],
          dataState: "final",
          searchType: "web",
        },
        fetchImpl,
      ),
      searchAnalyticsQuery(
        siteUrl,
        token,
        {
          startDate: dateRanges.month.startDate,
          endDate: dateRanges.month.endDate,
          dimensions: ["page", "query"],
          dataState: "final",
          searchType: "web",
        },
        fetchImpl,
      ),
    ]);

    const agg = aggregateGscRows({ pageRows7d, pageRows28d, queryRows });
    return {
      ...base,
      connected: true,
      error: null,
      propertyUri: siteUrl,
      dateRanges,
      ...agg,
    };
  } catch (error) {
    return {
      ...base,
      connected: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}
