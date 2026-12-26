import { notFound } from "next/navigation";
import { NextResponse } from "next/server";
import { buildRssFeed, type FeedPost } from "@/lib/feed";
import { isValidLocale, locales, type Locale } from "@/lib/i18n/config";
import { getDictionary } from "@/lib/i18n/get-dictionary";
import { getHomePostsLive, getPostBySlugLive } from "@/lib/posts-live";

// ISR: the feed is rebuilt at most once every 6 hours (was 1h; Cloudflare
// Workers free plan is 10 ms CPU per request and the feed loads 30 full posts)
// or on a new deployment — every publish triggers a fresh Vercel deploy —
// instead of regenerating the whole RSS document on every request.
// Keep in sync with LIVE_POST_REVALIDATE in lib/posts-live.ts.
export const revalidate = 21600;
export const dynamicParams = false;

type RouteContext = {
  params: Promise<{ locale: string }>;
};

export function generateStaticParams() {
  return locales.map((locale) => ({ locale }));
}

async function loadFeedPosts(locale: Locale): Promise<FeedPost[]> {
  const metas = await getHomePostsLive(locale);
  const top = metas.slice(0, 30);
  return Promise.all(
    top.map(async (meta) => {
      try {
        const full = await getPostBySlugLive(meta.slug, { locale });
        return { ...meta, content: full.content };
      } catch {
        return meta;
      }
    }),
  );
}

export async function GET(_request: Request, context: RouteContext) {
  const { locale: localeParam } = await context.params;

  if (!isValidLocale(localeParam)) {
    notFound();
  }

  const dict = await getDictionary(localeParam);
  const posts = await loadFeedPosts(localeParam);
  const xml = buildRssFeed(localeParam, dict.meta.siteDescription, posts);

  return new NextResponse(xml, {
    headers: {
      "Content-Type": "application/rss+xml; charset=utf-8",
      "Cache-Control": "public, max-age=600, s-maxage=21600, stale-while-revalidate=86400",
    },
  });
}
