/**
 * #780 좌·우 세로 배너 — 링크 풀 추출·키워드 매칭 테스트.
 *
 * Run: node scripts/test/affiliate-banner-pool.test.mjs
 */
import assert from "node:assert/strict";

import {
  bannerDisclosureText,
  buildBannerPool,
  compactBannerProduct,
  extractAffiliateCards,
  extractAffiliateUrlsFromMarkdown,
  mergeBannerPools,
  normalizeManualEntries,
  pickBannerProducts,
  postKeywords,
  providerOfUrl,
  queryTokens,
} from "../lib/affiliate-banner-pool.mjs";

const CARD_KO = `
## 구매 정보

### 1. DJI 오즈모 액션 5 프로 스탠다드 콤보 — 430,590원

![DJI 오즈모 액션 5 프로 스탠다드 콤보 (쿠팡 파트너스 API 공식 이미지)](https://ads-partners.coupang.com/image1/abc123?x=1)

<p><a href="https://link.coupang.com/re/AFFSDP?lptag=AF1366204&amp;pageKey=9360090483&amp;itemId=23958318670" target="_blank" rel="sponsored nofollow noopener"><strong>쿠팡에서 현재 가격 보기 →</strong></a></p>
`;

const CARD_EN_ALI = `
![Anker 737 Power Bank 24000mAh — official AliExpress listing image from New Bee 3C Store](https://ae-pic-a1.aliexpress-media.com/kf/S0f12e92431f74c26a6dd5da94eb82a02h.jpg)

**Power Bank Anker A1289 Dual 140W** — New Bee 3C Store · $105.69

<p><a href="https://s.click.aliexpress.com/e/_c4c4d0jF" target="_blank" rel="sponsored nofollow noopener"><strong>Check the Anker 737 on AliExpress →</strong></a></p>
`;

// 1) providerOfUrl — 공식 호스트만
assert.equal(providerOfUrl("https://link.coupang.com/re/AFFSDP?lptag=AF1366204"), "coupang");
assert.equal(providerOfUrl("https://s.click.aliexpress.com/e/_c4c4d0jF"), "aliexpress");
assert.equal(providerOfUrl("https://toss.im/_m/9ijAUTcw"), "toss");
assert.equal(providerOfUrl("https://example.com/affiliate"), null);
assert.equal(providerOfUrl("https://toss.im/some-page"), null);

// 2) 카드 추출 — 제목·가격·공식 이미지·provider
{
  const cards = extractAffiliateCards(CARD_KO, {
    locale: "ko",
    keywords: ["액션캠"],
    sourceSlug: "action-cameras",
  });
  assert.equal(cards.length, 1);
  assert.equal(cards[0].provider, "coupang");
  assert.equal(cards[0].name, "DJI 오즈모 액션 5 프로 스탠다드 콤보");
  assert.equal(cards[0].priceText, "430,590원");
  assert.match(cards[0].image, /ads-partners\.coupang\.com/);
  assert.ok(cards[0].url.includes("link.coupang.com"));
}

{
  const cards = extractAffiliateCards(CARD_EN_ALI, { locale: "en", keywords: ["power-banks"] });
  assert.equal(cards.length, 1);
  assert.equal(cards[0].provider, "aliexpress");
  assert.equal(cards[0].name, "Anker 737 Power Bank 24000mAh");
  assert.equal(cards[0].image.startsWith("https://ae-pic-a1.aliexpress-media.com/"), true);
}

// 3) 비공식 이미지 호스트는 버린다
{
  const md = `### 1. 테스트 상품 — 10,000원\n\n![테스트](https://evil.example.com/a.jpg)\n\n<a href="https://link.coupang.com/a/xyz">보기</a>`;
  const cards = extractAffiliateCards(md, { locale: "ko" });
  assert.equal(cards.length, 1);
  assert.equal(cards[0].image, null);
}

// 4) 발행 글만 풀에 넣는다(draft·noindex 제외)
{
  const pool = buildBannerPool([
    { slug: "pub", locale: "ko", markdown: CARD_KO, frontmatter: { draft: false, tags: ["액션캠"], topicId: "action-cameras" } },
    { slug: "dr", locale: "ko", markdown: CARD_KO, frontmatter: { draft: true, tags: ["액션캠"] } },
    { slug: "ni", locale: "ko", markdown: CARD_KO, frontmatter: { draft: false, noindex: true, tags: ["액션캠"] } },
    { slug: "pub-en", locale: "en", markdown: CARD_EN_ALI, frontmatter: { draft: false, tags: ["power-banks"], topicId: "power-banks" } },
  ]);
  assert.equal(pool.entries.length, 2);
  assert.equal(pool.entries[0].locale, "ko");
  assert.equal(pool.entries[1].locale, "en");
}

// 5) pickBannerProducts — 키워드 일치 + 무관 상품 fail-closed + 본문 링크 1순위 제외
{
  const pool = buildBannerPool([
    { slug: "action", locale: "ko", markdown: CARD_KO, frontmatter: { draft: false, tags: ["액션캠", "여행 카메라"], topicId: "action-cameras" } },
    { slug: "ali", locale: "en", markdown: CARD_EN_ALI, frontmatter: { draft: false, tags: ["power banks"], topicId: "power-banks" } },
  ]);
  const koPicked = pickBannerProducts(pool, { locale: "ko", keywords: ["액션캠"] });
  assert.equal(koPicked.length, 1);
  assert.equal(koPicked[0].provider, "coupang");

  // 다른 로케일 풀은 섞이지 않는다
  assert.equal(pickBannerProducts(pool, { locale: "en", keywords: ["액션캠"] }).length, 0);

  // 무관 키워드는 0건
  assert.equal(pickBannerProducts(pool, { locale: "ko", keywords: ["냉장고"] }).length, 0);
  assert.equal(pickBannerProducts(pool, { locale: "ko", keywords: [""] }).length, 0);

  // 본문에 이미 있는 링크는 1순위에서 제외하지만, 그것밖에 없으면 채운다
  const bodyUrl = koPicked[0].url;
  assert.equal(
    pickBannerProducts(pool, { locale: "ko", keywords: ["액션캠"], excludeUrls: [bodyUrl] }).length,
    1,
  );
  assert.equal(
    pickBannerProducts(pool, { locale: "ko", keywords: ["액션캠"], excludeUrls: [bodyUrl] })[0].url,
    bodyUrl,
  );
}

// 6) 수동 풀(토스쉐어링크 shortUrl) 병합 + 대가성 문구
{
  const manual = normalizeManualEntries({
    entries: [
      {
        provider: "toss",
        locale: "ko",
        name: "토스쇼핑 베스트 상품",
        url: "https://toss.im/_m/9ijAUTcw",
        keywords: ["액션캠", "여행 카메라"],
        priceText: null,
      },
      { provider: "toss", url: "https://toss.im/_m/nokw", keywords: [] }, // 키워드 없음 → 제외
    ],
  });
  assert.equal(manual.length, 1);
  assert.equal(manual[0].provider, "toss");
  const pool = mergeBannerPools(
    buildBannerPool([
      { slug: "action", locale: "ko", markdown: CARD_KO, frontmatter: { draft: false, tags: ["액션캠"], topicId: "action-cameras" } },
    ]),
    { entries: manual },
  );
  const picked = pickBannerProducts(pool, { locale: "ko", keywords: ["액션캠"], limit: 4 });
  const providers = picked.map((p) => p.provider);
  assert.deepEqual(providers, ["coupang", "toss"]);
  const compact = compactBannerProduct(picked[1]);
  assert.equal(compact.url, "https://toss.im/_m/9ijAUTcw");
  assert.match(bannerDisclosureText("ko", ["toss"]), /토스쇼핑 쉐어링크 활동/);
  assert.match(bannerDisclosureText("en", ["coupang"]), /Affiliate disclosure/);
  assert.doesNotMatch(bannerDisclosureText("ko", ["coupang"]), /토스쇼핑/);
}

// 7) 유입 검색어 토큰·글 키워드·본문 링크 추출
{
  assert.deepEqual(queryTokens("에어프라이어 추천 2026"), ["에어프라이어", "2026"]);
  assert.ok(postKeywords({ tags: ["액션캠", "여행 카메라"], topicId: "action-cameras", title: "DJI 액션 5 Pro" }).includes("액션캠"));
  assert.deepEqual(extractAffiliateUrlsFromMarkdown(CARD_KO), [
    "https://link.coupang.com/re/AFFSDP?lptag=AF1366204&pageKey=9360090483&itemId=23958318670",
  ]);
}

console.log("affiliate-banner-pool.test.mjs: all tests passed");
