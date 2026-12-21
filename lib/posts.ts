import "server-only";

import fs from "fs";
import path from "path";
import matter from "gray-matter";
import { locales, type Locale } from "@/lib/i18n/config";

const POSTS_DIRECTORY = path.join(process.cwd(), "content", "posts");

export type PostMeta = {
  slug: string;
  title: string;
  description: string;
  date: string;
  updatedAt?: string;
  tags?: string[];
  coverImage?: string;
  coverImageAlt?: string;
  coverImageCredit?: string;
  coverImageProvider?: string;
  coverImageSourceUrl?: string;
  liveData?: boolean;
  draft?: boolean;
  /** Frontmatter noindex / robots — hidden from sitemap, RSS, homepage, related picks. */
  noindex?: boolean;
  publishedAt?: string;
  contentProfile?:
    | "buying-guide"
    | "head-to-head"
    | "scenario-guide"
    | "explainer"
    | "checklist"
    | "editorial";
  /** Human-written in admin manual editor — skip automation chrome like transparency notice. */
  manualOrigin?: boolean;
  writingProvider?: string;
};

export type Post = PostMeta & {
  content: string;
};

export type HomePost = PostMeta & {
  /** Lowercased title, description, tags, body, and sibling locale text for client search. */
  searchText: string;
};

function stripMarkdownForSearch(markdown: string): string {
  return markdown
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`[^`]*`/g, " ")
    .replace(/!\[[^\]]*]\([^)]*\)/g, " ")
    .replace(/\[([^\]]*)]\([^)]*\)/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/[*_~>|]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function buildSearchText(post: Post, sibling?: Post): string {
  const chunks: string[] = [
    post.title,
    post.description,
    ...(post.tags ?? []),
    stripMarkdownForSearch(post.content),
    post.slug.replace(/-/g, " "),
  ];

  if (sibling) {
    chunks.push(
      sibling.title,
      sibling.description,
      ...(sibling.tags ?? []),
      stripMarkdownForSearch(sibling.content),
    );
  }

  return chunks.filter(Boolean).join(" ").toLowerCase();
}

function ensurePostsDirectory(): boolean {
  return fs.existsSync(POSTS_DIRECTORY);
}

function getPostFilePath(slug: string, locale: Locale): string {
  return path.join(POSTS_DIRECTORY, slug, `${locale}.md`);
}

function parsePostFile(slug: string, locale: Locale): Post {
  const filePath = getPostFilePath(slug, locale);

  if (!fs.existsSync(filePath)) {
    throw new Error(`Post file not found: ${filePath}`);
  }

  const raw = fs.readFileSync(filePath, "utf8");
  const { data, content } = matter(raw);

  return {
    slug,
    title: String(data.title ?? slug),
    description: String(data.description ?? ""),
    date: String(data.date ?? new Date().toISOString().slice(0, 10)),
    updatedAt: data.updatedAt ? String(data.updatedAt) : undefined,
    tags: Array.isArray(data.tags) ? data.tags.map(String) : undefined,
    coverImage: data.coverImage ? String(data.coverImage) : undefined,
    coverImageAlt: data.coverImageAlt ? String(data.coverImageAlt) : undefined,
    coverImageCredit: data.coverImageCredit
      ? String(data.coverImageCredit)
      : undefined,
    coverImageProvider: data.coverImageProvider
      ? String(data.coverImageProvider)
      : undefined,
    coverImageSourceUrl: data.coverImageSourceUrl
      ? String(data.coverImageSourceUrl)
      : undefined,
    liveData: Boolean(data.liveData),
    draft: Boolean(data.draft),
    noindex: isNoindexFrontmatter(data),
    publishedAt: data.publishedAt ? String(data.publishedAt) : undefined,
    contentProfile: data.contentProfile
      ? (String(data.contentProfile) as Post["contentProfile"])
      : undefined,
    manualOrigin:
      data.manualOrigin === true ||
      data.manualOrigin === "true" ||
      data.writingProvider === "manual",
    writingProvider: data.writingProvider
      ? String(data.writingProvider)
      : undefined,
    content: content.trim(),
  };
}

/** True when post must not appear in public lists / sitemap (AdSense quality quarantine). */
export function isNoindexFrontmatter(data: Record<string, unknown>): boolean {
  if (data.noindex === true || data.noindex === "true") return true;
  const robots = String(data.robots ?? "").toLowerCase();
  return /\bnoindex\b/.test(robots);
}

export function isPublicListPost(meta: Pick<PostMeta, "draft" | "noindex">): boolean {
  return !meta.draft && !meta.noindex;
}

function getAllSlugDirs(): string[] {
  // On Vercel Hobby we exclude content/ from function tracing; GitHub live reads
  // cover public routes. Missing FS must not throw (breaks metadata/hreflang).
  if (!ensurePostsDirectory()) return [];

  return fs
    .readdirSync(POSTS_DIRECTORY, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);
}

export function getPostSlugs(
  locale: Locale,
  options?: { includeDrafts?: boolean },
): string[] {
  const includeDrafts = options?.includeDrafts ?? false;

  return getAllSlugDirs().filter((slug) => {
    const filePath = getPostFilePath(slug, locale);
    if (!fs.existsSync(filePath)) {
      return false;
    }

    if (includeDrafts) {
      return true;
    }

    return !parsePostFile(slug, locale).draft;
  });
}

/** Homepage / list sort key — publication time only (never updatedAt). */
export function postPublishedIso(meta: PostMeta): string {
  return meta.publishedAt ?? meta.date;
}

function postSortTime(meta: PostMeta): number {
  const t = new Date(postPublishedIso(meta)).getTime();
  return Number.isNaN(t) ? 0 : t;
}

export function getAllPosts(
  locale: Locale,
  options?: { includeDrafts?: boolean; includeNoindex?: boolean },
): PostMeta[] {
  return getPostSlugs(locale, options)
    .map((slug) => {
      const { content: _content, ...meta } = parsePostFile(slug, locale);
      return meta;
    })
    .filter((meta) => options?.includeNoindex || isPublicListPost(meta))
    .sort((a, b) => {
      const diff = postSortTime(b) - postSortTime(a);
      if (diff !== 0) return diff;
      return b.slug.localeCompare(a.slug);
    });
}

export function getHomePosts(
  locale: Locale,
  options?: { includeDrafts?: boolean; includeNoindex?: boolean },
): HomePost[] {
  const otherLocale: Locale = locale === "en" ? "ko" : "en";

  return getPostSlugs(locale, options)
    .map((slug) => {
      const post = parsePostFile(slug, locale);
      const siblingPath = getPostFilePath(slug, otherLocale);
      const sibling = fs.existsSync(siblingPath)
        ? parsePostFile(slug, otherLocale)
        : undefined;
      const { content: _content, ...meta } = post;

      return {
        ...meta,
        searchText: buildSearchText(post, sibling),
      };
    })
    .filter((meta) => options?.includeNoindex || isPublicListPost(meta))
    .sort((a, b) => {
      const diff = postSortTime(b) - postSortTime(a);
      if (diff !== 0) return diff;
      return b.slug.localeCompare(a.slug);
    });
}

export function getPostBySlug(
  slug: string,
  options?: { includeDrafts?: boolean; locale?: Locale },
): Post {
  const locale = options?.locale ?? "en";
  const post = parsePostFile(slug, locale);

  if (post.draft && !options?.includeDrafts) {
    throw new Error(`Draft post is not publicly accessible: ${slug}`);
  }

  return post;
}

export function getAllStaticBlogParams(): { locale: Locale; slug: string }[] {
  return locales.flatMap((locale) =>
    getPostSlugs(locale).map((slug) => ({ locale, slug })),
  );
}
