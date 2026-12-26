import { NextResponse } from "next/server";
import { isValidLocale, locales } from "@/lib/i18n/config";
import { LIVE_HOME_REVALIDATE, getSearchIndexLive } from "@/lib/posts-live";

// ISR: the homepage search box loads this index lazily on focus/first query.
// It is deliberately separate from the homepage HTML. The payload is built by
// lib/search-text.ts as [slug, keywordBagText] pairs: metadata for both
// locales + the post's own body as a de-duplicated keyword bag, ~0.94 MB for
// 102 posts (it was 3.53 MB with both full bodies, ~78% of Vercel's 4.5 MB
// function response cap). Keep it well under that cap as posts accumulate.
// ISR window 2h (was 30 min; Cloudflare Workers free plan is 10 ms CPU per
// request). Keep in sync with LIVE_HOME_REVALIDATE in lib/posts-live.ts.
export const revalidate = 7200;
export const dynamicParams = false;

type RouteContext = {
  params: Promise<{ locale: string }>;
};

export function generateStaticParams() {
  return locales.map((locale) => ({ locale }));
}

export async function GET(_request: Request, context: RouteContext) {
  const { locale } = await context.params;
  if (!isValidLocale(locale)) {
    return NextResponse.json({ error: "Invalid locale" }, { status: 404 });
  }

  const index = await getSearchIndexLive(locale);
  // Compact [slug, searchText] pairs — matches what HomePostList expects.
  // searchText is a lowercased keyword bag (body keywords + title/description/
  // tags/slug + sibling metadata); the client matches query terms with AND.
  const rows = index.map(({ slug, searchText }) => [slug, searchText]);

  return NextResponse.json(rows, {
    headers: {
      // Browser cache stays short (10 min, same as the RSS feed) so a
      // returning visitor sees new posts quickly; the CDN/edge side follows
      // the ISR window.
      "Cache-Control": `public, max-age=600, s-maxage=${LIVE_HOME_REVALIDATE}, stale-while-revalidate=86400`,
    },
  });
}
