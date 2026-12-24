/**
 * Tests for official affiliate product enrichment + monetization gate.
 * Run: node scripts/test/affiliate-products.test.mjs
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const {
  affiliateKeyStatus,
  aliTopSign,
  auditAffiliateMonetization,
  countAffiliateLinks,
  enrichPostWithAffiliateProducts,
  searchAliexpress,
  searchCoupang,
  selectRelevantProducts,
  buildAffiliateQueries,
} = await import("../lib/affiliate-products.mjs");

const ENV = {
  COUPANG_ACCESS_KEY: "test-access",
  COUPANG_SECRET_KEY: "test-secret",
  COUPANG_PARTNERS_LPTAG: "AF0000000",
  ALIEXPRESS_APP_KEY: "test-app-key",
  ALIEXPRESS_APP_SECRET: "test-app-secret",
  ALIEXPRESS_TRACKING_ID: "aipick_test",
};

const COUPANG_ROW = {
  productId: "1001",
  productName: "브레빌 바리스타 익스프레스 임프레스 커피머신",
  productPrice: 1187500,
  productUrl: "https://link.coupang.com/re/AFFSDP?lptag=AF0000000&pageKey=1",
  productImage: "https://ads-partners.coupang.com/image1/breville.jpg",
  isRocket: true,
  categoryName: "커피머신",
};
const COUPANG_NOISE = {
  productId: "2002",
  productName: "드롱기 전자동 에스프레소 커피메이커",
  productPrice: 508500,
  productUrl: "https://link.coupang.com/re/AFFSDP?lptag=AF0000000&pageKey=2",
  productImage: "https://ads-partners.coupang.com/image1/delonghi.jpg",
};
const COUPANG_BAD_IMAGE = {
  productId: "3003",
  productName: "브레빌 바리스타 교체 부품",
  productPrice: 1000,
  productUrl: "https://link.coupang.com/re/AFFSDP?lptag=AF0000000&pageKey=3",
  productImage: "https://evil.example.com/image.jpg",
};

const ALI_ROW = {
  product_id: "9001",
  product_title: "Conical Grinder Burr Replacement for Breville Barista Express Impress Espresso",
  promotion_link: "https://s.click.aliexpress.com/e/_test-burr",
  product_main_image_url: "https://ae-pic-a1.aliexpress-media.com/kf/burr.jpg",
  target_sale_price: "73.34",
  target_sale_price_currency: "USD",
  commission_rate: "7.0%",
};

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function makeTempRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "aipick-affiliate-"));
  const dir = path.join(root, "content", "posts", "2026-coffee-machines-model-deep-dive");
  fs.mkdirSync(dir, { recursive: true });
  const en = [
    "---",
    "title: 'Breville Barista Express Impress: Grinder, Steam Wand, and Descaling Math'",
    "description: 'Breville Barista Express Impress specs and cost math for a home espresso bench.'",
    "contentProfile: model-deep-dive",
    "topicId: coffee-machines",
    "modelPickBrand: Breville",
    "modelPickName: Barista Express Impress",
    "modelPickId: breville-barista-express-impress",
    "draft: true",
    "---",
    "",
    "> **Affiliate disclosure:** AI Pick & Report may earn a commission when you buy through retailer links in this article.",
    "",
    "## Editorial Overview",
    "",
    "Deep-dive body for the Breville Barista Express Impress.",
    "",
    "## FAQ",
    "",
    "### Is it worth it?",
    "",
    "It depends on your routine.",
    "",
  ].join("\n");
  const ko = [
    "---",
    "title: '브레빌 바리스타 익스프레스 임프레스: 그라인더·스팀완드·석회 제거 계산'",
    "description: '브레빌 바리스타 익스프레스 임프레스 스펙과 3년 원두 비용을 정리했습니다.'",
    "contentProfile: model-deep-dive",
    "topicId: coffee-machines",
    "modelPickBrand: Breville",
    "modelPickName: Barista Express Impress",
    "modelPickId: breville-barista-express-impress",
    "draft: true",
    "---",
    "",
    "> **Affiliate disclosure:** AI Pick & Report may earn a commission when you buy through retailer links in this article.",
    "",
    "## 편집부 개요",
    "",
    "브레빌 바리스타 익스프레스 임프레스 심층 본문.",
    "",
    "## 자주 묻는 질문",
    "",
    "### 살 만한가요?",
    "",
    "사용 습관에 따라 다릅니다.",
    "",
  ].join("\n");
  fs.writeFileSync(path.join(dir, "en.md"), en, "utf8");
  fs.writeFileSync(path.join(dir, "ko.md"), ko, "utf8");
  return { root, slug: "2026-coffee-machines-model-deep-dive" };
}

// ── 1. Key status ───────────────────────────────────────────────────────────
assert.deepEqual(affiliateKeyStatus({}), { coupang: false, aliexpress: false, any: false });
assert.deepEqual(affiliateKeyStatus(ENV), { coupang: true, aliexpress: true, any: true });

// ── 2. AliExpress TOP md5 signing (deterministic) ───────────────────────────
{
  const params = { method: "aliexpress.affiliate.product.query", app_key: "k", timestamp: "2026-12-23 10:00:00", v: "2.0" };
  const sign = aliTopSign(params, "s");
  assert.match(sign, /^[A-F0-9]{32}$/);
  const crypto = await import("node:crypto");
  const expected = crypto.createHash("md5").update("sapp_keyk" + "methodaliexpress.affiliate.product.query" + "timestamp2026-12-23 10:00:00" + "v2.0" + "s").digest("hex").toUpperCase();
  assert.equal(sign, expected);
}

// ── 3. Coupang search: signature header + filtering ─────────────────────────
{
  let seenUrl = "";
  let seenAuth = "";
  const res = await searchCoupang("Breville Barista Express Impress", {
    env: ENV,
    limit: 5,
    now: new Date("2026-12-23T03:00:00Z"),
    fetchImpl: async (url, init) => {
      seenUrl = String(url);
      seenAuth = init.headers.Authorization;
      return jsonResponse({
        rCode: "0",
        data: { productData: [COUPANG_ROW, COUPANG_NOISE, COUPANG_BAD_IMAGE] },
      });
    },
  });
  assert.equal(res.ok, true);
  assert.match(seenAuth, /^CEA algorithm=HmacSHA256, access-key=test-access, signed-date=261223T030000Z, signature=[a-f0-9]{64}$/);
  assert.match(seenUrl, /keyword=Breville%20Barista%20Express%20Impress&limit=5/);
  assert.equal(res.products.length, 2, "non-official image host must be dropped");
  assert.equal(res.products[0].name, COUPANG_ROW.productName);
  assert.equal(res.products[0].image, "https://ads-partners.coupang.com/image1/breville.jpg");
  assert.equal(res.products[0].price, 1187500);

  const noKeys = await searchCoupang("x", { env: {} });
  assert.equal(noKeys.ok, false);
  assert.equal(noKeys.wantsKeys, true);
}

// ── 4. AliExpress search: request shape + parsing ───────────────────────────
{
  let seenUrl = "";
  const res = await searchAliexpress("Breville Barista Express Impress", {
    env: ENV,
    now: new Date("2026-12-23T03:00:00Z"),
    fetchImpl: async (url) => {
      seenUrl = String(url);
      return jsonResponse({
        resp_result: {
          resp_code: 200,
          result: { products: [ALI_ROW] },
        },
      });
    },
  });
  assert.equal(res.ok, true);
  assert.match(seenUrl, /method=aliexpress\.affiliate\.product\.query/);
  assert.match(seenUrl, /tracking_id=aipick_test/);
  assert.match(seenUrl, /sign=[A-F0-9]{32}/);
  assert.equal(res.products.length, 1);
  assert.equal(res.products[0].price, "73.34");
  assert.equal(res.products[0].currency, "USD");
}

// ── 4b. AliExpress resp_code 405 (empty result) is an empty search, not api_error ──
{
  const res = await searchAliexpress("no-such-keyword", {
    env: ENV,
    fetchImpl: async () =>
      jsonResponse({ resp_result: { resp_code: 405, resp_msg: "The result is empty" } }),
  });
  assert.equal(res.ok, true, "empty result must not be reported as an API failure");
  assert.deepEqual(res.products, []);

  const other = await searchAliexpress("bad", {
    env: ENV,
    fetchImpl: async () => jsonResponse({ resp_result: { resp_code: 403, resp_msg: "Forbidden" } }),
  });
  assert.equal(other.ok, false);
  assert.match(other.error, /aliexpress_resp_code:403/);
}

// ── 5. Relevance + query building ───────────────────────────────────────────
{
  const ranked = selectRelevantProducts(
    [
      { name: "드롱기 전자동 에스프레소 커피메이커" },
      { name: "브레빌 바리스타 익스프레스 임프레스 커피머신" },
      { name: "OYSTERBOY 브레빌 호퍼" },
    ],
    "Breville Barista Express Impress",
    { aliasTokens: ["브레빌"] },
  );
  assert.equal(ranked[0].name, "브레빌 바리스타 익스프레스 임프레스 커피머신");
  assert.equal(ranked.length, 2, "unrelated DeLonghi item must be rejected");

  const q = buildAffiliateQueries(
    { modelPickBrand: "Breville", modelPickName: "Barista Express Impress", topicId: "coffee-machines" },
    "ko",
  );
  assert.ok(q.primary.includes("Breville Barista Express Impress"));
  assert.ok(q.primary.includes("브레빌 Barista Express Impress"));
  assert.ok(q.fallback.includes("에스프레소 커피머신"));

  const metaQ = buildAffiliateQueries(
    { title: "Same $300 cap: monitors, fans, purifiers, banks, and speakers", topicId: "meta-under-300", tags: [] },
    "en",
  );
  assert.ok(metaQ.primary.some((s) => /monitor/i.test(s)));
  assert.ok(metaQ.primary.some((s) => /purifier/i.test(s)));

  // Topics that previously had no TOPIC_SEARCH_QUERIES entry must fall back
  // to a category query in both locales.
  for (const [topicId, expected] of [
    ["television", /tv/i],
    ["dishwashers", /dishwasher/i],
    ["refrigerators", /refrigerator/i],
    ["bidets", /bidet/i],
    ["water-purifiers", /purifier/i],
    ["flagship-smartphones", /smartphone/i],
  ]) {
    const enQ = buildAffiliateQueries({ title: "x", topicId, tags: [] }, "en");
    const koQ = buildAffiliateQueries({ title: "x", topicId, tags: [] }, "ko");
    assert.ok(enQ.primary.some((s) => expected.test(s)), `${topicId} EN category query missing`);
    assert.ok(koQ.primary.length > 0, `${topicId} KO category query missing`);
  }

  // "tv" is a meaningful 2-letter token and must match TV listings.
  const tvRanked = selectRelevantProducts(
    [{ name: "Samsung 65-inch QLED TV" }, { name: "Coffee machine" }],
    "smart TV",
  );
  assert.equal(tvRanked.length, 1);
  assert.equal(tvRanked[0].name, "Samsung 65-inch QLED TV");
}

// ── 6. End-to-end enrichment (idempotent) + disclosure + images ─────────────
{
  const { root, slug } = makeTempRoot();
  const fetchImpl = async (url) => {
    const u = String(url);
    if (u.includes("api-gateway.coupang.com")) {
      const kw = new URL(u).searchParams.get("keyword");
      if (/커피머신|에스프레소|Breville|Barista/.test(kw)) {
        return jsonResponse({ rCode: "0", data: { productData: [COUPANG_ROW, COUPANG_NOISE] } });
      }
      return jsonResponse({ rCode: "0", data: { productData: [] } });
    }
    if (u.includes("api-sg.aliexpress.com")) {
      return jsonResponse({ resp_result: { resp_code: 200, result: { products: [ALI_ROW] } } });
    }
    return new Response("not found", { status: 404 });
  };

  const out = await enrichPostWithAffiliateProducts(slug, {
    rootDir: root,
    env: ENV,
    fetchImpl,
    now: new Date("2026-12-23T03:00:00Z"),
  });
  assert.equal(out.status, "enriched");
  assert.equal(out.locales.ko.status, "enriched");
  assert.equal(out.locales.en.status, "enriched");

  const en = fs.readFileSync(path.join(root, "content/posts", slug, "en.md"), "utf8");
  const ko = fs.readFileSync(path.join(root, "content/posts", slug, "ko.md"), "utf8");

  assert.ok(ko.includes("https://link.coupang.com/re/AFFSDP?lptag=AF0000000&amp;pageKey=1"));
  assert.ok(ko.includes("![브레빌 바리스타 익스프레스 임프레스 커피머신 (쿠팡 파트너스 API 공식 상품 이미지)](https://ads-partners.coupang.com/image1/breville.jpg)"));
  assert.ok(ko.includes('rel="sponsored nofollow noopener"'));
  assert.ok(ko.includes("> **제휴 고지:**"));
  assert.ok(!ko.includes("> **Affiliate disclosure:**"));
  assert.ok(ko.indexOf("## 구매 정보:") < ko.indexOf("## 자주 묻는 질문"));
  assert.ok(!ko.includes("드롱기"), "unrelated product must not be inserted");

  assert.ok(en.includes("https://s.click.aliexpress.com/e/_test-burr"));
  assert.ok(en.includes("![Conical Grinder Burr Replacement for Breville Barista Express Impress Espresso — official AliExpress listing image](https://ae-pic-a1.aliexpress-media.com/kf/burr.jpg)"));
  assert.ok(en.includes("> **Affiliate disclosure:**"));
  assert.ok(en.includes("Coupang") === false, "EN should use AliExpress only");

  assert.equal(countAffiliateLinks(en), 1);
  assert.equal(countAffiliateLinks(ko), 1);

  // Idempotent second run
  const again = await enrichPostWithAffiliateProducts(slug, {
    rootDir: root,
    env: ENV,
    fetchImpl,
    now: new Date("2026-12-23T03:00:00Z"),
  });
  assert.equal(again.status, "already_present");

  // Gate: enriched post passes publish phase with keys configured
  const gate = auditAffiliateMonetization(root, slug, "publish", { env: ENV });
  assert.deepEqual(gate.errors, []);
}

// ── 6b. All-empty searches end as no_relevant_products, not api_error ──────
{
  const { root, slug } = makeTempRoot();
  const out = await enrichPostWithAffiliateProducts(slug, {
    rootDir: root,
    env: ENV,
    fetchImpl: async (url) => {
      const u = String(url);
      if (u.includes("api-gateway.coupang.com")) {
        return jsonResponse({ rCode: "0", data: { productData: [] } });
      }
      return jsonResponse({ resp_result: { resp_code: 405, resp_msg: "The result is empty" } });
    },
    now: new Date("2026-12-24T09:00:00Z"),
  });
  assert.equal(out.status, "no_relevant_products");
  assert.deepEqual(out.errors, []);
}

// ── 7. Gate: zero links blocked only when keys configured at publish ───────
{
  const { root, slug } = makeTempRoot();
  const blocked = auditAffiliateMonetization(root, slug, "publish", { env: ENV });
  assert.equal(blocked.errors.length, 2, "en+ko zero-link errors expected when keys are configured");
  assert.match(blocked.errors[0], /no Coupang Partners \/ AliExpress affiliate link/);

  const noKeys = auditAffiliateMonetization(root, slug, "publish", { env: {} });
  assert.equal(noKeys.errors.length, 0, "must fail open until GitHub Secrets are added");

  const draft = auditAffiliateMonetization(root, slug, "draft", { env: ENV });
  assert.equal(draft.errors.length, 0);
  assert.equal(draft.warnings.length, 2);
}

// ── 8. Gate: disclosure + rel checks ────────────────────────────────────────
{
  const { root, slug } = makeTempRoot();
  const enPath = path.join(root, "content/posts", slug, "en.md");
  const koPath = path.join(root, "content/posts", slug, "ko.md");
  const en = fs.readFileSync(enPath, "utf8")
    .replace("> **Affiliate disclosure:** AI Pick & Report may earn a commission when you buy through retailer links in this article.\n\n", "")
    .replace("## FAQ", '<p><a href="https://s.click.aliexpress.com/e/x">buy</a></p>\n\n## FAQ');
  fs.writeFileSync(enPath, en, "utf8");
  const ko = fs.readFileSync(koPath, "utf8").replace("## 자주 묻는 질문", '<p><a href="https://link.coupang.com/a/x" rel="sponsored nofollow noopener">보기</a></p>\n\n## 자주 묻는 질문');
  fs.writeFileSync(koPath, ko, "utf8");
  const gate = auditAffiliateMonetization(root, slug, "publish", { env: ENV });
  assert.ok(gate.errors.some((e) => /top affiliate disclosure is missing/.test(e)));
  assert.ok(gate.errors.some((e) => /missing rel="sponsored/.test(e)));
  assert.ok(gate.errors.some((e) => /ko\.md.*top affiliate disclosure/.test(e)));
}

console.log("affiliate-products.test.mjs: all tests passed");
