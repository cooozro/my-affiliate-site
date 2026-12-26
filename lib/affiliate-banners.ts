import "server-only";

import fs from "fs";
import path from "path";
import matter from "gray-matter";
import {
  compactBannerProduct,
  extractAffiliateUrlsFromMarkdown,
  pickBannerProducts,
  postKeywords,
} from "@/scripts/lib/affiliate-banner-pool.mjs";

/**
 * #780 좌·우 세로 배너 — 서버(빌드) 쪽 상품 선택.
 *
 * - 풀 파일: `public/data/affiliate-banner-pool.json` (빌드 시 정적 자산으로도 서빙된다).
 *   생성: `npm run affiliate:banner-pool` (scripts/automation/build-banner-pool.mjs).
 * - 키워드 = 글의 태그·topicId·제목 토큰. 본문에 이미 있는 제품 링크는 1순위에서 제외한다.
 * - 풀이 없거나 키워드가 하나도 맞지 않으면 빈 배열 → 배너를 렌더하지 않는다(fail-closed).
 */

export type BannerProduct = {
  id: string;
  provider: "coupang" | "aliexpress" | "toss";
  name: string;
  url: string;
  image: string | null;
  priceText: string | null;
  disclosure?: string | null;
};

type BannerPoolEntry = BannerProduct & {
  locale: "ko" | "en";
  keywords: string[];
  sourceSlug?: string;
  sourceSlugs?: string[];
};

type BannerPool = { schema: string; entries: BannerPoolEntry[] };

const POOL_PATH = path.join(process.cwd(), "public", "data", "affiliate-banner-pool.json");
const POSTS_DIR = path.join(process.cwd(), "content", "posts");

/** 글 프론트매터의 topicId — 페이지 타입(PostMeta)에 없어서 빌드 때 파일에서 읽는다. */
function readTopicId(slug: string, locale: string): string {
  try {
    const filePath = path.join(POSTS_DIR, slug, `${locale}.md`);
    if (!fs.existsSync(filePath)) return "";
    const { data } = matter(fs.readFileSync(filePath, "utf8"));
    return String(data.topicId ?? "").trim();
  } catch {
    return "";
  }
}

let cachedPool: BannerPool | null = null;

function loadBannerPool(): BannerPool {
  if (cachedPool) return cachedPool;
  try {
    if (fs.existsSync(POOL_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(POOL_PATH, "utf8")) as BannerPool;
      if (parsed && Array.isArray(parsed.entries)) {
        cachedPool = parsed;
        return cachedPool;
      }
    }
  } catch (error) {
    console.error(
      "affiliate banner pool read failed:",
      error instanceof Error ? error.message : error,
    );
  }
  cachedPool = { schema: "aipick.banner_pool/1", entries: [] };
  return cachedPool;
}

export function getArticleBannerProducts(input: {
  slug: string;
  locale: string;
  tags?: string[] | null;
  topicId?: string | null;
  title?: string | null;
  content?: string | null;
}): BannerProduct[] {
  const pool = loadBannerPool();
  if (pool.entries.length === 0) return [];
  const locale = String(input.locale).toLowerCase() === "en" ? "en" : "ko";
  const keywords = postKeywords({
    tags: input.tags ?? [],
    topicId: input.topicId ?? readTopicId(input.slug, locale),
    title: input.title ?? "",
  });
  if (keywords.length === 0) return [];
  const excludeUrls = extractAffiliateUrlsFromMarkdown(input.content ?? "");
  const picked = pickBannerProducts(pool, {
    locale,
    keywords,
    limit: 4,
    excludeUrls,
  }) as BannerPoolEntry[];
  return picked.map((entry) => compactBannerProduct(entry) as BannerProduct);
}
