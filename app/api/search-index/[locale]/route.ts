import { NextResponse } from "next/server";
import { isValidLocale, locales } from "@/lib/i18n/config";
import { LIVE_HOME_REVALIDATE, getSearchIndexLive } from "@/lib/posts-live";

// ISR: the homepage search box loads this index lazily on focus/first query.
// It is deliberately separate from the homepage HTML — the index is ~2.4 MB
// (larger than Vercel's 2 MB Data Cache item limit) and used to inflate every
// homepage response to ~4 MB.
export const revalidate = 1800;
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
  const rows = index.map(({ slug, searchText }) => [slug, searchText]);

  return NextResponse.json(rows, {
    headers: {
      "Cache-Control": `public, max-age=${LIVE_HOME_REVALIDATE}, s-maxage=${LIVE_HOME_REVALIDATE}, stale-while-revalidate=86400`,
    },
  });
}
