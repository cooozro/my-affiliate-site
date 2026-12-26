import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { HomeHero } from "@/components/home-hero";
import { HomePostList } from "@/components/home-post-list";
import { CONTENT_SHELL } from "@/lib/layout";
import {
  isValidLocale,
  locales,
  ogLocales,
  type Locale,
} from "@/lib/i18n/config";
import { getDictionary } from "@/lib/i18n/get-dictionary";
import { localizedPath } from "@/lib/i18n/paths";
import { getHomePostsLive } from "@/lib/posts-live";
import { siteConfig } from "@/lib/site";

type PageProps = {
  params: Promise<{ locale: string }>;
};

// ISR: prerendered at build and refreshed at most every 2 hours (was 30 min;
// Cloudflare Workers free plan is 10 ms CPU per request, and the home HTML is
// the heaviest ISR render). Page views and crawler hits are served from cache
// instead of running a Function (Fluid Active CPU). New publishes still go
// live immediately on Vercel via the deploy they trigger; on Cloudflare a new
// post appears on the home list within this window.
// Keep in sync with LIVE_HOME_REVALIDATE in lib/posts-live.ts (Next needs a literal).
export const revalidate = 7200;

export async function generateMetadata({
  params,
}: PageProps): Promise<Metadata> {
  const { locale: localeParam } = await params;
  // Any single-segment path (e.g. /wp-login.php bot probes) lands here as an
  // "invalid locale". 404 it up front instead of crashing in getDictionary.
  if (!isValidLocale(localeParam)) notFound();
  const locale: Locale = localeParam;
  const dict = await getDictionary(locale);

  return {
    title: dict.home.title,
    description: dict.meta.siteDescription,
    openGraph: {
      title: siteConfig.name,
      description: dict.meta.siteDescription,
      url: `${siteConfig.url}${localizedPath(locale)}`,
      locale: ogLocales[locale],
    },
    alternates: {
      canonical: `${siteConfig.url}${localizedPath(locale)}`,
      languages: Object.fromEntries(
        locales.map((l) => [l, `${siteConfig.url}${localizedPath(l)}`]),
      ),
    },
  };
}

export default async function HomePage({ params }: PageProps) {
  const { locale: localeParam } = await params;
  if (!isValidLocale(localeParam)) notFound();
  const locale: Locale = localeParam;
  const dict = await getDictionary(locale);
  const posts = await getHomePostsLive(locale);

  return (
    <>
      <HomeHero description={dict.meta.siteDescription} />

      <div className={`pb-12 pt-2 ${CONTENT_SHELL}`}>
        <section aria-labelledby="latest-posts-heading">
          {posts.length === 0 ? (
            <>
              <h2
                id="latest-posts-heading"
                className="mb-6 font-sans text-sm font-semibold uppercase tracking-wider text-muted-foreground"
              >
                {dict.home.latestPosts} (0)
              </h2>
              <p className="rounded-xl border border-dashed border-border bg-muted/40 p-8 text-center font-sans text-sm text-muted-foreground">
                {dict.home.noPosts}
                <br />
                <code className="mt-2 inline-block rounded bg-muted px-2 py-1 text-xs">
                  content/posts/*.md
                </code>
                <br />
                <span className="mt-2 inline-block">{dict.home.noPostsHint}</span>
              </p>
            </>
          ) : (
            <HomePostList posts={posts} locale={locale} labels={dict.home} />
          )}
        </section>
      </div>
    </>
  );
}
