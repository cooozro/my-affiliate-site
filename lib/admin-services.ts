import "server-only";

import { createSign } from "crypto";

const GITHUB_API = "https://api.github.com";

function getRepo(): string {
  return process.env.GITHUB_REPO?.trim() ?? "cooozro/my-affiliate-site";
}

function getToken(): string {
  const token = process.env.GITHUB_TOKEN?.trim();
  if (!token) {
    throw new Error("GITHUB_TOKEN is required for admin post changes on Vercel");
  }
  return token;
}

async function githubRequest(path: string, init: RequestInit = {}) {
  const response = await fetch(`${GITHUB_API}/repos/${getRepo()}/contents/${path}`, {
    ...init,
    cache: "no-store",
    headers: {
      Authorization: `Bearer ${getToken()}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      ...(init.headers ?? {}),
    },
  });

  if (!response.ok) {
    const body = await response.text();
    throw new Error(`GitHub API ${response.status}: ${body}`);
  }

  if (response.status === 204) return null;
  return response.json();
}

function contentBranch(): string {
  return (
    process.env.GITHUB_CONTENT_BRANCH?.trim() ||
    process.env.VERCEL_GIT_COMMIT_REF?.trim() ||
    "main"
  );
}

export const PUBLIC_READ_TAG = "aipick-github-public";

/**
 * Public markdown reads for the live site.
 * Prefer raw.githubusercontent.com (no Contents API rate-limit burn). Fall back
 * to the authenticated Contents API when the repo is private or raw misses.
 *
 * Callers that run inside an ISR route (so the response can be cached) pass
 * `{ revalidate }` to keep the file in the Data Cache; admin/edit paths omit it
 * and keep the original no-store read so saves show immediately.
 */
export async function readGithubFilePublic(
  path: string,
  options?: { revalidate?: number },
): Promise<{
  content: string;
  sha: string;
}> {
  const rawUrl = `https://raw.githubusercontent.com/${getRepo()}/${contentBranch()}/${path}`;
  try {
    const res = await fetch(rawUrl, {
      headers:
        options?.revalidate !== undefined
          ? { Accept: "text/plain" }
          : {
              Accept: "text/plain",
              // Bust intermediary caches so admin publish/save shows immediately.
              "Cache-Control": "no-cache",
            },
      ...(options?.revalidate !== undefined
        ? { next: { revalidate: options.revalidate, tags: [PUBLIC_READ_TAG] } }
        : {
            // force-dynamic article pages must not serve a stale markdown snapshot
            // (stale cover paths → broken hero / wrong body images).
            cache: "no-store" as const,
          }),
    });
    if (res.ok) {
      return { content: await res.text(), sha: "" };
    }
  } catch {
    /* try API */
  }

  if (!process.env.GITHUB_TOKEN?.trim()) {
    throw new Error(`GitHub public read failed (no token): ${path}`);
  }
  if (options?.revalidate !== undefined) {
    const data = (await githubRequestCached(path, options.revalidate)) as {
      content: string;
      sha: string;
    };
    return {
      content: Buffer.from(data.content, "base64").toString("utf8"),
      sha: data.sha,
    };
  }
  return readGithubFile(path);
}

/** Authenticated Contents API read cached in the Data Cache (ISR-safe). */
async function githubRequestCached(path: string, revalidate: number) {
  const response = await fetch(
    `${GITHUB_API}/repos/${getRepo()}/contents/${path}`,
    {
      headers: {
        Authorization: `Bearer ${getToken()}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
      },
      next: { revalidate, tags: [PUBLIC_READ_TAG] },
    },
  );
  if (!response.ok) {
    const body = await response.text();
    throw new Error(`GitHub API ${response.status}: ${body}`);
  }
  if (response.status === 204) return null;
  return response.json();
}

export async function readGithubFile(path: string): Promise<{
  content: string;
  sha: string;
}> {
  const data = (await githubRequest(path)) as {
    content: string;
    sha: string;
  };
  return {
    content: Buffer.from(data.content, "base64").toString("utf8"),
    sha: data.sha,
  };
}

export async function writeGithubFile(
  path: string,
  content: string,
  message: string,
  sha?: string,
) {
  let resolvedSha = sha;
  if (!resolvedSha) {
    try {
      const existing = await readGithubFile(path);
      resolvedSha = existing.sha;
    } catch (error) {
      const messageText =
        error instanceof Error ? error.message : String(error);
      // 404 = create new file (no sha). Anything else is fatal.
      if (!messageText.includes("404")) throw error;
    }
  }

  await githubRequest(path, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      message,
      content: Buffer.from(content, "utf8").toString("base64"),
      ...(resolvedSha ? { sha: resolvedSha } : {}),
    }),
  });
}

export async function deleteGithubFile(
  path: string,
  sha: string,
  message: string,
) {
  await githubRequest(path, {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ message, sha }),
  });
}

type GithubContentEntry = {
  name?: string;
  path: string;
  sha: string;
  type: "file" | "dir" | "submodule" | "symlink";
};

export async function listGithubDirectory(
  dirPath: string,
): Promise<GithubContentEntry[]> {
  const data = await githubRequest(dirPath);
  if (!Array.isArray(data)) return [];
  return data as GithubContentEntry[];
}

/**
 * Directory listing cached in the Data Cache — for ISR routes that must stay
 * statically renderable (the no-store listing above opts a route into dynamic
 * rendering).
 */
export async function listGithubDirectoryCached(
  dirPath: string,
  options: { revalidate: number },
): Promise<GithubContentEntry[]> {
  const data = await githubRequestCached(dirPath, options.revalidate);
  return Array.isArray(data) ? (data as GithubContentEntry[]) : [];
}

async function safeDeleteGithubFile(filePath: string, message: string) {
  try {
    const existing = await readGithubFile(filePath);
    await deleteGithubFile(filePath, existing.sha, message);
  } catch (error) {
    const messageText = error instanceof Error ? error.message : String(error);
    if (messageText.includes("404")) return;
    throw error;
  }
}

export async function deleteGithubDirectory(dirPath: string, message: string) {
  let entries: GithubContentEntry[];
  try {
    entries = await listGithubDirectory(dirPath);
  } catch (error) {
    const messageText = error instanceof Error ? error.message : String(error);
    if (messageText.includes("404")) return;
    throw error;
  }

  for (const entry of entries) {
    if (entry.type === "file") {
      await deleteGithubFile(entry.path, entry.sha, message);
    } else if (entry.type === "dir") {
      await deleteGithubDirectory(entry.path, message);
    }
  }
}

export async function writeGithubBinaryFile(
  filePath: string,
  buffer: Buffer,
  message: string,
  sha?: string,
) {
  let resolvedSha = sha;
  if (!resolvedSha) {
    try {
      const existing = await readGithubFile(filePath);
      resolvedSha = existing.sha;
    } catch (error) {
      const messageText =
        error instanceof Error ? error.message : String(error);
      if (!messageText.includes("404")) throw error;
    }
  }

  await githubRequest(filePath, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      message,
      content: buffer.toString("base64"),
      ...(resolvedSha ? { sha: resolvedSha } : {}),
    }),
  });
}

export async function commitPostChanges(
  slug: string,
  message: string,
  mutate: (
    locale: "en" | "ko",
    data: Record<string, unknown>,
    content: string,
  ) => { data: Record<string, unknown>; content: string },
) {
  const matter = await import("gray-matter");

  for (const locale of ["en", "ko"] as const) {
    const filePath = `content/posts/${slug}/${locale}.md`;
    try {
      const existing = await readGithubFile(filePath);
      const parsed = matter.default(existing.content);
      const next = mutate(
        locale,
        parsed.data as Record<string, unknown>,
        parsed.content.trim(),
      );
      const serialized = matter.default.stringify(next.content, next.data);
      await writeGithubFile(
        filePath,
        serialized,
        `${message} (${locale})`,
        existing.sha,
      );
    } catch (error) {
      const messageText =
        error instanceof Error ? error.message : String(error);
      if (messageText.includes("404")) continue;
      throw error;
    }
  }
}


/** Queue KO→EN via GitHub Actions free translate (Gemini → Google Translate). */
export async function dispatchManualTranslateWorkflow(slug: string): Promise<{
  ok: boolean;
  detail: string;
}> {
  const token = process.env.GITHUB_TOKEN?.trim();
  if (!token) {
    return { ok: false, detail: "GITHUB_TOKEN missing — cannot dispatch translate workflow" };
  }
  const repo = process.env.GITHUB_REPO?.trim() ?? "cooozro/my-affiliate-site";
  const url = `https://api.github.com/repos/${repo}/actions/workflows/manual-translate-en.yml/dispatches`;
  const res = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      ref: "main",
      inputs: { slug },
    }),
  });
  if (res.status === 204) {
    return { ok: true, detail: `dispatched manual-translate-en for ${slug}` };
  }
  const body = await res.text().catch(() => "");
  return {
    ok: false,
    detail: `workflow_dispatch ${res.status}: ${body.slice(0, 300)}`,
  };
}

export async function deletePostOnGithub(slug: string) {
  const message = `admin: delete ${slug}`;

  for (const locale of ["en", "ko"] as const) {
    await safeDeleteGithubFile(`content/posts/${slug}/${locale}.md`, `${message} (${locale})`);
  }

  await deleteGithubDirectory(`public/images/posts/${slug}`, `${message} (images)`);
  await deleteGithubDirectory(`images/posts/${slug}`, `${message} (legacy images)`);
}

function getServiceAccount() {
  const raw = process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
  if (!raw) return null;
  try {
    return JSON.parse(raw) as {
      client_email: string;
      private_key: string;
    };
  } catch {
    return null;
  }
}

function base64url(input: string | Buffer) {
  return Buffer.from(input)
    .toString("base64")
    .replace(/=/g, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
}

async function getGoogleAccessToken(scopes: string[]) {
  const serviceAccount = getServiceAccount();
  if (!serviceAccount) return null;

  const now = Math.floor(Date.now() / 1000);
  const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claim = base64url(
    JSON.stringify({
      iss: serviceAccount.client_email,
      scope: scopes.join(" "),
      aud: "https://oauth2.googleapis.com/token",
      iat: now,
      exp: now + 3600,
    }),
  );

  const unsigned = `${header}.${claim}`;
  const sign = createSign("RSA-SHA256");
  sign.update(unsigned);
  sign.end();
  const signature = sign
    .sign(serviceAccount.private_key)
    .toString("base64")
    .replace(/=/g, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");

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

  if (!response.ok) return null;
  const data = (await response.json()) as { access_token?: string };
  return data.access_token ?? null;
}

export type GaSummary = {
  activeUsers7d: number;
  sessions7d: number;
  pageViews7d: number;
  activeUsers28d: number;
};

export async function fetchGaSummary(): Promise<GaSummary | null> {
  const propertyId = process.env.GA4_PROPERTY_ID?.trim();
  if (!propertyId) return null;

  const token = await getGoogleAccessToken([
    "https://www.googleapis.com/auth/analytics.readonly",
  ]);
  if (!token) return null;

  async function runReport(body: Record<string, unknown>) {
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
    if (!response.ok) return null;
    return response.json() as Promise<{
      rows?: Array<{ metricValues?: Array<{ value?: string }> }>;
    }>;
  }

  const week = await runReport({
    dateRanges: [{ startDate: "7daysAgo", endDate: "today" }],
    metrics: [
      { name: "activeUsers" },
      { name: "sessions" },
      { name: "screenPageViews" },
    ],
  });

  const month = await runReport({
    dateRanges: [{ startDate: "28daysAgo", endDate: "today" }],
    metrics: [{ name: "activeUsers" }],
  });

  if (!week?.rows?.[0]?.metricValues) return null;

  const weekValues = week.rows[0].metricValues;
  return {
    activeUsers7d: Number(weekValues[0]?.value ?? 0),
    sessions7d: Number(weekValues[1]?.value ?? 0),
    pageViews7d: Number(weekValues[2]?.value ?? 0),
    activeUsers28d: Number(month?.rows?.[0]?.metricValues?.[0]?.value ?? 0),
  };
}

export async function tryReadGithubJson(
  filePath: string,
): Promise<Record<string, unknown> | null> {
  if (!process.env.GITHUB_TOKEN?.trim()) return null;

  try {
    const { content } = await readGithubFile(filePath);
    return JSON.parse(content) as Record<string, unknown>;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes("404")) return null;
    console.warn(`tryReadGithubJson(${filePath}):`, message);
    return null;
  }
}

/**
 * Latest main commit SHA — cheap change fingerprint for admin auto-refresh.
 * Public repo, so the token is optional (uses token when present).
 */
export async function fetchGithubMainSha(): Promise<{
  sha: string;
  committedAt: string | null;
} | null> {
  const token = process.env.GITHUB_TOKEN?.trim();
  const request = async (withAuth: boolean) => {
    const response = await fetch(`${GITHUB_API}/repos/${getRepo()}/commits/main`, {
      headers: {
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        ...(withAuth && token ? { Authorization: `Bearer ${token}` } : {}),
      },
      cache: "no-store",
    });
    if (!response.ok) return null;
    const data = (await response.json()) as {
      sha?: string;
      commit?: { committer?: { date?: string }; author?: { date?: string } };
    };
    if (!data.sha) return null;
    return {
      sha: data.sha,
      committedAt:
        data.commit?.committer?.date ?? data.commit?.author?.date ?? null,
    };
  };
  try {
    const authed = await request(true);
    if (authed) return authed;
    // Invalid/expired token → public repo still readable unauthenticated.
    if (token) return await request(false);
    return null;
  } catch {
    return null;
  }
}

/** Request an immediate publish-slot run when GitHub cron is delayed. */
export async function dispatchPublishSlotWorkflow(): Promise<{
  ok: boolean;
  error?: string;
}> {
  const token = process.env.GITHUB_TOKEN?.trim();
  if (!token) {
    return { ok: false, error: "GITHUB_TOKEN not configured" };
  }

  const [owner, repoName] = getRepo().split("/");
  const response = await fetch(
    `https://api.github.com/repos/${owner}/${repoName}/actions/workflows/blog-publish-slot.yml/dispatches`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ ref: "main" }),
    },
  );

  if (response.status === 204) {
    return { ok: true };
  }

  const body = await response.text();
  return { ok: false, error: `GitHub Actions ${response.status}: ${body}` };
}
