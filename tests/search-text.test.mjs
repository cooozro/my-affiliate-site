/**
 * Checks for the compact search index (lib/search-text.ts, 2026-12-26):
 *  - /api/search-index/[locale] was 3.53 MB for 102 posts (both locales' full
 *    bodies, ~78% of Vercel's 4.5 MB function response cap). The index is now
 *    a keyword bag per post: metadata for both locales + own body words once
 *    (substring-redundant words dropped, sibling body excluded).
 *  - Every body keyword of the post must still be findable by substring
 *    search, and the whole payload must stay far under the old size.
 *
 * Run: node --experimental-strip-types tests/search-text.test.mjs
 * (Node >= 22.6; on Node >= 22.18 the flag can be omitted.)
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import matter from "gray-matter";
import { buildSearchText, bodyKeywordBag, bodySearchTokens } from "../lib/search-text.ts";

let checks = 0;
const ok = (cond, msg) => {
  assert.ok(cond, msg);
  checks += 1;
};

// 1. Synthetic post: markdown/HTML/URL/placeholders stripped, keywords kept.
{
  const post = {
    slug: "demo-post",
    title: "데모 제목",
    description: "짧은 설명",
    tags: ["액션캠"],
    content: [
      "# 첫 소제목",
      "",
      "도입부에 **로봇청소기**가 있습니다. [링크 문구](https://example.com/foo)를 봅니다.",
      "",
      '<p><a href="https://link.coupang.com/a/abc123" target="_blank" rel="sponsored"><strong>쿠팡에서 보기</strong></a></p>',
      "",
      "```js",
      "const secretCodeSnippet = 1;",
      "```",
      "",
      "본문 뒤쪽에는 흔치않은키워드 와 흔치않은키워드 가 또 나옵니다. {{krw:29.99}} ₩1,250,000",
    ].join("\n"),
  };
  const sibling = {
    slug: "demo-post",
    title: "Demo Title",
    description: "Short description",
    tags: ["action-cam"],
    content: "The sibling body mentions dishwasher and OLED television only here.",
  };
  const text = buildSearchText(post, sibling);

  ok(text === text.toLowerCase(), "search text is lowercased");
  ok(text.includes("도입부에"), "own body keyword from the start");
  ok(text.includes("본문"), "own body keyword from the end");
  ok(text.includes("로봇청소기"), "bold markdown keyword kept");
  ok(text.includes("링크 문구"), "markdown link text kept");
  ok(!text.includes("example.com"), "markdown link URL dropped");
  ok(text.includes("쿠팡에서"), "HTML anchor text kept");
  ok(!text.includes("coupang.com"), "HTML anchor URL dropped");
  ok(!text.includes("secretcodesnippet"), "fenced code block dropped");
  ok(!text.includes("{{krw"), "template placeholder dropped");
  ok(text.includes("1,250,000"), "price digits kept");
  ok(text.includes("흔치않은키워드"), "keyword from the tail kept");
  ok(
    text.split("흔치않은키워드").length - 1 === 1,
    "repeated body word appears once in the bag",
  );
  ok(text.includes("action") && text.includes("action-cam"), "sibling title/tags kept");
  ok(!text.includes("dishwasher"), "sibling body excluded");
  ok(!text.includes("oled"), "sibling body excluded (OLED)");
  ok(text.includes("액션캠") && text.includes("action-cam"), "own + sibling tags kept");
  checks += 4;
}

// 2. Body keyword bag keeps every word findable by substring search.
{
  const bag = bodyKeywordBag("로봇청소기 청소기 로봇청소기 가격 필터교체 필터교체 필터,");
  // "청소기" is a substring of "로봇청소기" -> dropped as a word, still found.
  ok(bag.split(" ").includes("로봇청소기"), "longest word kept");
  ok(!bag.split(" ").includes("청소기"), "substring word dropped");
  ok(bag.includes("청소기"), "dropped word still matches inside the longer one");
  ok(!bag.split(" ").includes("필터"), "필터 dropped because 필터교체 holds it");
  ok(bag.includes("필터"), "dropped 필터 still matches");
  ok(bag.split(" ").includes("필터교체"), "longer word kept");
  ok(bag.split(" ").includes("가격"), "unrelated word kept");
  ok(bag === "로봇청소기 가격 필터교체", `bag order/contents: ${bag}`);
  ok(
    bodySearchTokens("**굵게** [링크](https://x.test/a) `<code>`").join(" ") === "굵게 링크",
    "bodySearchTokens strips markdown/link/code",
  );
  checks += 1;
}

// 3. Real content: payload shrinks, every public post stays, every body word
//    is still findable (single-word search unchanged).
{
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const dir = path.join(root, "content", "posts");
  const read = (slug, locale) => {
    const file = path.join(dir, slug, `${locale}.md`);
    if (!fs.existsSync(file)) return null;
    const { data, content } = matter(fs.readFileSync(file, "utf8"));
    const noindex =
      data.noindex === true ||
      data.noindex === "true" ||
      /\bnoindex\b/.test(String(data.robots ?? "").toLowerCase());
    return {
      slug,
      title: String(data.title ?? slug),
      description: String(data.description ?? ""),
      tags: Array.isArray(data.tags) ? data.tags.map(String) : undefined,
      draft: Boolean(data.draft),
      noindex,
      content: content.trim(),
    };
  };
  const legacyFull = (post, sibling) =>
    [
      post.title,
      post.description,
      ...(post.tags ?? []),
      post.content,
      post.slug.replace(/-/g, " "),
      ...(sibling
        ? [sibling.title, sibling.description, ...(sibling.tags ?? []), sibling.content]
        : []),
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();

  const slugs = fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  const buildLocale = (locale) => {
    const other = locale === "en" ? "ko" : "en";
    const slimRows = [];
    const legacyRows = [];
    for (const slug of slugs) {
      const post = read(slug, locale);
      if (!post || post.draft || post.noindex) continue;
      const sibling = read(slug, other) ?? undefined;
      slimRows.push([slug, buildSearchText(post, sibling)]);
      legacyRows.push([slug, legacyFull(post, sibling)]);
    }
    return { slimRows, legacyRows };
  };

  for (const locale of ["ko", "en"]) {
    const { slimRows, legacyRows } = buildLocale(locale);
    const posts = slimRows.length;
    ok(posts >= 100, `expected >= 100 public ${locale} posts, got ${posts}`);
    ok(
      slimRows.length === legacyRows.length,
      `${locale}: same posts in slim and legacy index`,
    );

    const slimBytes = Buffer.byteLength(JSON.stringify(slimRows));
    const legacyBytes = Buffer.byteLength(JSON.stringify(legacyRows));
    console.log(
      `  ${locale} index: ${posts} posts, compact ${slimBytes.toLocaleString()} B vs legacy-style ${legacyBytes.toLocaleString()} B (${(
        (100 * slimBytes) /
        legacyBytes
      ).toFixed(1)}%)`,
    );
    ok(
      slimBytes < legacyBytes * 0.4,
      `${locale}: compact index must be < 40% of the legacy size (${slimBytes} vs ${legacyBytes})`,
    );

    // Every distinct word in the post's own body must be found by substring.
    const map = new Map(slimRows);
    let tokensChecked = 0;
    for (const slug of map.keys()) {
      const post = read(slug, locale);
      const text = map.get(slug);
      for (const token of bodySearchTokens(post.content)) {
        assert.ok(
          text.includes(token),
          `${slug}/${locale}: body word "${token}" missing from compact index`,
        );
        tokensChecked += 1;
      }
    }
    ok(tokensChecked > 50_000, `${locale}: tokens checked: ${tokensChecked}`);

    // Multi-word queries: the client matches terms with AND, so a post holding
    // both words still ranks even though the bag has no word order.
    const allText = slimRows.map(([, t]) => t);
    const andMatch = (query) => {
      const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
      return allText.filter((t) => terms.every((term) => t.includes(term))).length;
    };
    if (locale === "ko") {
      ok(andMatch("식기세척기") > 0, "single KO keyword hits");
      ok(andMatch("로봇 청소기") > 0, "multi-word KO query hits via AND");
      ok(andMatch("공기청정기") > 0, "공기청정기 hits");
      ok(andMatch("dji 오스모") >= 1, "mix of latin + KO terms hits");
      checks += 3;
    } else {
      ok(andMatch("dishwasher") > 0, "single EN keyword hits");
      ok(andMatch("robot vacuum") > 0, "multi-word EN query hits via AND");
      ok(andMatch("sony xg500") > 0, "model name terms hit");
      checks += 2;
    }
    console.log(
      `  ${locale}: checked ${tokensChecked.toLocaleString()} body words across ${posts} posts`,
    );
  }
}

console.log(`search-text: ${checks} checks passed`);
