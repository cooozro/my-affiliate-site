import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ArticleLayout } from "@/components/article-layout";
import { JsonLd } from "@/components/json-ld";
import {
  buildBlogPostMetadata,
  buildBlogPostPageJsonLd,
} from "@/lib/guardian";
import type { Locale } from "@/lib/i18n/config";
import { isValidLocale } from "@/lib/i18n/config";
import { getDictionary } from "@/lib/i18n/get-dictionary";
import { localizedPath } from "@/lib/i18n/paths";
import { enrichPost } from "@/lib/enrich-post";
import { getAllStaticBlogParams } from "@/lib/posts";
import { getPostBySlugLive } from "@/lib/posts-live";
import { getArticleBannerProducts } from "@/lib/affiliate-banners";
import { siteConfig } from "@/lib/site";

// ISR: every known post is prerendered at build (generateStaticParams) and
// refreshed at most once every 6 hours on revalidation (was 1h; Cloudflare
// Workers free plan is 10 ms CPU per request) — not once per request. Post
// bodies rarely change and every publish triggers a fresh Vercel deploy.
// Keep in sync with LIVE_POST_REVALIDATE in lib/posts-live.ts (Next needs a literal).
export const revalidate = 21600;

type PageProps = {
  params: Promise<{ locale: string; slug: string }>;
};

// Slugs published after the build (or live GitHub-only commits) still render
// on demand and are then cached like any other ISR page.
export const dynamicParams = true;

export function generateStaticParams() {
  return getAllStaticBlogParams().map(({ locale, slug }) => ({ locale, slug }));
}

export async function generateMetadata({
  params,
}: PageProps): Promise<Metadata> {
  const { locale: localeParam, slug } = await params;
  // Unknown first segment (e.g. /wp-login.php/blog/x bot probes) → 404.
  if (!isValidLocale(localeParam)) notFound();
  const locale: Locale = localeParam;
  const dict = await getDictionary(locale);

  try {
    const post = await getPostBySlugLive(slug, { locale });
    return buildBlogPostMetadata({ locale, slug, post });
  } catch {
    return { title: dict.blog.notFound };
  }
}

export default async function BlogPostPage({ params }: PageProps) {
  const { locale: localeParam, slug } = await params;
  if (!isValidLocale(localeParam)) notFound();
  const locale: Locale = localeParam;

  let post;
  try {
    post = await getPostBySlugLive(slug, { locale });
  } catch {
    notFound();
  }

  try {
    post = await enrichPost(post, locale);
  } catch (error) {
    // Enrichment (FX placeholders etc.) must not hard-404 a published article.
    console.error(
      "enrichPost failed; rendering raw post:",
      slug,
      locale,
      error instanceof Error ? error.message : error,
    );
  }

  const dict = await getDictionary(locale);
  const pageUrl = `${siteConfig.url}${localizedPath(locale, `/blog/${slug}`)}`;

  // #780 좌·우 세로 어필리에이트 배너용 상품(글 태그·topicId·제목 키워드에 맞는 것만).
  // 풀이 없거나 무관하면 빈 배열 — 배너를 렌더하지 않는다.
  let bannerProducts: ReturnType<typeof getArticleBannerProducts> = [];
  try {
    bannerProducts = getArticleBannerProducts({
      slug,
      locale,
      tags: post.tags,
      title: post.title,
      content: post.content,
    });
  } catch (error) {
    console.error(
      "getArticleBannerProducts failed:",
      slug,
      error instanceof Error ? error.message : error,
    );
  }

  let jsonLd;
  try {
    jsonLd = buildBlogPostPageJsonLd({
      locale,
      slug,
      post,
      pageUrl,
      breadcrumbLabels: {
        home: dict.nav.home,
        articles: dict.home.latestPosts,
      },
    });
  } catch (error) {
    console.error(
      "buildBlogPostPageJsonLd failed:",
      slug,
      error instanceof Error ? error.message : error,
    );
  }

  return (
    <>
      {jsonLd ? <JsonLd data={jsonLd} /> : null}
      <ArticleLayout
        post={post}
        locale={locale}
        shareUrl={pageUrl}
        shareLabels={dict.blog.share}
        dateLabels={{
          published: dict.blog.published,
          updated: dict.blog.updated,
        }}
        bannerProducts={bannerProducts}
      />
    </>
  );
}
