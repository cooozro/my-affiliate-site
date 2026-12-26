/**
 * Public post reads that prefer GitHub on Vercel.
 * Deploy bundles lag behind admin publish commits (and content-only builds
 * may be skipped), so homepage / blog must not rely only on the FS snapshot.
 *
 * Caching model (Vercel Fluid Active CPU):
 * - Homepage metadata, single posts and the search index are read through
 *   `unstable_cache` (Data Cache) and rendered by ISR pages / route handlers,
 *   so a request no longer re-runs GitHub reads + markdown parsing.
 * - The homepage text index is kept OUT of the page props: with full bodies
 *   it was ~2.4 MB and inflated every homepage HTML response to ~4 MB. It is
 *   served from its own ISR endpoint (/api/search-index/[locale]), loaded
 *   lazily by the search box, and built as a compact keyword bag
 *   (lib/search-text.ts) to stay far below Vercel's 4.5 MB response cap.
 */
import "server-only";

import matter from "gray-matter";
import { unstable_cache } from "next/cache";
import type { Locale } from "@/lib/i18n/config";
import {
  listGithubDirectory,
  listGithubDirectoryCached,
  readGithubFilePublic,
} from "@/lib/admin-services";
import {
  getHomePosts,
  getPostBySlug,
  isNoindexFrontmatter,
  isPublicListPost,
  postPublishedIso,
  type Post,
  type PostMeta,
} from "@/lib/posts";
import { usesRemotePostStore } from "@/lib/posts-admin";
import { buildSearchText } from "@/lib/search-text";

export const AIPICK_POSTS_CACHE_TAG = "aipick-posts";

/**
 * Revalidation windows (seconds) for live GitHub data behind ISR pages.
 *
 * Sized for the 0-cost Cloudflare Workers free plan (10 ms CPU/request):
 * - home + search index 2h (was 30 min) — cheap for readers, 4x fewer full
 *   re-renders of the ~100-post list / keyword index;
 * - post pages + RSS feed 6h (was 1h) — article bodies rarely change and any
 *   publish-slot publish triggers a fresh Vercel deploy (VERCEL_DEPLOY_HOOK),
 *   so a new post still appears immediately on Vercel. On Cloudflare a new
 *   post page misses the cache and renders on demand on its first request, and
 *   the home/index/feed refresh within these windows.
 * Keep the page `export const revalidate` literals in sync with these values.
 */
export const LIVE_HOME_REVALIDATE = 7200;
export const LIVE_POST_REVALIDATE = 21600;

/** Homepage list item — metadata only (the full-text index is separate). */
export type HomePostListItem = PostMeta;

export type SearchIndexEntry = {
  slug: string;
  searchText: string;
};

function postFromMarkdown(slug: string, raw: string): Post {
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
    noindex: isNoindexFrontmatter(data as Record<string, unknown>),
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

function sortByPublished(a: PostMeta, b: PostMeta) {
  const ta = new Date(postPublishedIso(a)).getTime();
  const tb = new Date(postPublishedIso(b)).getTime();
  const diff = (Number.isNaN(tb) ? 0 : tb) - (Number.isNaN(ta) ? 0 : ta);
  if (diff !== 0) return diff;
  return b.slug.localeCompare(a.slug);
}

async function readGithubPost(
  slug: string,
  locale: Locale,
  options?: { revalidate?: number },
): Promise<Post | null> {
  try {
    const { content } = await readGithubFilePublic(
      `content/posts/${slug}/${locale}.md`,
      options,
    );
    return postFromMarkdown(slug, content);
  } catch {
    return null;
  }
}

async function listGithubPostSlugs(options?: {
  revalidate?: number;
}): Promise<string[]> {
  const entries =
    options?.revalidate !== undefined
      ? await listGithubDirectoryCached("content/posts", {
          revalidate: options.revalidate,
        })
      : await listGithubDirectory("content/posts");
  return entries
    .filter((entry) => entry.type === "dir")
    .map((entry) => entry.name ?? entry.path.split("/").pop() ?? "")
    .filter(Boolean);
}

async function loadHomePostsFromGithub(
  locale: Locale,
): Promise<HomePostListItem[]> {
  // Cached fetches (never no-store): these run inside ISR revalidation.
  const options = { revalidate: LIVE_HOME_REVALIDATE };
  const slugs = await listGithubPostSlugs(options);
  const rows: HomePostListItem[] = [];
  const batchSize = 8;

  for (let i = 0; i < slugs.length; i += batchSize) {
    const batch = slugs.slice(i, i + batchSize);
    const built = await Promise.all(
      batch.map(async (slug) => {
        const post = await readGithubPost(slug, locale, options);
        if (!post || !isPublicListPost(post)) return null;
        const { content: _c, ...meta } = post;
        return meta;
      }),
    );
    for (const row of built) {
      if (row) rows.push(row);
    }
  }

  return rows.sort(sortByPublished);
}

async function loadSearchIndexFromGithub(
  locale: Locale,
): Promise<SearchIndexEntry[]> {
  const otherLocale: Locale = locale === "en" ? "ko" : "en";
  // Cached fetches (not no-store): this loader runs inside an ISR route
  // handler; the individual markdown files are cached and the route's ISR
  // response holds the assembled (compact, <1 MB) index.
  const options = { revalidate: LIVE_HOME_REVALIDATE };
  const slugs = await listGithubPostSlugs(options);
  const rows: SearchIndexEntry[] = [];
  const batchSize = 8;

  for (let i = 0; i < slugs.length; i += batchSize) {
    const batch = slugs.slice(i, i + batchSize);
    const built = await Promise.all(
      batch.map(async (slug) => {
        const post = await readGithubPost(slug, locale, options);
        if (!post || !isPublicListPost(post)) return null;
        const sibling = await readGithubPost(slug, otherLocale, options);
        return { slug, searchText: buildSearchText(post, sibling ?? undefined) };
      }),
    );
    for (const row of built) {
      if (row) rows.push(row);
    }
  }

  return rows;
}

const cachedHomePosts = unstable_cache(
  async (locale: Locale) => loadHomePostsFromGithub(locale),
  ["aipick-home-posts-github"],
  { revalidate: LIVE_HOME_REVALIDATE, tags: [AIPICK_POSTS_CACHE_TAG] },
);

const cachedGithubPost = unstable_cache(
  async (slug: string, locale: Locale) => {
    const post = await readGithubPost(slug, locale, {
      revalidate: LIVE_POST_REVALIDATE,
    });
    // Throw on a miss so misses are never stored: a cached null (API blip /
    // rate limit / prior draft) caused intermittent /en/blog/* 404s while the
    // homepage card still rendered.
    if (!post) throw new Error(`GitHub post missing: ${slug}/${locale}`);
    return post;
  },
  ["aipick-post-github"],
  { revalidate: LIVE_POST_REVALIDATE, tags: [AIPICK_POSTS_CACHE_TAG] },
);

function canUseGithubListing(): boolean {
  return usesRemotePostStore() && Boolean(process.env.GITHUB_TOKEN?.trim());
}

function canUseGithubPublic(): boolean {
  // Public raw.githubusercontent.com works without a token for public repos.
  return usesRemotePostStore();
}

/** Homepage list — GitHub first on Vercel, FS fallback. Metadata only. */
export async function getHomePostsLive(locale: Locale): Promise<HomePostListItem[]> {
  if (canUseGithubListing()) {
    try {
      return await cachedHomePosts(locale);
    } catch (error) {
      console.error(
        "getHomePostsLive GitHub failed; using deploy bundle:",
        error instanceof Error ? error.message : error,
      );
    }
  }
  return getHomePosts(locale).map(({ searchText: _searchText, ...meta }) => meta);
}

/** Full-text search index for the homepage search box (served by /api/search-index). */
export async function getSearchIndexLive(locale: Locale): Promise<SearchIndexEntry[]> {
  if (canUseGithubListing()) {
    try {
      // Not wrapped in unstable_cache: the assembled index is cached as the
      // ISR route response instead (compact keyword bag, now < 1 MB; it was
      // > 2 MB, over the Data Cache item limit, before the slim index). This
      // loader uses per-file cached fetches so the route stays statically
      // renderable.
      return await loadSearchIndexFromGithub(locale);
    } catch (error) {
      console.error(
        "getSearchIndexLive GitHub failed; using deploy bundle:",
        error instanceof Error ? error.message : error,
      );
    }
  }
  return getHomePosts(locale).map(({ slug, searchText }) => ({ slug, searchText }));
}

/** Public blog post — GitHub first on Vercel so newly published slugs resolve. */
export async function getPostBySlugLive(
  slug: string,
  options?: { includeDrafts?: boolean; locale?: Locale },
): Promise<Post> {
  const locale = options?.locale ?? "en";
  const includeDrafts = options?.includeDrafts ?? false;

  if (canUseGithubPublic()) {
    try {
      // Admin draft previews must always read fresh; public reads are cached.
      const remote = includeDrafts
        ? await readGithubPost(slug, locale)
        : await cachedGithubPost(slug, locale);
      if (remote && (includeDrafts || !remote.draft)) {
        return remote;
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!message.startsWith("GitHub post missing")) {
        console.error(
          "getPostBySlugLive GitHub failed; using deploy bundle:",
          message,
        );
      }
    }
  }

  try {
    return getPostBySlug(slug, { locale, includeDrafts });
  } catch (error) {
    // After Hobby tracing excludes content/, FS fallback is often empty.
    throw new Error(
      `Post not found: ${slug}/${locale} (${error instanceof Error ? error.message : "no source"})`,
    );
  }
}
