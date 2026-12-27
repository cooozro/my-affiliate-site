import { NextResponse } from "next/server";
import { isValidLocale, locales } from "@/lib/i18n/config";
import { LIVE_HOME_REVALIDATE, getSearchIndexLive } from "@/lib/posts-live";

// SSG only (#780 VPS 전환, 2026-12-27): the homepage search box loads this
// index lazily on focus/first query. It is deliberately separate from the
// homepage HTML. The payload is built by lib/search-text.ts as
// [slug, keywordBagText] pairs: metadata for both locales + the post's own
// body as a de-duplicated keyword bag, ~0.94 MB for 102 posts.
// Generated once at build as a static JSON response — no ISR revalidation and
// no per-request render; new posts enter the index on the next rebuild.
export const dynamic = "force-static";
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
