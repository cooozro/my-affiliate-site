import "server-only";

import fs from "fs";
import path from "path";
import matter from "gray-matter";
import {
  LEGACY_DRAFT_FALLBACK_SLUGS,
  sortAdminPostRows,
} from "@/lib/admin-only-posts";
import {
  listGithubDirectory,
  readGithubFile,
  readGithubFilePublic,
} from "@/lib/admin-services";
import { buildPublishedFrontmatter } from "../scripts/lib/publish-frontmatter.mjs";
import { isCloudflareWorkersRuntime } from "@/lib/runtime";

const POSTS_DIR = path.join(process.cwd(), "content", "posts");

export type AdminPostRow = {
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
  liveData: boolean;
  /** false = admin-visible draft that must not fill the publish buffer */
  automationBuffer?: boolean;
  /** true = human-written in admin — excluded from scheduler write/publish counts */
  manualOrigin?: boolean;
  /** Publish-queue metadata parsed from frontmatter (used for queue simulation + filters). */
  tags?: string[];
  legacyDraft?: boolean;
  publishAfter?: string | null;
  scheduledPublishDate?: string | null;
  topicId?: string | null;
  topicCluster?: string | null;
  contentAngle?: string | null;
  category?: string | null;
  contentProfile?: string | null;
  /** createdAt, or mtime fallback for drafts missing createdAt (matches listDrafts). */
  queueCreatedAt?: string;
  /** Cover metadata parsed in the same pass — avoids re-reading GitHub per row. */
  coverImage?: string;
  coverImageProvider?: string;
  coverImageAssetId?: string | number;
  coverImageAlt?: string;
  coverImageAltKo?: string;
  coverMetaLoaded?: boolean;
  /** Filled by lib/admin-publish-queue.ts */
  publishQueueRank?: number;
  publishQueueStatus?: "next" | "queued" | "deferred";
  publishQueueNote?: string;
  deferredUntil?: string | null;
  /** Per-post GA4 metrics (admin dashboard only) */
  views7d?: number;
  views28d?: number;
  affiliateClicks7d?: number;
  affiliateClicks28d?: number;
};

function sortAdminRows(rows: AdminPostRow[]): AdminPostRow[] {
  return sortAdminPostRows(rows);
}

function listSlugDirs(): string[] {
  if (!fs.existsSync(POSTS_DIR)) return [];
  return fs
    .readdirSync(POSTS_DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);
}

export function readPostFile(slug: string, locale: "en" | "ko") {
  const filePath = path.join(POSTS_DIR, slug, `${locale}.md`);
  const raw = fs.readFileSync(filePath, "utf8");
  const { data, content } = matter(raw);
  return { data, content: content.trim(), filePath };
}

export function writePostFile(
  slug: string,
  locale: "en" | "ko",
  data: Record<string, unknown>,
  content: string,
) {
  const dir = path.join(POSTS_DIR, slug);
  fs.mkdirSync(dir, { recursive: true });
  const filePath = path.join(dir, `${locale}.md`);
  fs.writeFileSync(filePath, matter.stringify(content, data), "utf8");
  return filePath;
}

function optionalString(value: unknown): string | undefined {
  if (value === null || value === undefined) return undefined;
  const text = String(value).trim();
  return text || undefined;
}

function buildAdminRowFromData(
  slug: string,
  input: {
    enData?: Record<string, unknown>;
    koData?: Record<string, unknown>;
    hasEn: boolean;
    hasKo: boolean;
    createdFallback?: string;
  },
): AdminPostRow {
  const en = input.enData ?? {};
  const ko = input.koData ?? {};
  const primary = input.hasEn ? en : ko;

  const draft = Boolean(primary.draft);
  const automationBuffer =
    typeof primary.automationBuffer === "boolean"
      ? primary.automationBuffer
      : undefined;
  const legacyFlag = primary.legacyDraft;
  const legacyDraft =
    legacyFlag === true ||
    (legacyFlag !== false && LEGACY_DRAFT_FALLBACK_SLUGS.has(slug));
  const manualOrigin =
    primary.manualOrigin === true ||
    primary.writingProvider === "manual" ||
    (typeof primary.manualOrigin === "string" && primary.manualOrigin === "true");

  const tags = Array.isArray(primary.tags)
    ? primary.tags.map((tag) => String(tag))
    : undefined;
  const coverImage = optionalString(primary.coverImage);
  const coverImageProvider = optionalString(primary.coverImageProvider);
  const coverImageAssetId =
    typeof primary.coverImageAssetId === "string" ||
    typeof primary.coverImageAssetId === "number"
      ? primary.coverImageAssetId
      : undefined;

  const createdAt = optionalString(primary.createdAt);
  const updatedAt = optionalString(primary.updatedAt);
  const date = String(primary.date ?? "");
  const queueCreatedAt =
    createdAt ??
    (draft
      ? input.createdFallback
      : date || undefined);

  return {
    slug,
    titleEn: String(en.title ?? ko.title ?? slug),
    titleKo: String(ko.title ?? en.title ?? slug),
    draft,
    date,
    updatedAt,
    publishedAt: optionalString(primary.publishedAt),
    createdAt,
    hasEn: input.hasEn,
    hasKo: input.hasKo,
    liveData: Boolean(primary.liveData),
    automationBuffer,
    manualOrigin: manualOrigin || undefined,
    tags,
    legacyDraft: legacyDraft || undefined,
    publishAfter: optionalString(primary.publishAfter) ?? null,
    scheduledPublishDate: optionalString(primary.scheduledPublishDate) ?? null,
    topicId: optionalString(primary.topicId) ?? null,
    topicCluster: optionalString(primary.topicCluster) ?? null,
    contentAngle: optionalString(primary.contentAngle) ?? null,
    category: optionalString(primary.category) ?? null,
    contentProfile: optionalString(primary.contentProfile) ?? null,
    queueCreatedAt,
    coverImage,
    coverImageProvider,
    coverImageAssetId,
    coverImageAlt: optionalString(primary.coverImageAlt),
    coverImageAltKo: optionalString(primary.coverImageAltKo),
    coverMetaLoaded: true,
  };
}

export function listPostsForAdmin(): AdminPostRow[] {
  const rows: AdminPostRow[] = [];

  for (const slug of listSlugDirs()) {
    const enPath = path.join(POSTS_DIR, slug, "en.md");
    const koPath = path.join(POSTS_DIR, slug, "ko.md");
    const hasEn = fs.existsSync(enPath);
    const hasKo = fs.existsSync(koPath);
    if (!hasEn && !hasKo) continue;

    const enData = hasEn ? readPostFile(slug, "en").data : undefined;
    const koData = hasKo ? readPostFile(slug, "ko").data : undefined;
    let createdFallback: string | undefined;
    try {
      createdFallback = fs.statSync(enPath).mtime.toISOString();
    } catch {
      createdFallback = undefined;
    }

    rows.push(
      buildAdminRowFromData(slug, {
        enData: enData as Record<string, unknown> | undefined,
        koData: koData as Record<string, unknown> | undefined,
        hasEn,
        hasKo,
        createdFallback,
      }),
    );
  }

  return sortAdminRows(rows);
}

async function buildAdminRowFromGithub(slug: string): Promise<AdminPostRow | null> {
  let enData: Record<string, unknown> | undefined;
  let koData: Record<string, unknown> | undefined;

  // Public raw read (no API rate-limit) with authenticated fallback.
  try {
    const { content } = await readGithubFilePublic(`content/posts/${slug}/en.md`);
    enData = matter(content).data as Record<string, unknown>;
  } catch {
    /* locale missing on GitHub */
  }
  try {
    const { content } = await readGithubFilePublic(`content/posts/${slug}/ko.md`);
    koData = matter(content).data as Record<string, unknown>;
  } catch {
    /* locale missing on GitHub */
  }

  if (!enData && !koData) return null;

  return buildAdminRowFromData(slug, {
    enData,
    koData,
    hasEn: Boolean(enData),
    hasKo: Boolean(koData),
    createdFallback: undefined,
  });
}

/** Live GitHub main — avoids stale Vercel bundle after admin delete. */
export async function listPostsForAdminLive(): Promise<AdminPostRow[]> {
  if (usesRemotePostStore() && process.env.GITHUB_TOKEN?.trim()) {
    try {
      const entries = await listGithubDirectory("content/posts");
      const slugs = entries
        .filter((entry) => entry.type === "dir")
        .map((entry) => entry.name ?? entry.path.split("/").pop() ?? "")
        .filter(Boolean);

      // Batch raw reads — fast and does not burn GitHub API rate limit.
      const rows: AdminPostRow[] = [];
      const batchSize = 24;
      for (let i = 0; i < slugs.length; i += batchSize) {
        const batch = slugs.slice(i, i + batchSize);
        const built = await Promise.all(
          batch.map((slug) => buildAdminRowFromGithub(slug)),
        );
        for (const row of built) {
          if (row) rows.push(row);
        }
      }
      return sortAdminRows(rows);
    } catch (error) {
      console.error(
        "Admin live GitHub list failed; using deploy bundle fallback:",
        error instanceof Error ? error.message : error,
      );
      return listPostsForAdmin();
    }
  }

  return listPostsForAdmin();
}

function kstDateString(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

export function publishPostLocally(slug: string) {
  const publishDate = kstDateString();
  const updatedAt = new Date().toISOString();

  for (const locale of ["en", "ko"] as const) {
    const filePath = path.join(POSTS_DIR, slug, `${locale}.md`);
    if (!fs.existsSync(filePath)) continue;

    const { data, content } = readPostFile(slug, locale);
    const next = buildPublishedFrontmatter(data, locale, {
      publishDate,
      updatedAt,
    }) as Record<string, unknown>;
    writePostFile(slug, locale, next, content);
  }
}

export function draftPostLocally(slug: string) {
  const updatedAt = new Date().toISOString();

  for (const locale of ["en", "ko"] as const) {
    const filePath = path.join(POSTS_DIR, slug, `${locale}.md`);
    if (!fs.existsSync(filePath)) continue;

    const { data, content } = readPostFile(slug, locale);
    const next: Record<string, unknown> = {
      ...data,
      draft: true,
      updatedAt,
      createdAt: data.createdAt ?? updatedAt,
    };
    writePostFile(slug, locale, next, content);
  }
}

export function deletePostLocally(slug: string) {
  const dir = path.join(POSTS_DIR, slug);
  if (fs.existsSync(dir)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

export function slugExists(slug: string): boolean {
  return fs.existsSync(path.join(POSTS_DIR, slug));
}

/** Local bundle first, then GitHub — Vercel deploys lag behind admin saves. */
export async function slugExistsAsync(slug: string): Promise<boolean> {
  if (slugExists(slug)) return true;
  if (!(usesRemotePostStore() && process.env.GITHUB_TOKEN?.trim())) return false;
  for (const locale of ["en", "ko"] as const) {
    try {
      await readGithubFile(`content/posts/${slug}/${locale}.md`);
      return true;
    } catch {
      /* try other locale */
    }
  }
  return false;
}

/**
 * Read markdown for admin mutations.
 * On Vercel, GitHub is source of truth — the deploy bundle lags behind publish
 * and may be missing content entirely (Hobby tracing excludes). Prefer GitHub.
 */
export async function readPostFileAsync(
  slug: string,
  locale: "en" | "ko",
): Promise<{ data: Record<string, unknown>; content: string; filePath: string }> {
  const filePath = path.join(POSTS_DIR, slug, `${locale}.md`);

  if (usesRemotePostStore() && process.env.GITHUB_TOKEN?.trim()) {
    try {
      const { content: raw } = await readGithubFile(
        `content/posts/${slug}/${locale}.md`,
      );
      const { data, content } = matter(raw);
      return {
        data: data as Record<string, unknown>,
        content: content.trim(),
        filePath: `github:content/posts/${slug}/${locale}.md`,
      };
    } catch {
      if (fs.existsSync(filePath)) {
        return readPostFile(slug, locale);
      }
      throw new Error(`Post file not found: ${slug}/${locale}.md`);
    }
  }

  if (fs.existsSync(filePath)) {
    return readPostFile(slug, locale);
  }
  throw new Error(`Post file not found: ${filePath}`);
}

export function isServerlessRuntime(): boolean {
  return (
    process.env.VERCEL === "1" ||
    Boolean(process.env.AWS_LAMBDA_FUNCTION_NAME) ||
    process.env.NETLIFY === "true" ||
    // Cloudflare Workers (OpenNext): no writable disk, so GitHub is the store.
    isCloudflareWorkersRuntime()
  );
}

/**
 * Store selection for post reads/mutations.
 *
 * - Serverless hosts (Vercel / Lambda / Netlify / Cloudflare Workers) always use
 *   GitHub (read-only bundle).
 * - #780 VPS (standalone `next start` on Hetzner): disk exists, but the site is
 *   rebuilt from git main on every publish, so admin writes MUST go to GitHub
 *   instead of the release directory. `POST_STORE=github` in /opt/aipick-site/.env
 *   switches this on without any serverless flag (and `POST_STORE=local` forces
 *   local FS for local dev).
 */
export function usesRemotePostStore(): boolean {
  const setting = process.env.POST_STORE?.trim().toLowerCase();
  if (setting === "github") return true;
  if (setting === "local") return false;
  return isServerlessRuntime();
}

export function assertGithubAdminConfigured(): void {
  if (!process.env.GITHUB_TOKEN?.trim()) {
    throw new Error(
      "관리자 쓰기에는 GITHUB_TOKEN 환경변수가 필요합니다. " +
        "GitHub PAT(repo 권한)를 발급해 서버 환경변수(VERCEL 또는 VPS /opt/aipick-site/.env)에 " +
        "GITHUB_TOKEN으로 추가한 뒤 재시작하세요.",
    );
  }
}
