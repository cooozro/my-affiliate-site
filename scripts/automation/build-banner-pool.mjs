#!/usr/bin/env node
/**
 * #780 좌·우 세로 배너 링크 풀 생성기.
 *
 * - 발행 글(content/posts, draft:false·noindex 아님)에 이미 들어 있는 공식 제휴 카드
 *   (쿠팡 파트너스·알리익스프레스)를 키워드와 함께 뽑는다.
 * - `data/affiliate/banner-manual.json` 의 수동 엔트리(토스쉐어링크 shortUrl 등)를 병합한다.
 * - 결과 → `public/data/affiliate-banner-pool.json` (정적 서빙 + 빌드 시 서버 읽기).
 *
 * 사용: node scripts/automation/build-banner-pool.mjs [--check]
 *   --check  : 파일이 최신이면 exit 0, 달라졌으면 exit 1 (CI 검증용)
 *
 * 새 API 호출·키는 필요 없다. 링크 풀에 들어가는 링크·이미지는 모두 이미 글에 있던
 * 공식 호스트(link.coupang.com / s.click.aliexpress.com / 공식 CDN)뿐이다.
 */

import fs from "fs";
import path from "path";
import matter from "gray-matter";
import {
  BANNER_MANUAL_SCHEMA,
  BANNER_POOL_SCHEMA,
  buildBannerPool,
  mergeBannerPools,
  normalizeManualEntries,
} from "../lib/affiliate-banner-pool.mjs";

const ROOT = process.cwd();
const POSTS_DIR = path.join(ROOT, "content", "posts");
const MANUAL_PATH = path.join(ROOT, "data", "affiliate", "banner-manual.json");
const OUT_PATH = path.join(ROOT, "public", "data", "affiliate-banner-pool.json");
const LOCALES = ["ko", "en"];

function listSlugDirs() {
  if (!fs.existsSync(POSTS_DIR)) return [];
  return fs
    .readdirSync(POSTS_DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
}

function loadPosts() {
  const docs = [];
  for (const slug of listSlugDirs()) {
    for (const locale of LOCALES) {
      const filePath = path.join(POSTS_DIR, slug, `${locale}.md`);
      if (!fs.existsSync(filePath)) continue;
      const raw = fs.readFileSync(filePath, "utf8");
      const { data, content } = matter(raw);
      docs.push({ slug, locale, markdown: content, frontmatter: data });
    }
  }
  return docs;
}

function loadManual() {
  if (!fs.existsSync(MANUAL_PATH)) return { schema: BANNER_MANUAL_SCHEMA, entries: [] };
  const parsed = JSON.parse(fs.readFileSync(MANUAL_PATH, "utf8"));
  return { schema: BANNER_MANUAL_SCHEMA, ...parsed };
}

export function buildOutput() {
  const docs = loadPosts();
  const generated = buildBannerPool(docs, { generatedAt: new Date().toISOString() });
  const manual = loadManual();
  const manualEntries = LOCALES.flatMap((locale) =>
    normalizeManualEntries(manual, { locale }).filter((e) => e.locale === locale),
  );
  const pool = mergeBannerPools(generated, { entries: manualEntries });
  pool.schema = BANNER_POOL_SCHEMA;
  return { pool, docs: docs.length };
}

function stableForCheck(pool) {
  // generatedAt 은 --check 비교에서 제외한다.
  const { generatedAt: _ignored, ...rest } = pool;
  return JSON.stringify(rest);
}

const isCheck = process.argv.includes("--check");
const dryRun = process.argv.includes("--dry");

const { pool, docs } = buildOutput();
const serialized = `${JSON.stringify(pool, null, 2)}\n`;

if (isCheck) {
  if (!fs.existsSync(OUT_PATH)) {
    console.error("banner pool output missing:", path.relative(ROOT, OUT_PATH));
    process.exit(1);
  }
  const current = JSON.parse(fs.readFileSync(OUT_PATH, "utf8"));
  if (stableForCheck(current) !== stableForCheck(pool)) {
    console.error("banner pool is stale — run: npm run affiliate:banner-pool");
    process.exit(1);
  }
  console.log("banner pool is up to date:", pool.entries.length, "entries");
  process.exit(0);
}

const byProvider = {};
const byLocale = {};
for (const e of pool.entries) {
  byProvider[e.provider] = (byProvider[e.provider] ?? 0) + 1;
  byLocale[e.locale] = (byLocale[e.locale] ?? 0) + 1;
}

if (dryRun) {
  console.log(
    JSON.stringify(
      { docs, entries: pool.entries.length, byProvider, byLocale, sample: pool.entries.slice(0, 3) },
      null,
      2,
    ),
  );
  process.exit(0);
}

fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true });
fs.writeFileSync(OUT_PATH, serialized);
console.log(
  `banner pool written: ${path.relative(ROOT, OUT_PATH)} — ${pool.entries.length} entries ` +
    `(${JSON.stringify(byProvider)} · ${JSON.stringify(byLocale)}) from ${docs} locale files`,
);
