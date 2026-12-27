import { notFound } from "next/navigation";
import { NextResponse } from "next/server";
import { buildRssFeed, type FeedPost } from "@/lib/feed";
import { isValidLocale, locales, type Locale } from "@/lib/i18n/config";
import { getDictionary } from "@/lib/i18n/get-dictionary";
import { getHomePostsLive, getPostBySlugLive } from "@/lib/posts-live";

// SSG only (#780 VPS 전환, 2026-12-27): the RSS document (30 full posts) is
// generated once at build as a static response — no ISR revalidation, no
// per-request render. New posts appear in the feed after the next rebuild
// (VPS: aipick-autodeploy.timer rebuilds on content/posts commits).
export const dynamic = "force-static";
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
