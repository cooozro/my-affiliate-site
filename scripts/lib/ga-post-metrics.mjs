/**
 * GA4 per-page (blog post) metrics + affiliate_click event counts.
 *
 * Used by:
 *  - scripts/automation/post-performance.mjs (daily snapshot committed to repo)
 *  - lib/admin-actions.ts (live admin performance panel)
 *
 * Env: GA4_PROPERTY_ID, GOOGLE_SERVICE_ACCOUNT_JSON (same as SEO audit / admin).
 */

import crypto from "crypto";

const AFFILIATE_EVENT_NAME = "affiliate_click";
const BLOG_PATH_FILTER = {
  filter: {
    fieldName: "pagePath",
    stringFilter: { matchType: "CONTAINS", value: "/blog/" },
  },
};

function maskPropertyId(id) {
  if (!id || id.length < 4) return "(설정됨)";
  return `${id.slice(0, 2)}…${id.slice(-2)}`;
}

async function getGoogleAccessToken(scopes) {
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

  const response = await fetch("https://oauth2.googleapis.com/token", {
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
      error: `OAuth 토큰 실패 HTTP ${response.status}: ${body.slice(0, 120)}`,
    };
  }
  const data = await response.json();
  if (!data.access_token) {
    return { token: null, error: "OAuth 응답에 access_token 없음" };
  }
  return { token: data.access_token };
}

async function runReport(propertyId, token, body) {
  try {
    const response = await fetch(
      `https://analyticsdata.googleapis.com/v1beta/properties/${propertyId}:runReport`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
        cache: "no-store",
      },
    );
    if (!response.ok) {
      const text = await response.text().catch(() => "");
      return { ok: false, error: `GA4 API HTTP ${response.status}: ${text.slice(0, 180)}` };
    }
    return { ok: true, data: await response.json() };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * @param {{ now?: Date }} [options]
 */
export async function fetchGaPostMetrics(options = {}) {
  const fetchedAt = (options.now ?? new Date()).toISOString();
  const propertyId = process.env.GA4_PROPERTY_ID?.trim() ?? "";
  const base = {
    connected: false,
    error: null,
    fetchedAt,
    propertyIdMasked: propertyId ? maskPropertyId(propertyId) : null,
    pages7d: [],
    pages28d: [],
    affiliate7d: [],
    affiliate28d: [],
    affiliateEventError: null,
    totals: {
      views7d: 0,
      views28d: 0,
      activeUsers7d: 0,
      sessions7d: 0,
      affiliateClicks7d: 0,
      affiliateClicks28d: 0,
    },
  };

  if (!propertyId) {
    return { ...base, error: "GA4_PROPERTY_ID 미설정" };
  }
  if (!process.env.GOOGLE_SERVICE_ACCOUNT_JSON?.trim()) {
    return { ...base, error: "GOOGLE_SERVICE_ACCOUNT_JSON 미설정" };
  }

  const { token, error: tokenError } = await getGoogleAccessToken([
    "https://www.googleapis.com/auth/analytics.readonly",
  ]);
  if (!token) {
    return { ...base, error: tokenError ?? "OAuth 토큰 획득 실패" };
  }

  const weekRange = [{ startDate: "7daysAgo", endDate: "today" }];
  const monthRange = [{ startDate: "28daysAgo", endDate: "today" }];
  const affiliateFilter = {
    andGroup: {
      expressions: [
        BLOG_PATH_FILTER,
        {
          filter: {
            fieldName: "eventName",
            stringFilter: { matchType: "EXACT", value: AFFILIATE_EVENT_NAME },
          },
        },
      ],
    },
  };

  const [weekRes, monthRes, affWeekRes, affMonthRes] = await Promise.all([
    runReport(propertyId, token, {
      dateRanges: weekRange,
      dimensions: [{ name: "pagePath" }],
      metrics: [
        { name: "screenPageViews" },
        { name: "activeUsers" },
        { name: "sessions" },
      ],
      dimensionFilter: BLOG_PATH_FILTER,
      orderBys: [{ metric: { metricName: "screenPageViews" }, desc: true }],
      limit: 1000,
    }),
    runReport(propertyId, token, {
      dateRanges: monthRange,
      dimensions: [{ name: "pagePath" }],
      metrics: [{ name: "screenPageViews" }],
      dimensionFilter: BLOG_PATH_FILTER,
      orderBys: [{ metric: { metricName: "screenPageViews" }, desc: true }],
      limit: 1000,
    }),
    runReport(propertyId, token, {
      dateRanges: weekRange,
      dimensions: [{ name: "pagePath" }],
      metrics: [{ name: "eventCount" }],
      dimensionFilter: affiliateFilter,
      limit: 1000,
    }),
    runReport(propertyId, token, {
      dateRanges: monthRange,
      dimensions: [{ name: "pagePath" }],
      metrics: [{ name: "eventCount" }],
      dimensionFilter: affiliateFilter,
      limit: 1000,
    }),
  ]);

  if (!weekRes.ok) {
    return { ...base, error: weekRes.error ?? "GA4 7일 페이지 리포트 실패" };
  }

  const pages7d = (weekRes.data.rows ?? []).map((row) => ({
    path: String(row.dimensionValues?.[0]?.value ?? ""),
    views: Number(row.metricValues?.[0]?.value ?? 0),
    activeUsers: Number(row.metricValues?.[1]?.value ?? 0),
    sessions: Number(row.metricValues?.[2]?.value ?? 0),
  }));
  const pages28d = (monthRes.ok ? monthRes.data.rows ?? [] : []).map((row) => ({
    path: String(row.dimensionValues?.[0]?.value ?? ""),
    views: Number(row.metricValues?.[0]?.value ?? 0),
  }));
  const affiliate7d = (affWeekRes.ok ? affWeekRes.data.rows ?? [] : []).map((row) => ({
    path: String(row.dimensionValues?.[0]?.value ?? ""),
    events: Number(row.metricValues?.[0]?.value ?? 0),
  }));
  const affiliate28d = (affMonthRes.ok ? affMonthRes.data.rows ?? [] : []).map((row) => ({
    path: String(row.dimensionValues?.[0]?.value ?? ""),
    events: Number(row.metricValues?.[0]?.value ?? 0),
  }));

  const sum = (rows, key) => rows.reduce((acc, row) => acc + (row[key] ?? 0), 0);
  return {
    ...base,
    connected: true,
    error: null,
    affiliateEventError: affWeekRes.ok
      ? affMonthRes.ok
        ? null
        : affMonthRes.error ?? null
      : affWeekRes.error ?? null,
    pages7d,
    pages28d,
    affiliate7d,
    affiliate28d,
    totals: {
      views7d: sum(pages7d, "views"),
      views28d: sum(pages28d, "views"),
      activeUsers7d: sum(pages7d, "activeUsers"),
      sessions7d: sum(pages7d, "sessions"),
      affiliateClicks7d: sum(affiliate7d, "events"),
      affiliateClicks28d: sum(affiliate28d, "events"),
    },
  };
}
