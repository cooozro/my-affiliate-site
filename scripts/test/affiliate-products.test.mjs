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
  topicBlockedTerms,
  topicRequiredTerms,
  // #780 model deep-dive brand/model match guard
  isModelDeepDivePost,
  buildModelDeepDiveIdentity,
  productMatchesModelIdentity,
  isCompatibleAccessoryTitle,
  isExplicitAlternativesHeading,
  brandAliases,
  // #780 meta topic reinjection guard (2026-12-25)
  isMetaTopicAffiliateSkip,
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

  // hrefs keep a raw `&` (the guardian policy repair turns every `&amp;` into
  // `&`, which used to make a freshly enriched draft "Gemini review stale").
  assert.ok(ko.includes("https://link.coupang.com/re/AFFSDP?lptag=AF0000000&pageKey=1"));
  assert.ok(!ko.includes("&amp;pageKey=1"));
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

// ── 9. Off-intent relevance guard (live AliExpress examples, 2026-12-24) ────
{
  // Dishwashers: the 5800PSI pressure-washer hose that got injected into the
  // Bosch 800 Series deep-dive, plus the other junk the EN query returned.
  const DISH_PRODUCTS = [
    { name: "5~50m 5800PSI High Pressure Washer Hose Water Cleaning Extension Hose Car Washing Hose For Karcher Bosch Lavor Nilfisk Patriot" },
    { name: "24 Inch Built-In Dishwasher, 16 Place Settings Stainless Steel Dish Washer, Smart Touch, Energy Efficient, Ultra Quiet 42dB" },
    { name: "Custom Fast Cycle Commercial Hood Dishwasher, Industrial Automatic Dishwashing Machine for Restaurant Kitchen" },
    { name: "Dishwasher Cutlery Basket For Bosch Siemens AEG Kenmore Whirlpool Kitchenaid" },
    { name: "Stainless Steel Mixer Bowl Flat Bottom Dishwasher Safe Comfortable Handle" },
    { name: "Mini Ultrasonic Sink Dishwasher USB Portable Dish Washer for Household Kitchen" },
    { name: "Countertop Dishwasher, Portable Mini Dishwasher, 5 Wash Modes" },
  ];
  const dishPicked = selectRelevantProducts(DISH_PRODUCTS, "built-in dishwasher", {
    blockedTerms: topicBlockedTerms("dishwashers"),
  });
  assert.deepEqual(
    dishPicked.map((p) => p.name),
    [DISH_PRODUCTS[1].name, DISH_PRODUCTS[6].name],
    "only real dishwasher main units may survive the guard",
  );

  // Model mode (Bosch 800 Series SHPM88Z75N): "800" must not match inside
  // "5800PSI" and the compatibility list "For Karcher Bosch Lavor" is not a brand hit.
  const modelOpts = {
    modelMode: true,
    brandTokens: ["bosch"],
    modelTokens: ["800", "shpm88z75n"],
    codeTokens: ["800", "shpm88z75n"],
    categoryTerms: ["dishwasher"],
  };
  const modelProducts = [
    { name: "5~50m 5800PSI High Pressure Washer Hose Water Cleaning Extension Hose Car Washing Hose For Karcher Bosch Lavor Nilfisk Patriot" },
    { name: "00631200 Dishwasher Drain Pump Motor Assembly for Bosch Dishwasher Drain Pump Replacement Part PS11704799" },
  ];
  assert.equal(
    selectRelevantProducts(modelProducts, "Bosch dishwasher", { ...modelOpts, blockedTerms: [] }).length,
    0,
    "code token 800 must be matched on word boundaries (5800PSI is not an 800 Series)",
  );
  assert.equal(
    selectRelevantProducts(modelProducts, "Bosch dishwasher", {
      ...modelOpts,
      blockedTerms: topicBlockedTerms("dishwashers"),
    }).length,
    0,
  );

  // Television: remotes, stands, cable/board parts, phone cases and dollhouse
  // toys are off-intent; real TV sets pass.
  const TV_PRODUCTS = [
    { name: "Replacement Voice Remote Control XMRM-ML for Xiaomi Smart TV Q2 55 65 Inch 4K QLED" },
    { name: "For Hisense 55E3G Smart LED TV Tabletop Feet Stand Legs Base" },
    { name: "Silicone Protective Case for Samsung QLED TV BN59-01311 Remote Control Cover" },
    { name: "New TV Main Board Replacement Parts for Samsung TV 75QN900A" },
    { name: "LED Backlight Strip For TCL 55\" TV 55S401 55S403 55S405" },
    { name: "Peaky TV Show Phone Case For Samsung S26 Ultra" },
    { name: "Playable Mini TV 1:12 Scale Dollhouse Television" },
    { name: "for Master Tech Japan 43 50 55 65 Inch 4K Smart LED TV China Price in Pakistan New Products Television" },
    { name: "4K Ultra HD Smart TV - 43/55/65/75 Inch LCD Internet Television for Home Entertainment" },
  ];
  const tvPicked = selectRelevantProducts(TV_PRODUCTS, "Smart TV 55 inch 4K", {
    blockedTerms: topicBlockedTerms("television"),
  });
  assert.deepEqual(
    tvPicked.map((p) => p.name),
    [TV_PRODUCTS[7].name, TV_PRODUCTS[8].name],
    "TV accessories and look-alikes must be rejected; real TV sets stay",
  );

  // Whole-word token match: "tv" must not hide inside "cctv" (or "outfit").
  const cctv = selectRelevantProducts(
    [
      { name: "Hiseeu 4CH 4K PoE NVR CCTV Surveillance Camera System Kit" },
      { name: "Women Pattern Print 2 Piece Outfit Sweatshirt Ant Set" },
      { name: "Samsung 65-inch QLED TV" },
    ],
    "smart TV",
  );
  assert.equal(cctv.length, 1);
  assert.equal(cctv[0].name, "Samsung 65-inch QLED TV");

  // Category queries chosen from live EN results (2026-12-24).
  const dishQ = buildAffiliateQueries({ title: "x", topicId: "dishwashers", tags: [] }, "en");
  assert.ok(dishQ.primary.some((s) => /built-in dishwasher/i.test(s)), "dishwashers EN query must be the measured built-in dishwasher phrase");
  const tvQ = buildAffiliateQueries({ title: "x", topicId: "television", tags: [] }, "en");
  assert.ok(tvQ.primary.some((s) => /Smart TV 55 inch 4K/i.test(s)), "television EN query must be the measured Smart TV 55 inch 4K phrase");
  // Model deep-dive: the topic query becomes the fallback tier, not primary.
  const modelDishQ = buildAffiliateQueries(
    { modelPickBrand: "Bosch", modelPickName: "800 Series SHPM88Z75N", topicId: "dishwashers", title: "x", tags: [] },
    "en",
  );
  assert.deepEqual(modelDishQ.fallback, ["built-in dishwasher"]);
}

// ── 10. Partial-edition retry: only the edition without links is retried ────
{
  const { root, slug } = makeTempRoot();
  const koPath = path.join(root, "content", "posts", slug, "ko.md");
  const enPath = path.join(root, "content", "posts", slug, "en.md");
  fs.writeFileSync(
    koPath,
    fs.readFileSync(koPath, "utf8").replace(
      "## 자주 묻는 질문",
      '<p><a href="https://link.coupang.com/a/x" rel="sponsored nofollow noopener">보기</a></p>\n\n## 자주 묻는 질문',
    ),
    "utf8",
  );
  const aliRowWithQuery = { ...ALI_ROW, promotion_link: "https://s.click.aliexpress.com/e/_test-burr?aff=1&channel=2" };
  const fetchImpl = async (url) => {
    const u = String(url);
    if (u.includes("api-gateway.coupang.com")) {
      return jsonResponse({ rCode: "0", data: { productData: [] } });
    }
    if (u.includes("api-sg.aliexpress.com")) {
      return jsonResponse({ resp_result: { resp_code: 200, result: { products: [aliRowWithQuery] } } });
    }
    return new Response("not found", { status: 404 });
  };
  const out = await enrichPostWithAffiliateProducts(slug, {
    rootDir: root,
    env: ENV,
    fetchImpl,
    now: new Date("2026-12-24T09:30:00Z"),
  });
  assert.equal(out.status, "enriched", "EN must be retried even though KO already has links");
  assert.equal(out.locales.ko.status, "already_present");
  assert.equal(out.locales.en.status, "enriched");
  const en = fs.readFileSync(enPath, "utf8");
  assert.ok(en.includes('href="https://s.click.aliexpress.com/e/_test-burr?aff=1&channel=2"'));
  assert.ok(!en.includes("&amp;channel=2"), "affiliate href must not HTML-escape the query separator");

  // Once both editions have links the whole post is skipped again.
  const again = await enrichPostWithAffiliateProducts(slug, {
    rootDir: root,
    env: ENV,
    fetchImpl,
    now: new Date("2026-12-24T09:30:00Z"),
  });
  assert.equal(again.status, "already_present");
}

// ── 11. EN washing-machines / refrigerators off-intent guard (live 2026-12-25) ──
{
  // Products the 2026-12-25 publish-slot run (51684491605, commit 2773910f)
  // re-injected into the two EN deep-dives after PR #28 had removed the same
  // mismatch, plus the neighbouring junk the bare EN queries return.
  const WASH_PRODUCTS = [
    { name: "For Detergent Drawer Box for Midea for LittleSwan, Washing Machine Laundry Soap Liquid Dispenser Tray" },
    { name: "Replacement Drain Pump Motor PX-2-35 for LittleSwan, Midea, TCL, Galanz, Haier Washing Machine" },
    { name: "Waterproof Washing Machine Cover Front Load Dust Cover Sun Protection" },
    { name: "Washing Machine Cleaner Tablets 12 Pcs Descaler Drum Cleaning" },
    { name: "Mini Foldable Washing Machine Ultrasonic Turbine USB Portable Bucket Washer" },
    { name: "Washing Machine Anti Vibration Pad Shock Absorber Feet 4 Pcs" },
    { name: "Fully Automatic Washing Machine 10kg Front Load Drum Washer for Home" },
    { name: "12KG Fully Automatic Washing Machine Household Large Capacity Front Load" },
  ];
  const washPicked = selectRelevantProducts(WASH_PRODUCTS, "fully automatic washing machine", {
    blockedTerms: topicBlockedTerms("washing-machines"),
  });
  assert.deepEqual(
    washPicked.map((p) => p.name),
    [WASH_PRODUCTS[6].name, WASH_PRODUCTS[7].name],
    "washing-machines: only full-size main washers survive; parts, detergent drawers, covers and mini gadgets are blocked",
  );

  // Model mode (Samsung Bespoke AI Grande WF80H21BDW): a part title that names
  // the model code and Samsung is rejected by the guard, the real unit passes.
  const washModelOpts = {
    modelMode: true,
    brandTokens: ["samsung", "삼성", "삼성전자"],
    modelTokens: ["bespoke", "ai", "grande", "wf80h21bdw"],
    codeTokens: ["wf80h21bdw"],
    categoryTerms: ["washing machine", "drum washing machine", "fully automatic washing machine"],
  };
  const washModelProducts = [
    { name: "Drain Pump Motor for Samsung Washing Machine WF80H21BDW Replacement" },
    { name: "Samsung Bespoke AI Grande WF80H21BDW Washing Machine Dust Cover" },
    { name: "Samsung 21kg Bespoke AI Grande WF80H21BDW Front Load Washing Machine" },
  ];
  assert.equal(
    selectRelevantProducts(washModelProducts, "Samsung fully automatic washing machine", washModelOpts).length,
    3,
    "precondition: without the guard the model-code part titles would pass",
  );
  const washModelPicked = selectRelevantProducts(washModelProducts, "Samsung fully automatic washing machine", {
    ...washModelOpts,
    blockedTerms: topicBlockedTerms("washing-machines"),
  });
  assert.deepEqual(
    washModelPicked.map((p) => p.name),
    [washModelProducts[2].name],
    "washing-machines model mode: brand+model-code parts are blocked, the main unit stays",
  );

  const FRIDGE_PRODUCTS = [
    { name: "Refrigerator Peptide Box with 12/15 Compartments for Insulin Glp1 Vial Storage, with Removable Foam Padding" },
    { name: "In Stock 100% Genuine Pokemon Card Props PTCG Collect 151 Travel Card Set Cards Refrigerator Magnet Gem Pack Custom Gifts Toys" },
    { name: "Refrigerator Organizer Bins Stackable Clear Storage Box for Fridge" },
    { name: "Mini Fridge 4L Portable Car Refrigerator Skincare Cosmetic Cooler" },
    { name: "Refrigerator Thermometer Digital Fridge Freezer Temperature Gauge" },
    { name: "Refrigerator Door Seal Gasket Replacement Strip" },
    { name: "French Door Refrigerator 500L Four Door Inverter Compressor Stainless Steel" },
    { name: "Samsung 4-Door French Door Refrigerator 900L Family Hub Energy Grade 1" },
  ];
  const fridgePicked = selectRelevantProducts(FRIDGE_PRODUCTS, "french door refrigerator", {
    blockedTerms: topicBlockedTerms("refrigerators"),
  });
  assert.deepEqual(
    fridgePicked.map((p) => p.name),
    [FRIDGE_PRODUCTS[6].name, FRIDGE_PRODUCTS[7].name],
    "refrigerators: only main French-door refrigerators survive; peptide box, Pokemon magnet, organizers and mini fridges are blocked",
  );

  // Brief-required EN category phrases (bare "washing machine" / "refrigerator"
  // are what produced the 2026-12-25 mismatches).
  const washQ = buildAffiliateQueries({ title: "x", topicId: "washing-machines", tags: [] }, "en");
  assert.deepEqual(washQ.primary, ["fully automatic washing machine"]);
  const fridgeQ = buildAffiliateQueries({ title: "x", topicId: "refrigerators", tags: [] }, "en");
  assert.deepEqual(fridgeQ.primary, ["french door refrigerator"]);
  const modelWashQ = buildAffiliateQueries(
    { modelPickBrand: "Samsung", modelPickName: "Bespoke AI Grande WF80H21BDW", topicId: "washing-machines", title: "x", tags: [] },
    "en",
  );
  assert.deepEqual(modelWashQ.fallback, ["fully automatic washing machine"]);
  const modelFridgeQ = buildAffiliateQueries(
    { modelPickBrand: "Samsung", modelPickName: "Bespoke 4-Door RF29BB8600", topicId: "refrigerators", title: "x", tags: [] },
    "en",
  );
  assert.deepEqual(modelFridgeQ.fallback, ["french door refrigerator"]);
}

// ── 11c. KO air-fryers off-intent guard (live 2026-12-24 DZ401 KO draft) ────
{
  // The two Coupang Partners listings attached to the 2026-air-fryers-model-
  // deep-dive KO draft (Ninja Foodi Dual Zone DZ401) were accessories: a
  // "에어프라이어 종이 호일" paper liner and a "교체용 그릴 팬" with rubber
  // bumpers. Both names carry Ninja + DZ401, so only the KO off-intent guard
  // keeps them out (the EN TOPIC_BLOCKED_TERMS never match Korean names).
  const KO_AIR_FRYER_ACCESSORIES = [
    { name: "에어프라이어 종이 호일 듀얼존 8.1x5.5인치 Ninja Foodi DZ201 DZ401" },
    { name: "Foodi DZ401 10QT 듀얼존 에어프라이어용 고무 범퍼가 있는 교체용 그릴 팬 식기세척기 사용 가능" },
    { name: "에어프라이어 종이호일 대형 100매" },
    { name: "실리콘 에어프라이어용기 종이호일대신 사용하는 파티팟(중/대)" },
    { name: "에어프라이어 실리콘 라이너 2개 세트" },
    { name: "에어프라이어 스텐망 거품망 2종" },
    { name: "에어프라이어 꼬치 6개 + 오일스프레이 세트" },
    { name: "에어프라이어 트레이 3단" },
    { name: "에어프라이어 거치대" },
    { name: "에어프라이어 세척솔 브러시" },
    { name: "에어프라이어 보관함 케이스" },
    { name: "에어프라이어 매트" },
  ];
  const KO_AIR_FRYER_MAIN_UNITS = [
    { name: "닌자 푸디 듀얼존 DZ401 에어프라이어 8쿼트" },
    { name: "필립스 3000 시리즈 에어프라이어 7.2L 매트블랙 NA342/00" },
    { name: "쿠쿠 오븐형 에어프라이어 18L 스테인리스 CAFO-C1810EDG" },
    { name: "아이닉 대용량 에어프라이어 16L 오븐형 AO-16LS" },
    { name: "에어프라이어 6L 바스켓형 올스텐" },
    { name: "닌자 푸디 듀얼존 DZ401KR 에어프라이어 8.5L" },
  ];
  const KO_AIR_FRYER_PRODUCTS = [...KO_AIR_FRYER_ACCESSORIES, ...KO_AIR_FRYER_MAIN_UNITS];
  const koAirPicked = selectRelevantProducts(KO_AIR_FRYER_PRODUCTS, "에어프라이어", {
    blockedTerms: topicBlockedTerms("air-fryers"),
  });
  assert.deepEqual(
    koAirPicked.map((p) => p.name),
    KO_AIR_FRYER_MAIN_UNITS.map((p) => p.name),
    "KO air-fryers: only air fryer main units survive; 종이호일/라이너/실리콘/교체용 그릴 팬/범퍼/트레이/매트 accessories are blocked",
  );
  // "매트블랙" (matte black colour) stays a main-unit descriptor while a bare
  // "매트" accessory is blocked; the main-unit feature words are never blocked.
  assert.equal(koAirPicked.some((p) => /매트블랙/.test(p.name)), true);
  assert.equal(koAirPicked.some((p) => /에어프라이어 매트$/.test(p.name)), false);
  for (const keep of ["에어프라이어", "듀얼존", "바스켓", "오븐", "스텐", "대용량", "올스텐"]) {
    assert.ok(!topicBlockedTerms("air-fryers").includes(keep), `main-unit word "${keep}" must never be blocked`);
  }

  // Model mode (Ninja Foodi Dual Zone DZ401): without the guard both live KO
  // accessory listings would pass (Ninja / Foodi + DZ401, 에어프라이어); with
  // the guard only the real DZ401 main unit stays.
  const koAirModelOpts = {
    modelMode: true,
    brandTokens: ["ninja", "닌자"],
    modelTokens: ["foodi", "dual", "zone", "dz401"],
    codeTokens: ["dz401"],
    categoryTerms: ["에어프라이어"],
  };
  const koAirModelProducts = [
    KO_AIR_FRYER_ACCESSORIES[0],
    KO_AIR_FRYER_ACCESSORIES[1],
    KO_AIR_FRYER_MAIN_UNITS[0],
  ];
  assert.equal(
    selectRelevantProducts(koAirModelProducts, "Ninja Foodi Dual Zone DZ401", koAirModelOpts).length,
    3,
    "precondition: without the guard both live KO accessory listings would match Ninja + DZ401",
  );
  const koAirModelPicked = selectRelevantProducts(koAirModelProducts, "Ninja Foodi Dual Zone DZ401", {
    ...koAirModelOpts,
    blockedTerms: topicBlockedTerms("air-fryers"),
  });
  assert.deepEqual(
    koAirModelPicked.map((p) => p.name),
    [KO_AIR_FRYER_MAIN_UNITS[0].name],
    "KO air-fryers model mode: 종이 호일 and 교체용 그릴 팬 listings are blocked; the real DZ401 stays",
  );

  // KO category query stays 에어프라이어 (PR #31 pins the same): the KO guard
  // does the filtering, and a miss fails closed to no_relevant_products.
  const koQ = buildAffiliateQueries({ title: "x", topicId: "air-fryers", tags: [] }, "ko");
  assert.deepEqual(koQ.primary, ["에어프라이어"]);
  const koModelQ = buildAffiliateQueries(
    { modelPickBrand: "Ninja", modelPickName: "Foodi Dual Zone DZ401", topicId: "air-fryers", title: "x", tags: [] },
    "ko",
  );
  assert.deepEqual(koModelQ.primary, ["Ninja Foodi Dual Zone DZ401", "닌자 Foodi Dual Zone DZ401", "Foodi Dual Zone DZ401"]);
  assert.deepEqual(koModelQ.fallback, ["에어프라이어"]);
}

// ── 11d. KO air-fryers: accessory-only Coupang results → untouched KO + safe defer ──
{
  // Replays the 2026-12-25 state after removing the two accessory cards from
  // 2026-air-fryers-model-deep-dive/ko.md: EN already carries a link, KO is
  // link-free, and Coupang answers only with the two accessory listings while
  // AliExpress returns nothing for KO. KO must stay untouched and the publish
  // gate must refuse the KO edition (fail-closed defer).
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "aipick-airfryer-ko-"));
  const slug = "2026-air-fryers-model-deep-dive";
  const dir = path.join(root, "content", "posts", slug);
  fs.mkdirSync(dir, { recursive: true });
  const en = [
    "---",
    "title: 'Ninja Foodi Dual Zone DZ401: Two 4-Qt Baskets, 1690 W'",
    "description: 'Ninja DZ401 dual-zone specs checked 24 December 2026.'",
    "contentProfile: model-deep-dive",
    "topicId: air-fryers",
    "modelPickBrand: Ninja",
    "modelPickName: Foodi Dual Zone DZ401",
    "draft: true",
    "automationBuffer: true",
    "---",
    "",
    "> **Affiliate disclosure:** This article includes AliExpress affiliate links. If you buy through them, AI Pick & Report may earn a commission at no extra cost to you. Product listings and official product images below, when present, were retrieved from the partner APIs on 24 December 2026; prices and availability change often.",
    "",
    "## Where to buy: Ninja Foodi Dual Zone DZ401",
    "",
    "### 1. Ninja Foodi Dual Zone DZ401 Air Fryer, 8 Quart — $199.99",
    "",
    '<p><a href="https://s.click.aliexpress.com/e/_en-airfryers" target="_blank" rel="sponsored nofollow noopener"><strong>Check the current price on AliExpress →</strong></a></p>',
    "",
    "## FAQ",
    "",
    "### Can it cook a whole chicken?",
    "",
    "No.",
    "",
  ].join("\n");
  const ko = [
    "---",
    "title: '닌자 푸디 듀얼존 DZ401: 4쿼트 바스켓 두 개, 1690W, 겨울 주방에서 오븐보다 나은 순간'",
    "description: '닌자 DZ401 듀얼존 스펙: 8쿼트 분리 용량, 1690W, 스마트 피니시 프리셋, 세척·오븐 예열 비교.'",
    "contentProfile: model-deep-dive",
    "topicId: air-fryers",
    "modelPickBrand: Ninja",
    "modelPickName: Foodi Dual Zone DZ401",
    "draft: true",
    "automationBuffer: true",
    "---",
    "",
    "> **제휴 고지:** 이 글에는 쿠팡 파트너스 제휴(어필리에이트) 링크가 포함되어 있으며, 링크를 통해 구매하시면 추가 비용 없이 AI Pick & Report가 일정액의 수수료를 받을 수 있습니다. 아래 제품 정보와 공식 상품 이미지는 해당 목록이 있는 경우 2026년 12월 24일 제휴 API에서 조회한 판매 목록이며 가격·재고는 수시로 바뀝니다. 제품 선정은 수수료율이 아니라 공개 스펙과 표시 가격을 기준으로 했습니다.",
    "",
    "## DZ401이 2026년 말에도 듀얼 바스켓 검색을 잡는 이유",
    "",
    "본문.",
    "",
    "## 자주 묻는 질문",
    "",
    "### DZ401로 통닭이 되나요?",
    "",
    "아니요.",
    "",
  ].join("\n");
  fs.writeFileSync(path.join(dir, "en.md"), en, "utf8");
  fs.writeFileSync(path.join(dir, "ko.md"), ko, "utf8");

  const coupangRow = (id, name, price) => ({
    productId: id,
    productName: name,
    productPrice: price,
    productUrl: `https://link.coupang.com/re/AFFSDP?lptag=AF0000000&pageKey=${id}`,
    productImage: `https://ads-partners.coupang.com/image1/junk-${id}.jpg`,
    categoryName: "에어프라이어",
  });
  const JUNK = [
    coupangRow("1", "에어프라이어 종이 호일 듀얼존 8.1x5.5인치 Ninja Foodi DZ201 DZ401", 33000),
    coupangRow("2", "Foodi DZ401 10QT 듀얼존 에어프라이어용 고무 범퍼가 있는 교체용 그릴 팬 식기세척기 사용 가능", 34700),
  ];
  const seenCoupangKeywords = [];
  const fetchImpl = async (url) => {
    const u = String(url);
    if (u.includes("api-gateway.coupang.com")) {
      seenCoupangKeywords.push(new URL(u).searchParams.get("keyword"));
      return jsonResponse({ rCode: "0", data: { productData: JUNK } });
    }
    if (u.includes("api-sg.aliexpress.com")) {
      return jsonResponse({ resp_result: { resp_code: 405, resp_msg: "The result is empty" } });
    }
    return new Response("not found", { status: 404 });
  };

  const out = await enrichPostWithAffiliateProducts(slug, {
    rootDir: root,
    env: ENV,
    fetchImpl,
    now: new Date("2026-12-25T01:30:10Z"),
  });
  assert.equal(out.locales.en.status, "already_present");
  assert.equal(out.locales.ko.status, "no_relevant_products");
  // Top-level status mirrors the first locale (en), so the KO outcome is read
  // from out.locales.ko — it must not be "enriched" or "api_error".
  assert.equal(out.status, "already_present");
  assert.ok(seenCoupangKeywords.includes("에어프라이어"), "KO category fallback query must still be 에어프라이어");
  assert.ok(seenCoupangKeywords.includes("Ninja Foodi Dual Zone DZ401"), "KO model query must be tried first");

  const koAfter = fs.readFileSync(path.join(dir, "ko.md"), "utf8");
  assert.equal(countAffiliateLinks(koAfter), 0, "KO draft must stay link-free when only accessories are returned");
  assert.ok(!koAfter.includes("구매 정보"), "no 구매 정보 block may be written for accessory listings");
  assert.ok(!koAfter.includes("link.coupang.com"), "no Coupang accessory link may be re-injected");
  assert.ok(koAfter.includes("> **제휴 고지:**"), "top disclosure stays in place");
  assert.ok(koAfter.includes("draft: true"));

  const draftGate = auditAffiliateMonetization(root, slug, "draft", { env: ENV });
  assert.deepEqual(draftGate.errors, []);
  assert.ok(draftGate.warnings.some((w) => /ko\.md.*no Coupang Partners \/ AliExpress affiliate link/.test(w)));

  const publishGate = auditAffiliateMonetization(root, slug, "publish", { env: ENV });
  assert.equal(publishGate.errors.length, 1, "only the KO edition blocks at publish");
  assert.match(publishGate.errors[0], /ko\.md: no Coupang Partners \/ AliExpress affiliate link/);
  assert.match(publishGate.errors[0], /enrichment keys are configured but no partner listing was injected/);
}

// ── 12. No relevant EN main unit → untouched EN + publish gate blocks (safe defer) ──
{
  // Replays the 2026-12-25 state after removing the mismatched Where to buy
  // sections: KO already carries Coupang links, EN is empty, and AliExpress only
  // answers with the two junk listings. The draft must stay without an EN
  // Where to buy block, and the publish-phase gate must refuse the EN edition
  // (publish-draft.mjs: integrity gate → next draft / skipped with integrity-gate).
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "aipick-washing-"));
  const slug = "2026-washing-machines-model-deep-dive";
  const dir = path.join(root, "content", "posts", slug);
  fs.mkdirSync(dir, { recursive: true });
  const disclosureEn =
    "> **Affiliate disclosure:** This article includes AliExpress affiliate links. If you buy through them, AI Pick & Report may earn a commission at no extra cost to you. Product listings and official product images below, when present, were retrieved from the partner APIs on 24 December 2026; prices and availability change often.";
  const en = [
    "---",
    "title: 'Samsung Bespoke AI Grande WF80H21BDW: 21 kg Front-Load Noise, Smart Cycles, and Winter Laundry Math'",
    "description: 'Samsung WF80H21BDW 21 kg drum washer specs checked 24 December 2026.'",
    "contentProfile: model-deep-dive",
    "topicId: washing-machines",
    "modelPickBrand: Samsung",
    "modelPickName: Bespoke AI Grande WF80H21BDW",
    "draft: true",
    "automationBuffer: true",
    "---",
    "",
    disclosureEn,
    "",
    "## Why the WF80H21BDW matters",
    "",
    "Body text.",
    "",
    "## FAQ",
    "",
    "### Is it a drum washer?",
    "",
    "Yes.",
    "",
  ].join("\n");
  const ko = [
    "---",
    "title: '삼성 비스포크 AI 그란데 WF80H21BDW: 21kg 드럼 세탁기'",
    "description: '삼성 WF80H21BDW 21kg 드럼 세탁기 스펙 정리.'",
    "contentProfile: model-deep-dive",
    "topicId: washing-machines",
    "modelPickBrand: Samsung",
    "modelPickName: Bespoke AI Grande WF80H21BDW",
    "draft: true",
    "automationBuffer: true",
    "---",
    "",
    "> **제휴 고지:** 이 글에는 쿠팡 파트너스 제휴 링크가 포함되어 있으며 수수료를 받을 수 있습니다.",
    "",
    "## 구매 정보: Samsung Bespoke AI Grande WF80H21BDW",
    "",
    "### 1. 삼성 Bespoke AI Grande WF80H21BDW 21kg 드럼세탁기 — 1,090,000원",
    "",
    '<p><a href="https://link.coupang.com/re/AFFSDP?lptag=AF0000000&pageKey=1" target="_blank" rel="sponsored nofollow noopener"><strong>쿠팡에서 현재 가격 보기 →</strong></a></p>',
    "",
    "## 자주 묻는 질문",
    "",
    "### 드럼 세탁기인가요?",
    "",
    "네.",
    "",
  ].join("\n");
  fs.writeFileSync(path.join(dir, "en.md"), en, "utf8");
  fs.writeFileSync(path.join(dir, "ko.md"), ko, "utf8");

  const aliRow = (id, title) => ({
    product_id: id,
    product_title: title,
    promotion_link: `https://s.click.aliexpress.com/e/_junk-${id}`,
    product_main_image_url: `https://ae-pic-a1.aliexpress-media.com/kf/junk-${id}.jpg`,
    target_sale_price: "15.02",
    target_sale_price_currency: "USD",
  });
  const JUNK = [
    aliRow("1", "For Detergent Drawer Box for Midea for LittleSwan, Washing Machine Laundry Soap Liquid Dispenser Tray"),
    aliRow("2", "Replacement Drain Pump Motor PX-2-35 for LittleSwan, Midea, TCL, Galanz, Haier Washing Machine"),
  ];
  const seenQueries = [];
  const fetchImpl = async (url) => {
    const u = String(url);
    if (u.includes("api-gateway.coupang.com")) {
      return jsonResponse({ rCode: "0", data: { productData: [] } });
    }
    if (u.includes("api-sg.aliexpress.com")) {
      seenQueries.push(new URL(u).searchParams.get("keywords"));
      return jsonResponse({ resp_result: { resp_code: 200, result: { products: JUNK } } });
    }
    return new Response("not found", { status: 404 });
  };

  const out = await enrichPostWithAffiliateProducts(slug, {
    rootDir: root,
    env: ENV,
    fetchImpl,
    now: new Date("2026-12-25T01:30:10Z"),
  });
  assert.equal(out.locales.ko.status, "already_present");
  assert.equal(out.locales.en.status, "no_relevant_products");
  assert.equal(out.status, "no_relevant_products");
  assert.ok(seenQueries.includes("fully automatic washing machine"), "EN fallback must use the main-unit query");
  assert.ok(!seenQueries.includes("washing machine"), "bare \"washing machine\" must not be queried any more");

  const enAfter = fs.readFileSync(path.join(dir, "en.md"), "utf8");
  assert.equal(countAffiliateLinks(enAfter), 0, "EN draft must stay link-free when only junk is returned");
  assert.ok(!enAfter.includes("Where to buy"), "no Where to buy block may be written for junk products");
  assert.ok(enAfter.includes("> **Affiliate disclosure:**"), "top disclosure stays in place");
  assert.ok(enAfter.includes("draft: true"));

  const draftGate = auditAffiliateMonetization(root, slug, "draft", { env: ENV });
  assert.deepEqual(draftGate.errors, []);
  assert.ok(draftGate.warnings.some((w) => /en\.md.*no Coupang Partners \/ AliExpress affiliate link/.test(w)));

  const publishGate = auditAffiliateMonetization(root, slug, "publish", { env: ENV });
  assert.equal(publishGate.errors.length, 1, "only the EN edition blocks at publish");
  assert.match(publishGate.errors[0], /en\.md: no Coupang Partners \/ AliExpress affiliate link/);
  assert.match(publishGate.errors[0], /enrichment keys are configured but no partner listing was injected/);
}

// ── 13. EN air-fryers off-intent guard (live 2026-12-24/25 DZ401 draft) ─────
{
  // The two listings attached to the 2026-air-fryers-model-deep-dive EN draft
  // (Ninja Foodi Dual Zone DZ401) were accessories/replacement parts: a grille
  // pan with rubber bumpers and a glass liner with tray bowl. Both matched
  // "Ninja" + "DZ401", so the model-mode guard is what keeps them out.
  const AIR_FRYER_PRODUCTS = [
    { name: "AC39-Dishwasher Safe Replacement Grille Pan With Rubber Bumpers For Ninja Foodi DZ401 DZ550 10QT Dualzone Dual Zone Air Fryer" },
    { name: "Glass Air Fryer Liner With Lid, Tray Bowl For Ninja Dual Basket Air Fryers DZ401 DZ550 SL401- Borosilicate Material" },
    { name: "Air Fryer Paper Liners, 100 Pcs Disposable Parchment Paper for Ninja Dual Air Fryer DZ401" },
    { name: "Silicone Air Fryer Pot Reusable Basket Liner for Ninja Foodi DZ401" },
    { name: "Air Fryer Replacement Basket for Ninja DZ401 Dual Zone Air Fryer" },
    { name: "Air Fryer Rack Stainless Steel Dehydrator Rack Skewers for Ninja Foodi DZ401" },
    { name: "Air Fryer Magnetic Cheat Sheet Cooking Times Reference Magnet" },
    { name: "Digital Meat Thermometer Probe for Air Fryer Kitchen Cooking" },
    { name: "Air Fryer Dust Cover Waterproof Protective Cover for Ninja DZ401" },
    { name: "Air Fryer Cleaning Brush Sponge" },
    { name: "For Ninja Foodi DZ401 Air Fryer Accessories Kit" },
    { name: "Ninja Foodi Dual Zone DZ401 Air Fryer, 8 Quart, 2 Independent Baskets" },
    { name: "Ninja Foodi 6-in-1 8 qt 2 Basket Air Fryer (DZ401) with DualZone Technology" },
    { name: "Ninja AF101 Air Fryer, 4-Quart, Black" },
    { name: "COSORI Air Fryer Oven 12-in-1, 12L" },
    { name: "Instant Vortex Plus 6QT Air Fryer Oven with EvenCrisp" },
    { name: "Tefal Easy Fry 2-in-1 Air Fryer 4.2L" },
    { name: "Air Fryer 8 Qt with Visible Window, Digital Touchscreen, 8 Presets, Dishwasher-Safe Basket" },
  ];
  const airPicked = selectRelevantProducts(AIR_FRYER_PRODUCTS, "air fryer oven", {
    blockedTerms: topicBlockedTerms("air-fryers"),
  });
  assert.deepEqual(
    airPicked.map((p) => p.name),
    [
      AIR_FRYER_PRODUCTS[14].name,
      AIR_FRYER_PRODUCTS[15].name,
      AIR_FRYER_PRODUCTS[11].name,
      AIR_FRYER_PRODUCTS[12].name,
      AIR_FRYER_PRODUCTS[13].name,
      AIR_FRYER_PRODUCTS[16].name,
      AIR_FRYER_PRODUCTS[17].name,
    ],
    "air-fryers: only air fryer main units survive; liners, grille pan, racks, covers and accessory kits are blocked",
  );
  // "dishwasher safe" stays allowed (main-unit feature line); the two live
  // mismatches are caught by replacement / grille pan / bumper / liner instead.
  assert.equal(airPicked.some((p) => /Dishwasher-Safe Basket/.test(p.name)), true);
  assert.equal(airPicked.some((p) => /AC39|Glass Air Fryer Liner/.test(p.name)), false);

  // Model mode (Ninja Foodi Dual Zone DZ401): without the guard both live
  // accessory listings would pass (Ninja + DZ401 code); with the guard only
  // the real fryer main units stay.
  const airModelOpts = {
    modelMode: true,
    brandTokens: ["ninja"],
    modelTokens: ["foodi", "dual", "zone", "dz401"],
    codeTokens: ["dz401"],
    categoryTerms: ["air fryer", "air fryer oven", "dual basket air fryer"],
  };
  const airModelAll = selectRelevantProducts(
    AIR_FRYER_PRODUCTS,
    "Ninja Foodi Dual Zone DZ401",
    airModelOpts,
  ).map((p) => p.name);
  assert.ok(airModelAll.includes(AIR_FRYER_PRODUCTS[0].name), "precondition: the grille pan matches Ninja + DZ401 without the guard");
  assert.ok(airModelAll.includes(AIR_FRYER_PRODUCTS[1].name), "precondition: the glass liner matches Ninja + DZ401 without the guard");
  const airModelPicked = selectRelevantProducts(AIR_FRYER_PRODUCTS, "Ninja Foodi Dual Zone DZ401", {
    ...airModelOpts,
    blockedTerms: topicBlockedTerms("air-fryers"),
  });
  assert.deepEqual(
    airModelPicked.map((p) => p.name),
    [AIR_FRYER_PRODUCTS[11].name, AIR_FRYER_PRODUCTS[12].name],
    "air-fryers model mode: Ninja+DZ401 accessories and replacement parts are blocked; the two real DZ401 units stay",
  );

  // EN category query + category terms (2026-12-25 rework).
  const airQ = buildAffiliateQueries({ title: "x", topicId: "air-fryers", tags: [] }, "en");
  assert.deepEqual(airQ.primary, ["air fryer oven"]);
  const airKoQ = buildAffiliateQueries({ title: "x", topicId: "air-fryers", tags: [] }, "ko");
  assert.deepEqual(airKoQ.primary, ["에어프라이어"], "KO query stays unchanged");
  const modelAirQ = buildAffiliateQueries(
    { modelPickBrand: "Ninja", modelPickName: "Foodi Dual Zone DZ401", topicId: "air-fryers", title: "x", tags: [] },
    "en",
  );
  assert.deepEqual(modelAirQ.primary, ["Ninja Foodi Dual Zone DZ401", "Ninja air fryer oven", "Foodi Dual Zone DZ401"]);
  assert.deepEqual(modelAirQ.fallback, ["air fryer oven"]);
}

// ── 13b. dishwashers EN: main-unit guard vs model-identity guard ────────────
{
  // The category (non-model) guard keeps both 24-inch built-in main units.
  // Under the #780 model deep-dive brand/model guard they do NOT pass as the
  // Bosch 800 Series SHPM88Z75N: the category fallback is filtered by brand /
  // model identity too, so the EN edition stays link-free (fail-closed) until
  // a Bosch SHPM88Z75N listing is found.
  const DISH_EN_LIVE = [
    { name: "24 Inch Built-In Dishwasher, 16 Place Settings Stainless Steel Dish Washer, Smart Touch, Energy Efficient, Ultra Quiet 42dB" },
    { name: "24 Inch Built-in Dishwasher,Stainless Steel Tall Tub Dishwasher,Energy Efficient Quiet Household Dishwasher for Kitchen" },
  ];
  const dishLivePicked = selectRelevantProducts(DISH_EN_LIVE, "built-in dishwasher", {
    blockedTerms: topicBlockedTerms("dishwashers"),
  });
  assert.deepEqual(
    dishLivePicked.map((p) => p.name),
    DISH_EN_LIVE.map((p) => p.name),
    "dishwashers EN: both 24-inch built-in main units stay under the guard",
  );
  // Model mode (Bosch 800 Series SHPM88Z75N) still rejects them: no Bosch
  // brand/model match, so the exact-model tier never injects a look-alike.
  const dishModelOpts = {
    modelMode: true,
    brandTokens: ["bosch"],
    modelTokens: ["800", "shpm88z75n"],
    codeTokens: ["800", "shpm88z75n"],
    categoryTerms: ["dishwasher", "built-in dishwasher"],
  };
  assert.equal(
    selectRelevantProducts(DISH_EN_LIVE, "Bosch built-in dishwasher", {
      ...dishModelOpts,
      blockedTerms: topicBlockedTerms("dishwashers"),
    }).length,
    0,
    "dishwashers model mode: a non-Bosch 24-inch unit is not an exact-model match",
  );
}

// ── 13c. KO dishwashers small-size guard (live 2026-12-24 KO draft, issue #780) ──
{
  // 2026-dishwashers-model-deep-dive/ko.md is the Bosch 800 Series SHPM88Z75N
  // (24-inch built-in, 16 place settings). Its two Coupang cards were both
  // "마이디어 자동문열림 … 식기세척기 6인용" — brand, capacity and class differ
  // from the article subject, so [몰리 판정] (issue #780, 2026-12-25 09:50:51
  // KST) removed them: the category fallback is for same-size, same-class main
  // units only. The KO guard blocks small/6-place units and keeps full-size
  // 12/14/16인용 built-in titles (digit boundary: 16인용 contains "6인용").
  const KO_DISH_SMALL = [
    { name: "마이디어 자동문열림 식기세척기 6인용, 화이트, MDWMT0601W-AE-KR, 방문설치" },
    { name: "마이디어 자동문열림 UV 램프 식기세척기 6인용, 화이트, MDWMT0601W-WINE-KR, 방문설치" },
    { name: "쿠쿠 미니 식기세척기 3인용 CDW-C3050W" },
    { name: "카운터탑 식기세척기 5인용 무설치" },
    { name: "소형 탁상 식기세척기 4인용" },
  ];
  const KO_DISH_FULL = [
    { name: "보쉬 800 시리즈 빌트인 식기세척기 16인용 SHPM88Z75N" },
    { name: "보쉬 빌트인 식기세척기 12인용" },
    { name: "LG 디오스 빌트인 식기세척기 14인용" },
    { name: "보쉬 24인치 빌트인 식기세척기 16 인용" },
  ];
  const koDishPicked = selectRelevantProducts([...KO_DISH_SMALL, ...KO_DISH_FULL], "식기세척기", {
    blockedTerms: topicBlockedTerms("dishwashers"),
  });
  assert.deepEqual(
    koDishPicked.map((p) => p.name),
    KO_DISH_FULL.map((p) => p.name),
    "KO dishwashers: 6/3/5/4인용 미니·카운터탑·무설치·소형·탁상 units are blocked; 12/14/16인용 24인치 built-in units stay",
  );
  // Precondition: without the guard every KO small listing would match 식기세척기.
  assert.equal(
    selectRelevantProducts(KO_DISH_SMALL, "식기세척기", { blockedTerms: [] }).length,
    KO_DISH_SMALL.length,
    "precondition: without the guard every KO small dishwasher listing would match",
  );
  for (const keep of ["빌트인", "12인용", "14인용", "16인용", "24인치"]) {
    assert.ok(!topicBlockedTerms("dishwashers").includes(keep), `full-size word "${keep}" must never be blocked`);
  }
  // The EN guard rows are not affected by the KO additions (en.md keeps its two
  // 24-inch built-in main units).
  const dishEnNames = [
    { name: "24 Inch Built-In Dishwasher, 16 Place Settings Stainless Steel Dish Washer, Smart Touch, Energy Efficient, Ultra Quiet 42dB" },
    { name: "24 Inch Built-in Dishwasher,Stainless Steel Tall Tub Dishwasher,Energy Efficient Quiet Household Dishwasher for Kitchen" },
  ];
  assert.equal(
    selectRelevantProducts(dishEnNames, "built-in dishwasher", {
      blockedTerms: topicBlockedTerms("dishwashers"),
    }).length,
    2,
    "dishwashers EN main units stay allowed after the KO guard additions",
  );
}

// ── 13d. KO dishwashers: small-unit-only Coupang results → untouched KO + safe defer ──
{
  // Replays the 2026-12-25 state after removing the two Midea 6인용 cards from
  // 2026-dishwashers-model-deep-dive/ko.md: EN already carries its two links,
  // KO is link-free, and Coupang answers only with the 6인용 listings while
  // AliExpress returns nothing for KO. KO must stay untouched and the publish
  // gate must refuse the KO edition (fail-closed defer).
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "aipick-dishwasher-ko-"));
  const slug = "2026-dishwashers-model-deep-dive";
  const dir = path.join(root, "content", "posts", slug);
  fs.mkdirSync(dir, { recursive: true });
  const en = [
    "---",
    "title: 'Bosch 800 Series SHPM88Z75N: 16 Place Settings, 42 dB(A), Water Use Per Cycle and Winter Night Dishes'",
    "description: 'Bosch SHPM88Z75N built-in specs, 16 place settings, 42 dB, CrystalDry and water use — checked 24 December 2026.'",
    "contentProfile: model-deep-dive",
    "topicId: dishwashers",
    "modelPickBrand: Bosch",
    "modelPickName: 800 Series SHPM88Z75N",
    "draft: true",
    "automationBuffer: true",
    "---",
    "",
    "> **Affiliate disclosure:** This article includes AliExpress affiliate links. If you buy through them, AI Pick & Report may earn a commission at no extra cost to you. Product listings and official product images below, when present, were retrieved from the partner APIs on 24 December 2026; prices and availability change often.",
    "",
    "## Where to buy: Bosch 800 Series SHPM88Z75N",
    "",
    "### 1. Bosch 800 Series SHPM88Z75N 24-inch Built-In Dishwasher — $1,099",
    "",
    '<p><a href="https://s.click.aliexpress.com/e/_en-dishwashers" target="_blank" rel="sponsored nofollow noopener"><strong>Check the current price on AliExpress →</strong></a></p>',
    "",
    "## FAQ",
    "",
    "### Is a disposer connection required?",
    "",
    "No.",
    "",
  ].join("\n");
  const ko = [
    "---",
    "title: '보쉬 800 시리즈 SHPM88Z75N: 인원수, 42 dB(A), 사이클당 물 사용량과 겨울 밤 설거지'",
    "description: '보쉬 SHPM88Z75N 빌트인 스펙·16인분·42 dB·크리스탈드라이·사이클당 물 사용·18인치와 비교—2026년 12월 24일 확인.'",
    "contentProfile: model-deep-dive",
    "topicId: dishwashers",
    "modelPickBrand: Bosch",
    "modelPickName: 800 Series SHPM88Z75N",
    "draft: true",
    "automationBuffer: true",
    "---",
    "",
    "> **제휴 고지:** 이 글에는 쿠팡 파트너스 제휴(어필리에이트) 링크가 포함되어 있으며, 링크를 통해 구매하시면 추가 비용 없이 AI Pick & Report가 일정액의 수수료를 받을 수 있습니다. 아래 제품 정보와 공식 상품 이미지는 해당 목록이 있는 경우 2026년 12월 24일 제휴 API에서 조회한 판매 목록이며 가격·재고는 수시로 바뀝니다. 제품 선정은 수수료율이 아니라 공개 스펙과 표시 가격을 기준으로 했습니다.",
    "",
    "## 2026년 말에도 SHPM88Z75N이 빌트인 업그레이드 축인 이유",
    "",
    "본문.",
    "",
    "## 자주 묻는 질문",
    "",
    "### SHPM88Z75N은 디스포저 연결이 필수인가요?",
    "",
    "아니요.",
    "",
  ].join("\n");
  fs.writeFileSync(path.join(dir, "en.md"), en, "utf8");
  fs.writeFileSync(path.join(dir, "ko.md"), ko, "utf8");

  const coupangRow = (id, name, price) => ({
    productId: id,
    productName: name,
    productPrice: price,
    productUrl: `https://link.coupang.com/re/AFFSDP?lptag=AF0000000&pageKey=${id}`,
    productImage: `https://ads-partners.coupang.com/image1/junk-${id}.jpg`,
    categoryName: "식기세척기",
  });
  const JUNK = [
    coupangRow("1", "마이디어 자동문열림 식기세척기 6인용, 화이트, MDWMT0601W-AE-KR, 방문설치", 429000),
    coupangRow("2", "마이디어 자동문열림 UV 램프 식기세척기 6인용, 화이트, MDWMT0601W-WINE-KR, 방문설치", 479000),
  ];
  const seenCoupangKeywords = [];
  const fetchImpl = async (url) => {
    const u = String(url);
    if (u.includes("api-gateway.coupang.com")) {
      seenCoupangKeywords.push(new URL(u).searchParams.get("keyword"));
      return jsonResponse({ rCode: "0", data: { productData: JUNK } });
    }
    if (u.includes("api-sg.aliexpress.com")) {
      return jsonResponse({ resp_result: { resp_code: 405, resp_msg: "The result is empty" } });
    }
    return new Response("not found", { status: 404 });
  };

  const out = await enrichPostWithAffiliateProducts(slug, {
    rootDir: root,
    env: ENV,
    fetchImpl,
    now: new Date("2026-12-25T01:30:10Z"),
  });
  assert.equal(out.locales.en.status, "already_present");
  assert.equal(out.locales.ko.status, "no_relevant_products");
  assert.equal(out.status, "already_present");
  assert.ok(seenCoupangKeywords.includes("식기세척기"), "KO category fallback query must still be 식기세척기");
  assert.ok(seenCoupangKeywords.includes("Bosch 800 Series SHPM88Z75N"), "KO model query must be tried first");

  const koAfter = fs.readFileSync(path.join(dir, "ko.md"), "utf8");
  assert.equal(countAffiliateLinks(koAfter), 0, "KO draft must stay link-free when only small units are returned");
  assert.ok(!koAfter.includes("구매 정보"), "no 구매 정보 block may be written for small-unit listings");
  assert.ok(!koAfter.includes("link.coupang.com"), "no Coupang 6인용 link may be re-injected");
  assert.ok(koAfter.includes("해당 목록이 있는 경우"), "top disclosure keeps the when-present wording");
  assert.ok(koAfter.includes("draft: true"));

  const draftGate = auditAffiliateMonetization(root, slug, "draft", { env: ENV });
  assert.deepEqual(draftGate.errors, []);
  assert.ok(draftGate.warnings.some((w) => /ko\.md.*no Coupang Partners \/ AliExpress affiliate link/.test(w)));

  const publishGate = auditAffiliateMonetization(root, slug, "publish", { env: ENV });
  assert.equal(publishGate.errors.length, 1, "only the KO edition blocks at publish");
  assert.match(publishGate.errors[0], /ko\.md: no Coupang Partners \/ AliExpress affiliate link/);
  assert.match(publishGate.errors[0], /enrichment keys are configured but no partner listing was injected/);
}

// ── 14. air-fryers EN: no main unit returned → untouched EN + publish gate blocks ──
{
  // Replays the 2026-12-25 state after removing the two accessory cards from
  // 2026-air-fryers-model-deep-dive/en.md: KO already carries Coupang links, EN
  // is link-free, and AliExpress answers only with the accessory listings.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "aipick-airfryer-"));
  const slug = "2026-air-fryers-model-deep-dive";
  const dir = path.join(root, "content", "posts", slug);
  fs.mkdirSync(dir, { recursive: true });
  const disclosureEn =
    "> **Affiliate disclosure:** This article includes AliExpress affiliate links. If you buy through them, AI Pick & Report may earn a commission at no extra cost to you. Product listings and official product images below, when present, were retrieved from the partner APIs on 24 December 2026; prices and availability change often.";
  const en = [
    "---",
    "title: 'Ninja Foodi Dual Zone DZ401: Two 4-Qt Baskets, 1690 W'",
    "description: 'Ninja DZ401 dual-zone specs checked 24 December 2026.'",
    "contentProfile: model-deep-dive",
    "topicId: air-fryers",
    "modelPickBrand: Ninja",
    "modelPickName: Foodi Dual Zone DZ401",
    "draft: true",
    "automationBuffer: true",
    "---",
    "",
    disclosureEn,
    "",
    "## Why the DZ401 wins dual-basket searches",
    "",
    "Body text.",
    "",
    "## FAQ",
    "",
    "### Can it cook a whole chicken?",
    "",
    "No.",
    "",
  ].join("\n");
  const ko = [
    "---",
    "title: '닌자 푸디 듀얼존 DZ401: 4쿼트 바스켓 두 개, 1690W'",
    "description: '닌자 DZ401 듀얼존 스펙 정리.'",
    "contentProfile: model-deep-dive",
    "topicId: air-fryers",
    "modelPickBrand: Ninja",
    "modelPickName: Foodi Dual Zone DZ401",
    "draft: true",
    "automationBuffer: true",
    "---",
    "",
    "> **제휴 고지:** 이 글에는 쿠팡 파트너스 제휴 링크가 포함되어 있으며 수수료를 받을 수 있습니다.",
    "",
    "## 구매 정보: Ninja Foodi Dual Zone DZ401",
    "",
    "### 1. 닌자 푸디 듀얼존 DZ401 에어프라이어 8쿼트 — 329,000원",
    "",
    '<p><a href="https://link.coupang.com/re/AFFSDP?lptag=AF0000000&pageKey=1" target="_blank" rel="sponsored nofollow noopener"><strong>쿠팡에서 현재 가격 보기 →</strong></a></p>',
    "",
    "## 자주 묻는 질문",
    "",
    "### 통닭이 되나요?",
    "",
    "아니요.",
    "",
  ].join("\n");
  fs.writeFileSync(path.join(dir, "en.md"), en, "utf8");
  fs.writeFileSync(path.join(dir, "ko.md"), ko, "utf8");

  const aliRow = (id, title) => ({
    product_id: id,
    product_title: title,
    promotion_link: `https://s.click.aliexpress.com/e/_junk-${id}`,
    product_main_image_url: `https://ae-pic-a1.aliexpress-media.com/kf/junk-${id}.jpg`,
    target_sale_price: "22.32",
    target_sale_price_currency: "USD",
  });
  const JUNK = [
    aliRow("1", "AC39-Dishwasher Safe Replacement Grille Pan With Rubber Bumpers For Ninja Foodi DZ401 DZ550 10QT Dualzone Dual Zone Air Fryer"),
    aliRow("2", "Glass Air Fryer Liner With Lid, Tray Bowl For Ninja Dual Basket Air Fryers DZ401 DZ550 SL401- Borosilicate Material"),
  ];
  const seenQueries = [];
  const fetchImpl = async (url) => {
    const u = String(url);
    if (u.includes("api-gateway.coupang.com")) {
      return jsonResponse({ rCode: "0", data: { productData: [] } });
    }
    if (u.includes("api-sg.aliexpress.com")) {
      seenQueries.push(new URL(u).searchParams.get("keywords"));
      return jsonResponse({ resp_result: { resp_code: 200, result: { products: JUNK } } });
    }
    return new Response("not found", { status: 404 });
  };

  const out = await enrichPostWithAffiliateProducts(slug, {
    rootDir: root,
    env: ENV,
    fetchImpl,
    now: new Date("2026-12-25T01:30:10Z"),
  });
  assert.equal(out.locales.ko.status, "already_present");
  assert.equal(out.locales.en.status, "no_relevant_products");
  assert.equal(out.status, "no_relevant_products");
  assert.ok(seenQueries.includes("air fryer oven"), "EN fallback must use the main-unit query");
  assert.ok(!seenQueries.includes("air fryer"), "bare \"air fryer\" must not be queried any more");

  const enAfter = fs.readFileSync(path.join(dir, "en.md"), "utf8");
  assert.equal(countAffiliateLinks(enAfter), 0, "EN draft must stay link-free when only accessories are returned");
  assert.ok(!enAfter.includes("Where to buy"), "no Where to buy block may be written for accessory listings");
  assert.ok(enAfter.includes("> **Affiliate disclosure:**"), "top disclosure stays in place");
  assert.ok(enAfter.includes("draft: true"));

  const draftGate = auditAffiliateMonetization(root, slug, "draft", { env: ENV });
  assert.deepEqual(draftGate.errors, []);
  assert.ok(draftGate.warnings.some((w) => /en\.md.*no Coupang Partners \/ AliExpress affiliate link/.test(w)));

  const publishGate = auditAffiliateMonetization(root, slug, "publish", { env: ENV });
  assert.equal(publishGate.errors.length, 1, "only the EN edition blocks at publish");
  assert.match(publishGate.errors[0], /en\.md: no Coupang Partners \/ AliExpress affiliate link/);
  assert.match(publishGate.errors[0], /enrichment keys are configured but no partner listing was injected/);
}

// ── 15. EN washing-machines root defence (live 2026-12-25 publish-slot ddbdd64e) ──
{
  // After PR #29 the category query was already "fully automatic washing
  // machine", yet the 2026-12-25 publish-slot run re-injected two fruit and
  // vegetable WASHING MACHINES into the WF80H21BDW deep-dive. The topic now
  // requires a home-laundry word in the title and blocks food-processing terms.
  const WASH_REINJECTED = [
    { name: "Fully Automatic Citrus Fruit Mango & Vegetable Grading Washing Sorting Machine with 304 Stainless Steel High Capacity" },
    { name: "Fully Automatic Integrated Fruit and Vegetable Washing, Peeling, Drying Production Line Machine" },
    { name: "Industrial Fruit Vegetable Washing Machine Sorting Grading Production Line" },
    { name: "Commercial Meat Washing Machine" },
    { name: "Food Processing Vegetable Washing Machine with Peeling" },
  ];
  const WASH_HOME_UNITS = [
    { name: "Fully Automatic Washing Machine 10kg Front Load Drum Washer for Home" },
    { name: "Fully Automatic Washing Machine Household Large Capacity 12KG" },
    { name: "Samsung 21kg Bespoke AI Grande WF80H21BDW Front Load Washing Machine" },
    { name: "Sharp 10kg Top Load Washing Machine ES-T10DF" },
    { name: "LG Tromm 21kg Front Load Drum Washer F21VDSKR" },
  ];
  const WASH_ALL = [...WASH_REINJECTED, ...WASH_HOME_UNITS];
  const washQuery = "fully automatic washing machine";
  const washBlocked = topicBlockedTerms("washing-machines");
  const washRequired = topicRequiredTerms("washing-machines", "en");
  assert.ok(washRequired.includes("laundry") && washRequired.includes("washer") && washRequired.includes("washing machine"));
  assert.deepEqual(topicRequiredTerms("washing-machines", "ko"), [], "KO washing-machines has no required terms (Coupang KO names unchanged)");

  // Precondition: without the guard the food-processing machines share "fully
  // automatic" + "washing" and would pass.
  const washUnguarded = selectRelevantProducts(WASH_ALL, washQuery).map((p) => p.name);
  assert.ok(washUnguarded.includes(WASH_REINJECTED[0].name));
  assert.ok(washUnguarded.includes(WASH_REINJECTED[1].name));
  // Required terms alone reject both fruit machines (no laundry/drum/washer word).
  const washRequiredOnly = selectRelevantProducts(WASH_ALL, washQuery, { requiredTerms: washRequired }).map((p) => p.name);
  assert.equal(washRequiredOnly.includes(WASH_REINJECTED[0].name), false, "fruit sorting machine has no household washer word");
  assert.equal(washRequiredOnly.includes(WASH_REINJECTED[1].name), false, "vegetable production line has no household washer word");
  // Blocked terms catch a "washing machine" combined with food-processing words.
  for (const bad of ["fruit", "vegetable", "citrus", "mango", "peeling", "sorting", "grading", "production line", "meat", "dish", "industrial", "commercial"]) {
    assert.ok(washBlocked.includes(bad), `washing-machines must block "${bad}"`);
  }
  const washPicked = selectRelevantProducts(WASH_ALL, washQuery, { blockedTerms: washBlocked, requiredTerms: washRequired });
  assert.deepEqual(
    washPicked.map((p) => p.name),
    [WASH_HOME_UNITS[0].name, WASH_HOME_UNITS[1].name, WASH_HOME_UNITS[2].name, WASH_HOME_UNITS[3].name],
    "washing-machines EN: fruit/vegetable washing machines are blocked; household washers survive (LG Tromm has no 'washing machine' query token in the category query)",
  );
}

// ── 16. EN refrigerators root defence (live 2026-12-25 publish-slot ddbdd64e) ──
{
  // The RF29BB8600 deep-dive got a "French Quotes" wall decal because it
  // carried the query word "french". A refrigerator listing must now name
  // refrigerator/fridge itself, and wall/decal terms are blocked.
  const FRIDGE_JUNK = [
    { name: "Good Appetite Wall Decal Dining Room Kitchen Restaurant French Quotes Home Decoration Vinyl Wall Stickers Flower Art Mural 1548" },
    { name: "French Country Vintage Wall Art Poster Kitchen Dining Room Decor" },
    { name: "French Bread Baking Pan Non-Stick" },
    { name: "Refrigerator Peptide Box with 12/15 Compartments for Insulin Glp1 Vial Storage" },
    { name: "Pokemon Card Refrigerator Magnet" },
  ];
  const FRIDGE_HOME_UNITS = [
    { name: "French Door Refrigerator 500L Four Door Inverter Compressor Stainless Steel" },
    { name: "Samsung 4-Door French Door Refrigerator 900L Family Hub Energy Grade 1" },
    { name: "Samsung 29 cu ft Smart Bespoke 4-Door French Door Refrigerator RF29BB8600" },
  ];
  const FRIDGE_ALL = [...FRIDGE_JUNK, ...FRIDGE_HOME_UNITS];
  const fridgeQuery = "french door refrigerator";
  const fridgeBlocked = topicBlockedTerms("refrigerators");
  const fridgeRequired = topicRequiredTerms("refrigerators", "en");
  assert.deepEqual(fridgeRequired, ["refrigerator", "fridge"], "refrigerators must require refrigerator/fridge — 'french' alone is not enough");
  assert.equal(fridgeRequired.includes("french"), false);
  assert.deepEqual(topicRequiredTerms("refrigerators", "ko"), []);
  for (const bad of ["decal", "sticker", "mural", "wall", "poster", "fruit", "vegetable"]) {
    assert.ok(fridgeBlocked.includes(bad), `refrigerators must block "${bad}"`);
  }
  // Precondition: without the guard the decal matches "french".
  const fridgeUnguarded = selectRelevantProducts(FRIDGE_ALL, fridgeQuery).map((p) => p.name);
  assert.ok(fridgeUnguarded.includes(FRIDGE_JUNK[0].name), "precondition: the decal rides the word 'french' without the guard");
  // Required terms alone reject every title that does not say refrigerator/fridge
  // (the decal, poster and baking pan) — the peptide box and Pokemon magnet say
  // "refrigerator" and are caught by the blocked terms instead.
  const fridgeRequiredOnly = selectRelevantProducts(FRIDGE_ALL, fridgeQuery, { requiredTerms: fridgeRequired }).map((p) => p.name);
  for (const junk of [FRIDGE_JUNK[0], FRIDGE_JUNK[1], FRIDGE_JUNK[2]]) {
    assert.equal(fridgeRequiredOnly.includes(junk.name), false, `identity guard must reject ${junk.name}`);
  }
  assert.equal(fridgeRequiredOnly.includes(FRIDGE_JUNK[3].name), true, "precondition: 'refrigerator' word alone is not enough — blocked terms catch the peptide box");
  const fridgePicked = selectRelevantProducts(FRIDGE_ALL, fridgeQuery, { blockedTerms: fridgeBlocked, requiredTerms: fridgeRequired });
  assert.deepEqual(fridgePicked.map((p) => p.name), FRIDGE_HOME_UNITS.map((p) => p.name));
  // Model mode (RF29BB8600): the decal has no brand/model/category hit either.
  const fridgeModelOpts = {
    modelMode: true,
    brandTokens: ["samsung", "삼성"],
    modelTokens: ["bespoke", "rf29bb8600"],
    codeTokens: ["rf29bb8600"],
    categoryTerms: ["refrigerator", "fridge", "french door refrigerator"],
  };
  assert.equal(
    selectRelevantProducts(FRIDGE_ALL, "Samsung french door refrigerator", {
      ...fridgeModelOpts,
      blockedTerms: fridgeBlocked,
      requiredTerms: fridgeRequired,
    }).length,
    1,
    "model mode keeps only the RF29BB8600 main unit",
  );
}

// ── 17. EN washing-machines / refrigerators: junk-only AliExpress → EN untouched, publish gate blocks ──
{
  // Replays the 2026-12-25 state after removing the re-injected sections:
  // KO already carries Coupang links, EN is link-free, and AliExpress answers
  // only with the junk listings for every EN query. EN must stay untouched and
  // the publish gate must refuse the EN edition (fail-closed defer).
  const replay = async (slug, enTitle, enDesc, topicId, brand, modelName, aliTitles, expectQuery) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "aipick-enroot-"));
    const dir = path.join(root, "content", "posts", slug);
    fs.mkdirSync(dir, { recursive: true });
    const disclosureEn =
      "> **Affiliate disclosure:** This article includes AliExpress affiliate links. If you buy through them, AI Pick & Report may earn a commission at no extra cost to you. Product listings and official product images below, when present, were retrieved from the partner APIs on 24 December 2026; prices and availability change often. Product selection follows published specs and listed prices — not commission rates.";
    const en = [
      "---",
      `title: '${enTitle}'`,
      `description: '${enDesc}'`,
      "contentProfile: model-deep-dive",
      `topicId: ${topicId}`,
      `modelPickBrand: ${brand}`,
      `modelPickName: ${modelName}`,
      "draft: true",
      "automationBuffer: true",
      "---",
      "",
      disclosureEn,
      "",
      "## Why this model matters",
      "",
      "Body text.",
      "",
      "## FAQ",
      "",
      "### Is it a home appliance?",
      "",
      "Yes.",
      "",
    ].join("\n");
    const ko = [
      "---",
      `title: '${enTitle} KO'`,
      `description: '${enDesc} KO'`,
      "contentProfile: model-deep-dive",
      `topicId: ${topicId}`,
      `modelPickBrand: ${brand}`,
      `modelPickName: ${modelName}`,
      "draft: true",
      "automationBuffer: true",
      "---",
      "",
      "> **제휴 고지:** 이 글에는 쿠팡 파트너스 제휴(어필리에이트) 링크가 포함되어 있으며, 링크를 통해 구매하시면 추가 비용 없이 AI Pick & Report가 일정액의 수수료를 받을 수 있습니다.",
      "",
      "## 구매 정보",
      "",
      `### 1. ${brand} ${modelName} — 999,000원`,
      "",
      '<p><a href="https://link.coupang.com/re/AFFSDP?lptag=AF0000000&pageKey=1" target="_blank" rel="sponsored nofollow noopener"><strong>쿠팡에서 현재 가격 보기 →</strong></a></p>',
      "",
      "## 자주 묻는 질문",
      "",
      "### 가정용인가요?",
      "",
      "네.",
      "",
    ].join("\n");
    fs.writeFileSync(path.join(dir, "en.md"), en, "utf8");
    fs.writeFileSync(path.join(dir, "ko.md"), ko, "utf8");

    const aliRow = (id, title) => ({
      product_id: id,
      product_title: title,
      promotion_link: `https://s.click.aliexpress.com/e/_junk-${id}`,
      product_main_image_url: `https://ae-pic-a1.aliexpress-media.com/kf/junk-${id}.jpg`,
      target_sale_price: "12.99",
      target_sale_price_currency: "USD",
    });
    const JUNK = aliTitles.map((t, i) => aliRow(String(i + 1), t));
    const seenQueries = [];
    const fetchImpl = async (url) => {
      const u = String(url);
      if (u.includes("api-gateway.coupang.com")) {
        return jsonResponse({ rCode: "0", data: { productData: [] } });
      }
      if (u.includes("api-sg.aliexpress.com")) {
        seenQueries.push(new URL(u).searchParams.get("keywords"));
        return jsonResponse({ resp_result: { resp_code: 200, result: { products: JUNK } } });
      }
      return new Response("not found", { status: 404 });
    };

    const out = await enrichPostWithAffiliateProducts(slug, {
      rootDir: root,
      env: ENV,
      fetchImpl,
      now: new Date("2026-12-25T01:30:10Z"),
    });
    assert.equal(out.locales.ko.status, "already_present");
    assert.equal(out.locales.en.status, "no_relevant_products");
    assert.ok(seenQueries.includes(expectQuery), `EN queries must include ${expectQuery}`);
    const enAfter = fs.readFileSync(path.join(dir, "en.md"), "utf8");
    assert.equal(countAffiliateLinks(enAfter), 0, "EN draft must stay link-free when only junk is returned");
    assert.ok(!enAfter.includes("Where to buy"), "no Where to buy block may be written for junk listings");
    assert.ok(enAfter.includes("> **Affiliate disclosure:**"));
    assert.ok(enAfter.includes("when present"));
    assert.ok(enAfter.includes("draft: true"));

    const draftGate = auditAffiliateMonetization(root, slug, "draft", { env: ENV });
    assert.deepEqual(draftGate.errors, []);
    assert.ok(draftGate.warnings.some((w) => /en\.md.*no Coupang Partners \/ AliExpress affiliate link/.test(w)));
    const publishGate = auditAffiliateMonetization(root, slug, "publish", { env: ENV });
    assert.equal(publishGate.errors.length, 1, "only the EN edition blocks at publish");
    assert.match(publishGate.errors[0], /en\.md: no Coupang Partners \/ AliExpress affiliate link/);
    assert.match(publishGate.errors[0], /enrichment keys are configured but no partner listing was injected/);
  };

  await replay(
    "2026-washing-machines-model-deep-dive",
    "Samsung Bespoke AI Grande WF80H21BDW: 21 kg Front-Load Noise and Winter Laundry Math",
    "Samsung WF80H21BDW 21 kg drum washer specs checked 24 December 2026.",
    "washing-machines",
    "Samsung",
    "Bespoke AI Grande WF80H21BDW",
    [
      "Fully Automatic Citrus Fruit Mango & Vegetable Grading Washing Sorting Machine with 304 Stainless Steel High Capacity",
      "Fully Automatic Integrated Fruit and Vegetable Washing, Peeling, Drying Production Line Machine",
    ],
    "fully automatic washing machine",
  );
  await replay(
    "2026-refrigerators-model-deep-dive",
    "Samsung Bespoke 4-Door RF29BB8600: 900 L Class, French-Door Layout and Winter Math",
    "Samsung RF29BB8600 Bespoke 4-door refrigerator specs checked 24 December 2026.",
    "refrigerators",
    "Samsung",
    "Bespoke 4-Door RF29BB8600",
    ["Good Appetite Wall Decal Dining Room Kitchen Restaurant French Quotes Home Decoration Vinyl Wall Stickers Flower Art Mural 1548"],
    "french door refrigerator",
  );
}

// ── 18. Model deep-dive brand/model match guard (fail-closed, issue #780) ────
{
  // [몰리 판정] 2026-12-25: a model deep-dive is about ONE product. Its affiliate
  // cards must confirm the target brand AND model; another brand or a different
  // model of the same brand must never pass as the main unit.
  const ninjaMeta = {
    contentProfile: "model-deep-dive",
    modelPickBrand: "Ninja",
    modelPickName: "Foodi Dual Zone DZ401",
    topicId: "air-fryers",
  };
  const boschMeta = {
    contentProfile: "model-deep-dive",
    modelPickBrand: "Bosch",
    modelPickName: "800 Series SHPM88Z75N",
    topicId: "dishwashers",
  };
  assert.equal(isModelDeepDivePost(ninjaMeta), true);
  assert.equal(isModelDeepDivePost({ contentProfile: "buying-guide" }), false);
  assert.equal(isModelDeepDivePost({}), false);
  // Fail-closed: a model deep-dive with no brand/name metadata is incomplete.
  assert.equal(
    buildModelDeepDiveIdentity({ contentProfile: "model-deep-dive" }, "en").complete,
    false,
  );
  const ninjaEn = buildModelDeepDiveIdentity(ninjaMeta, "en");
  const boschKo = buildModelDeepDiveIdentity(boschMeta, "ko");
  assert.equal(ninjaEn.complete, true);
  assert.equal(boschKo.complete, true);
  assert.ok(ninjaEn.codeTokens.includes("dz401"));
  assert.ok(boschKo.brandTokens.includes("보쉬"), "KO Bosch alias is part of brand matching");
  const strictOpts = (identity, topicId, locale) => ({
    modelMode: true,
    requireBrandMatch: true,
    brandTokens: identity.brandTokens,
    modelTokens: identity.modelTokens,
    codeTokens: identity.codeTokens,
    categoryTerms: identity.categoryTerms,
    blockedTerms: topicBlockedTerms(topicId),
    requiredTerms: topicRequiredTerms(topicId, locale),
  });

  // Ninja Foodi Dual Zone DZ401: matching DZ401 main units pass; other brands,
  // a single-basket Ninja (AF101) and another brand that mentions Ninja in its
  // title all fail.
  const NINJA_PRODUCTS = [
    { name: "Ninja Foodi Dual Zone DZ401 Air Fryer, 8 Quart, 2 Independent Baskets" },
    { name: "Ninja Foodi 6-in-1 8 qt 2 Basket Air Fryer (DZ401) with DualZone Technology" },
    { name: "Ninja AF101 Air Fryer, 4-Quart, Black" },
    { name: "Ninja Foodi Dual Zone DZ401KR 에어프라이어 8.5L" },
    { name: "COSORI Air Fryer Oven 12-in-1, 12L" },
    { name: "Philips 3000 Series Air Fryer 7.2L NA342/00" },
    { name: "Instant Vortex Plus 6QT Air Fryer Oven with EvenCrisp" },
    { name: "Tefal Easy Fry 2-in-1 Air Fryer 4.2L" },
    { name: "Air Fryer Oven 12L Halogen Convection Countertop" },
    { name: "COSORI Dual Zone Air Fryer for Ninja Foodi DZ401" },
  ];
  const ninjaPicked = selectRelevantProducts(
    NINJA_PRODUCTS,
    "Ninja Foodi Dual Zone DZ401",
    strictOpts(ninjaEn, "air-fryers", "en"),
  );
  assert.deepEqual(
    ninjaPicked.map((p) => p.name),
    [NINJA_PRODUCTS[0].name, NINJA_PRODUCTS[1].name, NINJA_PRODUCTS[3].name],
    "Ninja DZ401: only the matching DZ401 main units pass (DZ401KR regional suffix allowed); AF101 single-basket Ninja and other brands fail",
  );
  // Precondition: without the strict brand/model guard the other brands could
  // still ride a category hit in modelMode.
  assert.ok(
    selectRelevantProducts(NINJA_PRODUCTS, "Ninja Foodi Dual Zone DZ401", {
      modelMode: true,
      brandTokens: ["ninja"],
      modelTokens: ["foodi", "dual", "zone", "dz401"],
      codeTokens: ["dz401"],
      categoryTerms: ["air fryer"],
      blockedTerms: topicBlockedTerms("air-fryers"),
    }).some((p) => p.name === NINJA_PRODUCTS[9].name),
    "precondition: without requireBrandMatch the COSORI DZ401-compatible title slips through",
  );
  assert.equal(productMatchesModelIdentity(NINJA_PRODUCTS[0].name, ninjaEn), true);
  assert.equal(productMatchesModelIdentity(NINJA_PRODUCTS[2].name, ninjaEn), false, "single-basket Ninja AF101 is a different model");
  assert.equal(productMatchesModelIdentity(NINJA_PRODUCTS[5].name, ninjaEn), false, "Philips is a different brand");

  // Bosch 800 Series SHPM88Z75N: LG DIOS and Midea (even with "800") fail.
  const BOSCH_PRODUCTS = [
    { name: "보쉬 800 시리즈 빌트인 식기세척기 16인용 SHPM88Z75N" },
    { name: "보쉬 SHPM88Z75N 빌트인 식기세척기 16인용" },
    { name: "LG 디오스 빌트인 식기세척기 14인용" },
    { name: "LG전자 디오스 오브제컬렉션 식기세척기 16인용" },
    { name: "마이디어 자동문열림 식기세척기 16인용" },
    { name: "Midea 800 Series Built-In Dishwasher 16 Place Settings" },
    { name: "Bosch 500 Series SHPM65Z55N Built-In Dishwasher" },
    { name: "Bosch 800 Series Built-In Dishwasher 16 Place Settings" },
  ];
  const boschPicked = selectRelevantProducts(
    BOSCH_PRODUCTS,
    "보쉬 식기세척기",
    strictOpts(boschKo, "dishwashers", "ko"),
  );
  assert.deepEqual(
    boschPicked.map((p) => p.name),
    [BOSCH_PRODUCTS[0].name, BOSCH_PRODUCTS[1].name],
    "Bosch SHPM88Z75N: only Bosch 800 Series SHPM88Z75N passes; LG DIOS, Midea, a different Bosch series and a code-less 800 Series title fail",
  );
  for (const bad of [2, 3, 4, 5, 6, 7]) {
    assert.equal(productMatchesModelIdentity(BOSCH_PRODUCTS[bad].name, boschKo), false, BOSCH_PRODUCTS[bad].name);
  }

  // EN washing-machines fallback query (category search) is still filtered by
  // the same brand/model identity — no rival brand may ride the fallback.
  const washEn = buildModelDeepDiveIdentity(
    {
      contentProfile: "model-deep-dive",
      modelPickBrand: "Samsung",
      modelPickName: "Bespoke AI Grande WF80H21BDW",
      topicId: "washing-machines",
    },
    "en",
  );
  const WASH_GUARD = [
    { name: "Samsung 21kg Bespoke AI Grande WF80H21BDW Front Load Washing Machine" },
    { name: "LG Tromm 21kg Front Load Drum Washer F21VDSKR" },
    { name: "Samsung 16kg Grande Top Load Washing Machine" },
    { name: "Samsung Bespoke AI Grande WF80H21BDW Dust Cover" },
  ];
  const washGuardPicked = selectRelevantProducts(
    WASH_GUARD,
    "fully automatic washing machine",
    strictOpts(washEn, "washing-machines", "en"),
  );
  assert.deepEqual(
    washGuardPicked.map((p) => p.name),
    [WASH_GUARD[0].name],
    "washing-machines strict model guard: only the WF80H21BDW main unit passes the category fallback query",
  );

  // ── E2E: Ninja draft with only mismatched candidates → fail-closed ───────
  const writeDeepDive = (root, slug, opts) => {
    const dir = path.join(root, "content", "posts", slug);
    fs.mkdirSync(dir, { recursive: true });
    const fm = [
      "---",
      `title: '${opts.enTitle}'`,
      `description: '${opts.enTitle} specs'`,
      `contentProfile: ${opts.profile ?? "model-deep-dive"}`,
      `topicId: ${opts.topicId}`,
      ...(opts.brand ? [`modelPickBrand: ${opts.brand}`] : []),
      ...(opts.modelName ? [`modelPickName: ${opts.modelName}`] : []),
      `draft: ${opts.draft === false ? "false" : "true"}`,
      "automationBuffer: true",
      "---",
      "",
    ].join("\n");
    const enBody = [
      "> **Affiliate disclosure:** This article includes AliExpress affiliate links. If you buy through them, AI Pick & Report may earn a commission at no extra cost to you.",
      "",
      "## Why this model matters",
      "",
      "Body text.",
      "",
      "## FAQ",
      "",
      "### Is it worth it?",
      "",
      "Yes.",
      "",
    ].join("\n");
    const koBody = [
      "> **제휴 고지:** 이 글에는 쿠팡 파트너스 제휴(어필리에이트) 링크가 포함되어 있으며, 링크를 통해 구매하시면 추가 비용 없이 수수료를 받을 수 있습니다.",
      "",
      "## 이 모델이 중요한 이유",
      "",
      "본문.",
      "",
      "## 자주 묻는 질문",
      "",
      "### 살 만한가요?",
      "",
      "네.",
      "",
    ].join("\n");
    fs.writeFileSync(path.join(dir, "en.md"), fm + enBody, "utf8");
    fs.writeFileSync(path.join(dir, "ko.md"), fm + koBody, "utf8");
    return dir;
  };
  const coupangRow = (id, name, price) => ({
    productId: id,
    productName: name,
    productPrice: price,
    productUrl: `https://link.coupang.com/re/AFFSDP?lptag=AF0000000&pageKey=${id}`,
    productImage: `https://ads-partners.coupang.com/image1/p-${id}.jpg`,
    categoryName: "appliance",
  });
  const aliRow = (id, title) => ({
    product_id: id,
    product_title: title,
    promotion_link: `https://s.click.aliexpress.com/e/_p-${id}`,
    product_main_image_url: `https://ae-pic-a1.aliexpress-media.com/kf/p-${id}.jpg`,
    target_sale_price: "199.99",
    target_sale_price_currency: "USD",
  });

  {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "aipick-modelguard-ninja-"));
    const slug = "2026-ninja-guard-check";
    writeDeepDive(root, slug, {
      enTitle: "Ninja Foodi Dual Zone DZ401: Two 4-Qt Baskets",
      brand: "Ninja",
      modelName: "Foodi Dual Zone DZ401",
      topicId: "air-fryers",
    });
    const KO_PRODUCTS = [
      coupangRow("1", "OYEAH 저소음 에어프라이어 5.0L", 89900),
      coupangRow("2", "히라 대용량 보이는 9.2L 에어프라이어", 119000),
      coupangRow("3", "닌자 AF101 에어프라이어 4쿼트", 149000),
      coupangRow("4", "닌자 푸디 듀얼존 DZ401 에어프라이어 8쿼트", 329000),
    ];
    const EN_PRODUCTS = [
      aliRow("1", "12L Halogen Convection Oven Air Fryer"),
      aliRow("2", "COSORI Air Fryer Oven 12-in-1, 12L"),
      aliRow("3", "Philips 3000 Series Air Fryer 7.2L"),
      aliRow("4", "Ninja AF101 Air Fryer, 4-Quart, Black"),
    ];
    const fetchImpl = async (url) => {
      const u = String(url);
      if (u.includes("api-gateway.coupang.com")) {
        return jsonResponse({ rCode: "0", data: { productData: KO_PRODUCTS } });
      }
      if (u.includes("api-sg.aliexpress.com")) {
        return jsonResponse({ resp_result: { resp_code: 200, result: { products: EN_PRODUCTS } } });
      }
      return new Response("not found", { status: 404 });
    };
    const out = await enrichPostWithAffiliateProducts(slug, {
      rootDir: root,
      env: ENV,
      fetchImpl,
      now: new Date("2026-12-25T03:00:00Z"),
    });
    assert.equal(out.locales.ko.status, "enriched");
    assert.equal(out.locales.en.status, "no_relevant_products");
    const ko = fs.readFileSync(path.join(root, "content/posts", slug, "ko.md"), "utf8");
    const en = fs.readFileSync(path.join(root, "content/posts", slug, "en.md"), "utf8");
    assert.deepEqual(out.locales.ko.productIds, ["coupang:4"], "only the matching DZ401 listing is injected");
    assert.ok(ko.includes("닌자 푸디 듀얼존 DZ401 에어프라이어 8쿼트"));
    assert.ok(!ko.includes("OYEAH") && !ko.includes("히라"), "other-brand KO listings must not be injected");
    assert.ok(!ko.includes("AF101"), "single-basket Ninja AF101 must not be injected as the DZ401");
    assert.equal(countAffiliateLinks(ko), 1);
    assert.equal(countAffiliateLinks(en), 0, "EN stays link-free: every candidate was a mismatched brand/model");
    assert.ok(!en.includes("Where to buy"), "no Where to buy block for mismatched EN candidates");
    assert.ok(en.includes("draft: true"));
    const draftGate = auditAffiliateMonetization(root, slug, "draft", { env: ENV });
    assert.deepEqual(draftGate.errors, []);
    const publishGate = auditAffiliateMonetization(root, slug, "publish", { env: ENV });
    assert.equal(publishGate.errors.length, 1, "only EN blocks on the missing link — the KO DZ401 card is accepted");
    assert.match(publishGate.errors[0], /en\.md: no Coupang Partners \/ AliExpress affiliate link/);
  }

  // ── E2E: Bosch draft with LG DIOS / Midea only → nothing injected ────────
  {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "aipick-modelguard-bosch-"));
    const slug = "2026-bosch-guard-check";
    writeDeepDive(root, slug, {
      enTitle: "Bosch 800 Series SHPM88Z75N Dishwasher",
      brand: "Bosch",
      modelName: "800 Series SHPM88Z75N",
      topicId: "dishwashers",
    });
    const KO_PRODUCTS = [
      coupangRow("1", "LG 디오스 빌트인 식기세척기 14인용", 899000),
      coupangRow("2", "엘지전자 디오스 오브제컬렉션 식기세척기 16인용", 1290000),
      coupangRow("3", "마이디어 자동문열림 식기세척기 16인용", 499000),
      coupangRow("4", "마이디어 자동문열림 식기세척기 6인용", 429000),
      coupangRow("5", "Midea 800 Series Built-In Dishwasher 16 Place", 799000),
    ];
    const EN_PRODUCTS = [
      aliRow("1", "24 Inch Built-In Dishwasher, 16 Place Settings Stainless Steel Dish Washer, 42dB"),
      aliRow("2", "24 Inch Built-in Dishwasher, Stainless Steel Tall Tub Dishwasher"),
    ];
    const fetched = [];
    const fetchImpl = async (url) => {
      const u = String(url);
      if (u.includes("api-gateway.coupang.com")) {
        fetched.push(new URL(u).searchParams.get("keyword"));
        return jsonResponse({ rCode: "0", data: { productData: KO_PRODUCTS } });
      }
      if (u.includes("api-sg.aliexpress.com")) {
        fetched.push(new URL(u).searchParams.get("keywords"));
        return jsonResponse({ resp_result: { resp_code: 200, result: { products: EN_PRODUCTS } } });
      }
      return new Response("not found", { status: 404 });
    };
    const out = await enrichPostWithAffiliateProducts(slug, {
      rootDir: root,
      env: ENV,
      fetchImpl,
      now: new Date("2026-12-25T03:00:00Z"),
    });
    assert.equal(out.locales.ko.status, "no_relevant_products");
    assert.equal(out.locales.en.status, "no_relevant_products");
    assert.equal(out.status, "no_relevant_products");
    assert.ok(fetched.includes("Bosch 800 Series SHPM88Z75N"), "KO model query must still run first");
    assert.ok(fetched.includes("식기세척기"), "KO category fallback query still runs (filtered by the guard)");
    const ko = fs.readFileSync(path.join(root, "content/posts", slug, "ko.md"), "utf8");
    const en = fs.readFileSync(path.join(root, "content/posts", slug, "en.md"), "utf8");
    assert.equal(countAffiliateLinks(ko), 0, "LG DIOS / Midea must not be injected into the Bosch deep-dive");
    assert.equal(countAffiliateLinks(en), 0, "a non-Bosch 24-inch dishwasher must not pass as SHPM88Z75N");
    assert.ok(!ko.includes("구매 정보") && !en.includes("Where to buy"));
    const publishGate = auditAffiliateMonetization(root, slug, "publish", { env: ENV });
    assert.equal(publishGate.errors.length, 2);
    assert.ok(publishGate.errors.every((e) => /no Coupang Partners \/ AliExpress affiliate link/.test(e)));
    assert.ok(!publishGate.errors.some((e) => /brand\/model mismatch/.test(e)));
  }

  // ── E2E: model-deep-dive without brand/name metadata → fail-closed, no API ──
  {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "aipick-modelguard-meta-"));
    const slug = "2026-missing-identity-check";
    writeDeepDive(root, slug, {
      enTitle: "A deep dive without model metadata",
      topicId: "air-fryers",
    });
    let calls = 0;
    const out = await enrichPostWithAffiliateProducts(slug, {
      rootDir: root,
      env: ENV,
      fetchImpl: async () => {
        calls += 1;
        return jsonResponse({});
      },
      now: new Date("2026-12-25T03:00:00Z"),
    });
    assert.equal(calls, 0, "no partner API call when the target identity is missing");
    assert.equal(out.locales.en.status, "model_identity_missing");
    assert.equal(out.locales.ko.status, "model_identity_missing");
    const ko = fs.readFileSync(path.join(root, "content/posts", slug, "ko.md"), "utf8");
    assert.equal(countAffiliateLinks(ko), 0);
  }
}

// ── 19. Alternatives section exception + gate audit (issue #780) ────────────
{
  assert.equal(isExplicitAlternativesHeading("대안: 다른 브랜드 제품"), true);
  assert.equal(isExplicitAlternativesHeading("Alternatives"), true);
  assert.equal(isExplicitAlternativesHeading("Alternatives to the DZ401"), true);
  assert.equal(isExplicitAlternativesHeading("구매 정보: 삼성 그랑데 통돌이 대안 매물(참고)"), true);
  assert.equal(isExplicitAlternativesHeading("구매 정보: Ninja Foodi Dual Zone DZ401"), false);
  assert.equal(isExplicitAlternativesHeading("Where to buy: Ninja Foodi Dual Zone DZ401"), false);
  assert.equal(isExplicitAlternativesHeading("FAQ"), false);

  const makeGuardRoot = ({ draft = true, profile = "model-deep-dive", enCard, koCard }) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "aipick-altguard-"));
    const slug = "2026-air-fryers-model-deep-dive";
    const dir = path.join(root, "content", "posts", slug);
    fs.mkdirSync(dir, { recursive: true });
    const meta = [
      `contentProfile: ${profile}`,
      "topicId: air-fryers",
      ...(profile === "model-deep-dive"
        ? ["modelPickBrand: Ninja", "modelPickName: Foodi Dual Zone DZ401", "automationBuffer: true"]
        : []),
      `draft: ${draft ? "true" : "false"}`,
    ];
    const en = [
      "---",
      "title: 'Ninja Foodi Dual Zone DZ401: Two 4-Qt Baskets'",
      ...meta,
      "---",
      "",
      "> **Affiliate disclosure:** This article includes AliExpress affiliate links. If you buy through them, AI Pick & Report may earn a commission at no extra cost to you.",
      "",
      enCard,
      "",
      "## FAQ",
      "",
      "### Is it worth it?",
      "",
      "Yes.",
      "",
    ].join("\n");
    const ko = [
      "---",
      "title: '닌자 푸디 듀얼존 DZ401: 4쿼트 바스켓 두 개'",
      ...meta,
      "---",
      "",
      "> **제휴 고지:** 이 글에는 쿠팡 파트너스 제휴(어필리에이트) 링크가 포함되어 있으며, 링크를 통해 구매하시면 추가 비용 없이 수수료를 받을 수 있습니다.",
      "",
      koCard,
      "",
      "## 자주 묻는 질문",
      "",
      "### 살 만한가요?",
      "",
      "네.",
      "",
    ].join("\n");
    fs.writeFileSync(path.join(dir, "en.md"), en, "utf8");
    fs.writeFileSync(path.join(dir, "ko.md"), ko, "utf8");
    return { root, slug };
  };
  const altCardEn = [
    "## Alternatives: Philips air fryers",
    "",
    "The Philips 3000 Series is listed as an alternative in this guide.",
    "",
    "### 1. Philips 3000 Series Air Fryer 7.2L NA342/00 — $99.99",
    "",
    "![Philips 3000 Series Air Fryer — official AliExpress listing image](https://ae-pic-a1.aliexpress-media.com/kf/p.jpg)",
    "",
    '<p><a href="https://s.click.aliexpress.com/e/_alt1" target="_blank" rel="sponsored nofollow noopener"><strong>Check the current price on AliExpress →</strong></a></p>',
  ].join("\n");
  const altCardKo = [
    "## 대안: 필립스 에어프라이어",
    "",
    "본문에서 필립스 3000 시리즈를 대안으로 소개합니다.",
    "",
    "### 1. 필립스 3000 시리즈 에어프라이어 7.2L NA342/00 — 129,000원",
    "",
    "![필립스 3000 시리즈 에어프라이어 7.2L NA342/00 (쿠팡 파트너스 API 공식 상품 이미지)](https://ads-partners.coupang.com/image1/p.jpg)",
    "",
    '<p><a href="https://link.coupang.com/re/AFFSDP?lptag=AF0000000&pageKey=alt1" target="_blank" rel="sponsored nofollow noopener"><strong>쿠팡에서 현재 가격 보기 →</strong></a></p>',
  ].join("\n");

  // (a) Explicit alternatives heading that names the card's brand → allowed.
  {
    const { root, slug } = makeGuardRoot({ enCard: altCardEn, koCard: altCardKo });
    const gate = auditAffiliateMonetization(root, slug, "publish", { env: ENV });
    assert.deepEqual(gate.errors, [], "an explicitly labelled alternatives section naming the brand passes");
  }
  // (b) Alternatives heading without the card's brand in the section text → blocked.
  {
    const enCard = [
      "## Alternatives",
      "",
      "Other air fryers are mentioned here.",
      "",
      "### 1. COSORI Air Fryer Oven 12-in-1, 12L — $119.99",
      "",
      "![COSORI Air Fryer Oven — official AliExpress listing image](https://ae-pic-a1.aliexpress-media.com/kf/p.jpg)",
      "",
      '<p><a href="https://s.click.aliexpress.com/e/_alt2" target="_blank" rel="sponsored nofollow noopener"><strong>Check the current price on AliExpress →</strong></a></p>',
    ].join("\n");
    const { root, slug } = makeGuardRoot({ enCard, koCard: altCardKo });
    const gate = auditAffiliateMonetization(root, slug, "publish", { env: ENV });
    assert.equal(gate.errors.length, 1);
    assert.match(gate.errors[0], /en\.md: model-deep-dive brand\/model mismatch/);
    assert.match(gate.errors[0], /alternatives section does not name this product's brand/);
  }
  // (c) Mismatched brand in a normal Where-to-buy section → blocked (no exception).
  {
    const enCard = [
      "## Where to buy: Ninja Foodi Dual Zone DZ401",
      "",
      "### 1. COSORI Air Fryer Oven 12-in-1, 12L — $119.99",
      "",
      "![COSORI Air Fryer Oven — official AliExpress listing image](https://ae-pic-a1.aliexpress-media.com/kf/p.jpg)",
      "",
      '<p><a href="https://s.click.aliexpress.com/e/_alt3" target="_blank" rel="sponsored nofollow noopener"><strong>Check the current price on AliExpress →</strong></a></p>',
    ].join("\n");
    const { root, slug } = makeGuardRoot({ enCard, koCard: altCardKo });
    const gate = auditAffiliateMonetization(root, slug, "publish", { env: ENV });
    assert.equal(gate.errors.length, 1);
    assert.match(gate.errors[0], /en\.md: model-deep-dive brand\/model mismatch \(target Ninja Foodi Dual Zone DZ401\) — "COSORI/);
  }
  // (d) Legacy published post (draft:false) gets a non-blocking advisory only.
  {
    const enCard = [
      "## Where to buy: Ninja Foodi Dual Zone DZ401",
      "",
      "### 1. COSORI Air Fryer Oven 12-in-1, 12L — $119.99",
      "",
      "![COSORI Air Fryer Oven — official AliExpress listing image](https://ae-pic-a1.aliexpress-media.com/kf/p.jpg)",
      "",
      '<p><a href="https://s.click.aliexpress.com/e/_alt4" target="_blank" rel="sponsored nofollow noopener"><strong>Check the current price on AliExpress →</strong></a></p>',
    ].join("\n");
    const { root, slug } = makeGuardRoot({ draft: false, enCard, koCard: altCardKo });
    const gate = auditAffiliateMonetization(root, slug, "publish", { env: ENV });
    assert.deepEqual(gate.errors, []);
    assert.ok(gate.advisories.some((a) => /en\.md: model-deep-dive brand\/model mismatch.*legacy advisory — model brand\/model guard/.test(a)));
  }
  // (e) Non-deep-dive (buying-guide) post: existing behaviour unchanged.
  {
    const enCard = [
      "## Where to buy: best air fryers",
      "",
      "### 1. COSORI Air Fryer Oven 12-in-1, 12L — $119.99",
      "",
      "![COSORI Air Fryer Oven — official AliExpress listing image](https://ae-pic-a1.aliexpress-media.com/kf/p.jpg)",
      "",
      '<p><a href="https://s.click.aliexpress.com/e/_alt5" target="_blank" rel="sponsored nofollow noopener"><strong>Check the current price on AliExpress →</strong></a></p>',
    ].join("\n");
    const { root, slug } = makeGuardRoot({
      profile: "buying-guide",
      enCard,
      koCard: altCardKo.replace(/## 대안: 필립스 에어프라이어/, "## 추천 제품 구매 정보"),
    });
    const gate = auditAffiliateMonetization(root, slug, "publish", { env: ENV });
    assert.deepEqual(gate.errors, [], "buying-guide is not subject to the model brand/model guard");
  }
}

// ── 20. EN washing-machines / refrigerators model-code query expansion ──────
{
  const modelWashQ = buildAffiliateQueries(
    { modelPickBrand: "Samsung", modelPickName: "Bespoke AI Grande WF80H21BDW", topicId: "washing-machines", title: "x", tags: [] },
    "en",
  );
  assert.ok(modelWashQ.primary.includes("Samsung WF80H21BDW"), "washing-machines EN gains the brand+model-code query");
  assert.ok(modelWashQ.primary.includes("Samsung fully automatic washing machine"), "existing brand+category query stays");
  assert.deepEqual(modelWashQ.fallback, ["fully automatic washing machine"]);
  const modelFridgeQ = buildAffiliateQueries(
    { modelPickBrand: "Samsung", modelPickName: "Bespoke 4-Door RF29BB8600", topicId: "refrigerators", title: "x", tags: [] },
    "en",
  );
  assert.ok(modelFridgeQ.primary.includes("Samsung RF29BB8600"));
  assert.ok(modelFridgeQ.primary.includes("Samsung french door refrigerator"));
  assert.deepEqual(modelFridgeQ.fallback, ["french door refrigerator"]);
  // No change for other model topics or KO queries.
  const modelDishQ = buildAffiliateQueries(
    { modelPickBrand: "Bosch", modelPickName: "800 Series SHPM88Z75N", topicId: "dishwashers", title: "x", tags: [] },
    "en",
  );
  assert.ok(!modelDishQ.primary.includes("Bosch 800"));
  const modelWashKoQ = buildAffiliateQueries(
    { modelPickBrand: "Samsung", modelPickName: "Bespoke AI Grande WF80H21BDW", topicId: "washing-machines", title: "x", tags: [] },
    "ko",
  );
  assert.ok(!modelWashKoQ.primary.includes("Samsung WF80H21BDW"));
  assert.deepEqual(buildAffiliateQueries({ title: "x", topicId: "washing-machines", tags: [] }, "en").primary, ["fully automatic washing machine"]);
  assert.deepEqual(buildAffiliateQueries({ title: "x", topicId: "refrigerators", tags: [] }, "en").primary, ["french door refrigerator"]);
  // Required/blocked terms and the D1 B' cap are unchanged.
  assert.deepEqual(topicRequiredTerms("washing-machines", "en"), ["laundry", "clothes", "drum", "front load", "top load", "washer", "washing machine"]);
  assert.deepEqual(topicRequiredTerms("refrigerators", "en"), ["refrigerator", "fridge"]);
}

// ── 21. Per-link card audit: bare affiliate link fails closed (#780 gap ①) ──
{
  // A link that is not attached to a product card (no heading / affiliate
  // image alt / bold product name above it) must be audited and blocked —
  // even when the same H2 section already has a valid card heading.
  const makeBareLinkRoot = ({ draft, sections }) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "aipick-barelink-"));
    const slug = "2026-air-fryers-model-deep-dive";
    const dir = path.join(root, "content", "posts", slug);
    fs.mkdirSync(dir, { recursive: true });
    const meta = [
      "contentProfile: model-deep-dive",
      "topicId: air-fryers",
      "modelPickBrand: Ninja",
      "modelPickName: Foodi Dual Zone DZ401",
      "automationBuffer: true",
      `draft: ${draft ? "true" : "false"}`,
    ];
    const en = [
      "---",
      "title: 'Ninja Foodi Dual Zone DZ401 deep dive'",
      ...meta,
      "---",
      "",
      "> **Affiliate disclosure:** This article includes AliExpress affiliate links. If you buy through them, AI Pick & Report may earn a commission at no extra cost to you.",
      "",
      sections,
      "",
      "## FAQ",
      "",
      "### Is it worth it?",
      "",
      "Yes.",
      "",
    ].join("\n");
    const ko = [
      "---",
      "title: '닌자 푸디 듀얼존 DZ401 deep dive'",
      ...meta,
      "---",
      "",
      "> **제휴 고지:** 이 글에는 쿠팡 파트너스 제휴(어필리에이트) 링크가 포함되어 있으며, 링크를 통해 구매하시면 추가 비용 없이 수수료를 받을 수 있습니다.",
      "",
      "## 자주 묻는 질문",
      "",
      "### 살 만한가요?",
      "",
      "네.",
      "",
    ].join("\n");
    fs.writeFileSync(path.join(dir, "en.md"), en, "utf8");
    fs.writeFileSync(path.join(dir, "ko.md"), ko, "utf8");
    return { root, slug };
  };
  // EN only: pass env: {} so the link-free KO edition does not add a
  // missing-link error; the model guard is what these cases exercise.
  const gateOpts = (extra = {}) => ({ env: {}, ...extra });

  const CARD_HEADING = "### 1. Ninja Foodi Dual Zone DZ401 Air Fryer — $199.99";
  const CARD_IMAGE =
    "![Ninja Foodi Dual Zone DZ401 Air Fryer — official AliExpress listing image](https://ae-pic-a1.aliexpress-media.com/kf/p1.jpg)";
  const CARD_LINK =
    '<p><a href="https://s.click.aliexpress.com/e/_ok1" target="_blank" rel="sponsored nofollow noopener"><strong>Check the current price on AliExpress →</strong></a></p>';
  const BARE_LINK =
    '<p>Bundle deal: <a href="https://s.click.aliexpress.com/e/_bare1" target="_blank" rel="sponsored nofollow noopener"><strong>See the bundle</strong></a></p>';
  const WHERE = "## Where to buy: Ninja Foodi Dual Zone DZ401";

  // (a) Valid card heading + link, plus a bare link mixed into the same H2 →
  // the bare link fails closed (contract target = error).
  {
    const sections = [WHERE, "", CARD_HEADING, "", CARD_IMAGE, "", CARD_LINK, "", BARE_LINK].join("\n");
    const { root, slug } = makeBareLinkRoot({ draft: true, sections });
    const gate = auditAffiliateMonetization(root, slug, "publish", gateOpts());
    assert.equal(gate.errors.length, 1, `exactly the bare link blocks: ${gate.errors.join(" | ")}`);
    assert.match(
      gate.errors[0],
      /en\.md: model-deep-dive affiliate link in "Where to buy: Ninja Foodi Dual Zone DZ401" has no product card heading — fail-closed/,
    );
    assert.ok(!gate.errors.some((e) => /brand\/model mismatch/.test(e)), "the valid card itself still passes");

    // (c) strictV2 forces the same fail-closed on a legacy (draft:false) file.
    const { root: legacyRoot, slug: legacySlug } = makeBareLinkRoot({ draft: false, sections });
    const legacyGate = auditAffiliateMonetization(legacyRoot, legacySlug, "publish", gateOpts({ strictV2: true }));
    assert.equal(legacyGate.errors.length, 1);
    assert.match(legacyGate.errors[0], /has no product card heading — fail-closed/);
  }

  // (b) Legacy published post (draft:false): advisory only, never an error.
  {
    const sections = [WHERE, "", CARD_HEADING, "", CARD_IMAGE, "", CARD_LINK, "", BARE_LINK].join("\n");
    const { root, slug } = makeBareLinkRoot({ draft: false, sections });
    const gate = auditAffiliateMonetization(root, slug, "publish", gateOpts());
    assert.deepEqual(gate.errors, []);
    assert.ok(
      gate.advisories.some((a) =>
        /en\.md: model-deep-dive affiliate link in "Where to buy: Ninja Foodi Dual Zone DZ401" has no product card heading — fail-closed \(legacy advisory — model brand\/model guard\)/.test(a),
      ),
      "legacy bare link stays advisory",
    );
  }

  // (d) A section whose only affiliate link has no card at all → fail-closed.
  {
    const sections = [WHERE, "", BARE_LINK].join("\n");
    const { root, slug } = makeBareLinkRoot({ draft: true, sections });
    const gate = auditAffiliateMonetization(root, slug, "publish", gateOpts());
    assert.equal(gate.errors.length, 1);
    assert.match(gate.errors[0], /has no product card heading — fail-closed/);
  }

  // (e) A bare link placed directly after the card's own link (same card
  // block, no new evidence) does not inherit the previous card name.
  {
    const sections = [WHERE, "", CARD_HEADING, "", CARD_IMAGE, "", CARD_LINK, BARE_LINK].join("\n");
    const { root, slug } = makeBareLinkRoot({ draft: true, sections });
    const gate = auditAffiliateMonetization(root, slug, "publish", gateOpts());
    assert.equal(gate.errors.length, 1);
    assert.match(gate.errors[0], /has no product card heading — fail-closed/);
  }

  // (f) Legacy `####` / bold card format: a prose `###` subheading above the
  // card is not mistaken for the card name (advisory false positive removed).
  {
    const sections = [
      "## What changed by December 2026",
      "",
      "### What the December 2026 prices look like on AliExpress",
      "",
      "Prices were read through the AliExpress Affiliate API in December 2026.",
      "",
      "#### Ninja Foodi Dual Zone DZ401 Air Fryer — $199.99",
      "",
      CARD_IMAGE,
      "",
      "**Ninja Foodi Dual Zone DZ401 Air Fryer, 8 Quart** — $199.99",
      "",
      CARD_LINK,
    ].join("\n");
    const { root, slug } = makeBareLinkRoot({ draft: true, sections });
    const gate = auditAffiliateMonetization(root, slug, "publish", gateOpts());
    assert.deepEqual(gate.errors, [], "the prose ### subheading is not treated as a mismatched card name");
    assert.deepEqual(gate.advisories, []);
  }

  // (g) Legacy bold-only card format (image alt + bold product name, no
  // heading) is still a card and passes when it names the target model.
  {
    const sections = [
      "## December prices on AliExpress",
      "",
      CARD_IMAGE,
      "",
      "**Ninja Foodi Dual Zone DZ401 Air Fryer, 8 Quart** — $199.99",
      "",
      CARD_LINK,
    ].join("\n");
    const { root, slug } = makeBareLinkRoot({ draft: true, sections });
    const gate = auditAffiliateMonetization(root, slug, "publish", gateOpts());
    assert.deepEqual(gate.errors, []);
    assert.deepEqual(gate.advisories, []);
  }
}

// ── 22. Single-number model token: brand + full model tokens (#780 gap ②) ──
{
  const fitbitMeta = {
    contentProfile: "model-deep-dive",
    modelPickBrand: "Fitbit",
    modelPickName: "Charge 6",
    topicId: "fitness-trackers",
  };
  const fitbitEn = buildModelDeepDiveIdentity(fitbitMeta, "en");
  const fitbitKo = buildModelDeepDiveIdentity(fitbitMeta, "ko");
  assert.equal(fitbitEn.requireFullModelTokens, true, "single-digit model must require every model word");
  assert.deepEqual(fitbitEn.modelTokenGroups, [["charge", "차지"], ["6"]]);
  assert.deepEqual(fitbitEn.codeTokens, ["6"]);
  assert.equal(productMatchesModelIdentity("Fitbit Charge 6 Fitness Tracker", fitbitEn), true);
  assert.equal(productMatchesModelIdentity("Fitbit Charge 6", fitbitEn), true);
  assert.equal(productMatchesModelIdentity("Fitbit Charge 5 Fitness Tracker", fitbitEn), false, "same brand, other model (Charge 5) must be blocked");
  assert.equal(productMatchesModelIdentity("Fitbit Inspire 3 Fitness Tracker", fitbitEn), false, "same brand, other model (Inspire 3) must be blocked");
  assert.equal(
    productMatchesModelIdentity("Fitbit Versa 4 with 6-month Premium", fitbitEn),
    false,
    "a stray digit 6 must not pass without the Charge model word",
  );
  assert.equal(productMatchesModelIdentity("핏빗 차지6 피트니스 트래커 스마트워치", fitbitKo), true, "KO alias 차지 + 6 passes");
  assert.equal(productMatchesModelIdentity("핏빗 차지 5 스마트워치", fitbitKo), false);
  assert.equal(productMatchesModelIdentity("핏빗 인스파이어 3", fitbitKo), false);

  const strictFitbitOpts = (identity) => ({
    modelMode: true,
    requireBrandMatch: true,
    brandTokens: identity.brandTokens,
    modelTokens: identity.modelTokens,
    modelTokenGroups: identity.modelTokenGroups,
    requireFullModelTokens: identity.requireFullModelTokens,
    codeTokens: identity.codeTokens,
    categoryTerms: identity.categoryTerms,
    blockedTerms: topicBlockedTerms("fitness-trackers"),
    requiredTerms: topicRequiredTerms("fitness-trackers", "en"),
  });
  const FITBIT_PRODUCTS = [
    { name: "Fitbit Charge 6 Fitness Tracker with Heart Rate" },
    { name: "Fitbit Charge 5 Fitness Tracker" },
    { name: "Fitbit Inspire 3 Fitness Tracker" },
    { name: "Fitbit Versa 4 Smartwatch with 6-month Premium" },
    { name: "Apple Watch Series 10" },
  ];
  const fitbitPicked = selectRelevantProducts(
    FITBIT_PRODUCTS,
    "Fitbit Charge 6",
    strictFitbitOpts(fitbitEn),
  );
  assert.deepEqual(
    fitbitPicked.map((p) => p.name),
    [FITBIT_PRODUCTS[0].name],
    "only Fitbit Charge 6 passes; Charge 5 / Inspire 3 / Versa 4 are blocked",
  );

  // Regression: a single-number model whose model words are all category words
  // (PlayStation 5 Pro → modelTokenGroups []) keeps its brand + digit guard.
  const ps5En = buildModelDeepDiveIdentity(
    { contentProfile: "model-deep-dive", modelPickBrand: "Sony", modelPickName: "PlayStation 5 Pro", topicId: "gaming-consoles" },
    "en",
  );
  assert.equal(ps5En.requireFullModelTokens, false);
  assert.equal(productMatchesModelIdentity("Sony PlayStation 5 Pro Console", ps5En), true);
  assert.equal(productMatchesModelIdentity("Sony PlayStation 4 Console", ps5En), false);

  // E2E: Fitbit Charge 6 draft — Charge 5 / Inspire 3 candidates are rejected
  // before injection; a linked Charge 5 card in the body fails the audit.
  {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "aipick-fitbit-digit-"));
    const slug = "2026-fitness-trackers-model-deep-dive";
    const dir = path.join(root, "content", "posts", slug);
    fs.mkdirSync(dir, { recursive: true });
    const fm = [
      "---",
      "title: 'Fitbit Charge 6: Heart-Rate Zones and Sleep Stages'",
      "description: 'Fitbit Charge 6 specs checked December 2026.'",
      "contentProfile: model-deep-dive",
      "topicId: fitness-trackers",
      "modelPickBrand: Fitbit",
      "modelPickName: Charge 6",
      "modelPickId: fitbit-charge-6",
      "draft: true",
      "automationBuffer: true",
      "---",
      "",
    ].join("\n");
    const enBody = [
      "> **Affiliate disclosure:** This article includes AliExpress affiliate links. If you buy through them, AI Pick & Report may earn a commission at no extra cost to you.",
      "",
      "## Why the Charge 6 matters",
      "",
      "Body text.",
      "",
      "## FAQ",
      "",
      "### Is it worth it?",
      "",
      "Yes.",
      "",
    ].join("\n");
    const koBody = [
      "> **제휴 고지:** 이 글에는 쿠팡 파트너스 제휴(어필리에이트) 링크가 포함되어 있으며, 링크를 통해 구매하시면 추가 비용 없이 수수료를 받을 수 있습니다.",
      "",
      "## 차지 6이 중요한 이유",
      "",
      "본문.",
      "",
      "## 자주 묻는 질문",
      "",
      "### 살 만한가요?",
      "",
      "네.",
      "",
    ].join("\n");
    fs.writeFileSync(path.join(dir, "en.md"), fm + enBody, "utf8");
    fs.writeFileSync(path.join(dir, "ko.md"), fm + koBody, "utf8");
    const coupangRow = (id, name, price) => ({
      productId: id,
      productName: name,
      productPrice: price,
      productUrl: `https://link.coupang.com/re/AFFSDP?lptag=AF0000000&pageKey=${id}`,
      productImage: `https://ads-partners.coupang.com/image1/p-${id}.jpg`,
    });
    const aliRow = (id, title) => ({
      product_id: id,
      product_title: title,
      promotion_link: `https://s.click.aliexpress.com/e/_p-${id}`,
      product_main_image_url: `https://ae-pic-a1.aliexpress-media.com/kf/p-${id}.jpg`,
      target_sale_price: "159.99",
      target_sale_price_currency: "USD",
    });
    const KO_PRODUCTS = [
      coupangRow("1", "핏빗 차지5 피트니스 트래커 스마트워치", 189000),
      coupangRow("2", "핏빗 인스파이어 3 피트니스 트래커", 149000),
      coupangRow("3", "핏빗 차지6 피트니스 트래커 스마트워치", 208300),
    ];
    const EN_PRODUCTS = [
      aliRow("1", "Fitbit Charge 5 Fitness Tracker"),
      aliRow("2", "Fitbit Inspire 3 Fitness Tracker"),
      aliRow("3", "Fitbit Charge 6 Fitness Tracker"),
    ];
    const fetchImpl = async (url) => {
      const u = String(url);
      if (u.includes("api-gateway.coupang.com")) {
        return jsonResponse({ rCode: "0", data: { productData: KO_PRODUCTS } });
      }
      if (u.includes("api-sg.aliexpress.com")) {
        return jsonResponse({ resp_result: { resp_code: 200, result: { products: EN_PRODUCTS } } });
      }
      return new Response("not found", { status: 404 });
    };
    const out = await enrichPostWithAffiliateProducts(slug, {
      rootDir: root,
      env: ENV,
      fetchImpl,
      now: new Date("2026-12-25T04:00:00Z"),
    });
    assert.equal(out.locales.ko.status, "enriched");
    assert.equal(out.locales.en.status, "enriched");
    assert.deepEqual(out.locales.ko.productIds, ["coupang:3"], "Charge 5 / Inspire 3 KO listings are blocked");
    assert.deepEqual(out.locales.en.productIds, ["aliexpress:3"], "Charge 5 / Inspire 3 EN listings are blocked");
    const ko = fs.readFileSync(path.join(dir, "ko.md"), "utf8");
    const en = fs.readFileSync(path.join(dir, "en.md"), "utf8");
    assert.equal(countAffiliateLinks(ko), 1);
    assert.equal(countAffiliateLinks(en), 1);
    assert.ok(ko.includes("핏빗 차지6") && !ko.includes("차지5") && !ko.includes("인스파이어"));
    assert.ok(en.includes("Fitbit Charge 6") && !en.includes("Charge 5") && !en.includes("Inspire 3"));
    const publishGate = auditAffiliateMonetization(root, slug, "publish", { env: ENV });
    assert.deepEqual(publishGate.errors, [], `injected Charge 6 cards pass the brand/model guard: ${publishGate.errors.join(" | ")}`);

    // Precondition: a linked card for another Fitbit model in the same body is
    // caught by the audit (the old single-digit code match let "6" pass alone).
    const badEn = en.replace(
      "## FAQ",
      [
        "## Where to buy: Fitbit Charge 6",
        "",
        "### 1. Fitbit Charge 5 Fitness Tracker — $149.99",
        "",
        "![Fitbit Charge 5 Fitness Tracker — official AliExpress listing image](https://ae-pic-a1.aliexpress-media.com/kf/p-bad.jpg)",
        "",
        '<p><a href="https://s.click.aliexpress.com/e/_bad" target="_blank" rel="sponsored nofollow noopener"><strong>Check the current price on AliExpress →</strong></a></p>',
        "",
        "## FAQ",
      ].join("\n"),
    );
    fs.writeFileSync(path.join(dir, "en.md"), badEn, "utf8");
    const badGate = auditAffiliateMonetization(root, slug, "publish", { env: ENV });
    assert.ok(
      badGate.errors.some((e) => /en\.md: model-deep-dive brand\/model mismatch \(target Fitbit Charge 6\) — "Fitbit Charge 5 Fitness Tracker"/.test(e)),
      `a linked Charge 5 card must fail: ${badGate.errors.join(" | ")}`,
    );
  }
}

// ── 23. BRAND_KO_ALIASES emeet·aoc: webcams alternatives false positive (#780) ──
// The five webcams model-deep-dive advisories (EMEET S600 · EMEET C950 · AOC AC410)
// were false positives: the card brand is named in an explicit alternatives
// section, but BRAND_KO_ALIASES had no emeet / aoc entry, so the alternatives
// exception could not recognise the brand. These tests prove the aliases lift
// ONLY that false positive: a normal section and an alternatives section that
// does not actually name the brand stay blocked.
{
  assert.deepEqual(brandAliases("EMEET"), ["이밋"], "emeet alias added for the webcams alternatives exception");
  assert.deepEqual(brandAliases("AOC"), ["에이오씨"], "aoc alias added for the webcams alternatives exception");
  assert.deepEqual(brandAliases("emeet"), ["이밋"]);
  assert.deepEqual(brandAliases("aoc"), ["에이오씨"]);

  const EN_DISCLOSURE =
    "> **Affiliate disclosure:** This article includes AliExpress affiliate links. If you buy through them, AI Pick & Report may earn a commission at no extra cost to you.";
  const KO_DISCLOSURE =
    "> **제휴 고지:** 이 글에는 쿠팡 파트너스 제휴(어필리에이트) 링크가 포함되어 있으며, 링크를 통해 구매하시면 추가 비용 없이 수수료를 받을 수 있습니다.";

  const makeWebcamRoot = ({ draft = false, en, ko }) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "aipick-webcam-alias-"));
    const slug = "2026-webcams-elgato-facecam-pro-review";
    const dir = path.join(root, "content", "posts", slug);
    fs.mkdirSync(dir, { recursive: true });
    const meta = [
      "contentProfile: model-deep-dive",
      "topicId: webcams",
      "modelPickBrand: Elgato",
      "modelPickName: Facecam Pro",
      "automationBuffer: true",
      `draft: ${draft ? "true" : "false"}`,
    ];
    const wrap = (title, disclosure, card) =>
      ["---", `title: '${title}'`, ...meta, "---", "", disclosure, "", card, ""].join("\n");
    if (en !== undefined) {
      fs.writeFileSync(path.join(dir, "en.md"), wrap("Elgato Facecam Pro Review", EN_DISCLOSURE, en), "utf8");
    }
    if (ko !== undefined) {
      fs.writeFileSync(path.join(dir, "ko.md"), wrap("엘가토 페이스캠 프로 리뷰", KO_DISCLOSURE, ko), "utf8");
    }
    return { root, slug };
  };
  const auditWebcam = ({ root, slug }, env = {}) =>
    auditAffiliateMonetization(root, slug, "publish", { env });

  // (a) 허용 — explicit alternatives section that actually names EMEET → no advisory/error.
  const enAltEmeetCards = [
    "## Verified webcam alternatives on AliExpress (December 2026)",
    "",
    "The EMEET S600 and EMEET C950 are verified alternatives that were actually listed.",
    "",
    "### EMEET S600 4K webcam — $62.30",
    "",
    "![EMEET S600 4K webcam with autofocus and privacy cover — official AliExpress listing image from EMEET Official Store](https://ae-pic-a1.aliexpress-media.com/kf/s600.jpg)",
    "",
    "**Webcam 4K EMEET S600 Webcam for PC USB Camera with Mic** — EMEET Official Store · $62.30. A 4K webcam alternative.",
    "",
    '<p><a href="https://s.click.aliexpress.com/e/_web1" target="_blank" rel="sponsored nofollow noopener"><strong>Check the EMEET S600 on AliExpress →</strong></a></p>',
    "",
    "### EMEET C950 1080p webcam — $18.49",
    "",
    "![EMEET C950 1080p webcam with microphone and privacy cover — official AliExpress listing image](https://ae-pic-a1.aliexpress-media.com/kf/c950.jpg)",
    "",
    "**Webcam 1080P Full HD Web Camera With Microphone & Privacy Cover EMEET C950** — EMEET Tech Store · $18.49. A 1080p webcam alternative.",
    "",
    '<p><a href="https://s.click.aliexpress.com/e/_web2" target="_blank" rel="sponsored nofollow noopener"><strong>Check the EMEET C950 on AliExpress →</strong></a></p>',
  ].join("\n");
  {
    // Legacy published shape (draft:false): the 2 EMEET advisories disappear.
    const gate = auditWebcam(makeWebcamRoot({ draft: false, en: enAltEmeetCards }));
    assert.deepEqual(gate.errors, []);
    assert.deepEqual(gate.advisories, [], "EMEET named in the alternatives section → no legacy advisory");
  }
  {
    // Contract target shape (draft:true): no error either.
    const gate = auditWebcam(makeWebcamRoot({ draft: true, en: enAltEmeetCards }));
    assert.deepEqual(gate.errors, [], "EMEET named in the alternatives section → no blocking error");
    assert.deepEqual(gate.advisories, []);
  }

  // (b) 허용 — KO alternatives section that names AOC (Latin brand) → no advisory/error.
  const koAltAocCard = [
    "## 2026년 12월 쿠팡에서 본 엘가토 4K 웹캠과 대안들",
    "",
    "쿠팡에는 AOC AC410 같은 예산 대안이 올라와 있었습니다.",
    "",
    "### AOC AC410 4K 60FPS 웹캠 — 101,380원",
    "",
    "![AOC AC410 4K 60FPS 웹캠 (쿠팡 파트너스 API 공식 이미지)](https://ads-partners.coupang.com/image1/aoc.jpg)",
    "",
    "**AOC AC410 4K 60FPS 웹캠** — 101,380원, 로켓배송. 1200만 화소, 4K60, PDAF 오토포커스.",
    "",
    '<p><a href="https://link.coupang.com/re/AFFSDP?lptag=AF0000000&pageKey=aoc1" target="_blank" rel="sponsored nofollow noopener"><strong>쿠팡에서 AOC AC410 현재 가격 보기 →</strong></a></p>',
  ].join("\n");
  {
    const gate = auditWebcam(makeWebcamRoot({ draft: false, ko: koAltAocCard }));
    assert.deepEqual(gate.errors, []);
    assert.deepEqual(gate.advisories, [], "AOC named in the alternatives section → no legacy advisory");
  }
  {
    const gate = auditWebcam(makeWebcamRoot({ draft: true, ko: koAltAocCard }));
    assert.deepEqual(gate.errors, [], "AOC named in the alternatives section → no blocking error");
  }

  // (c) 허용 — KO prose names the brand only by its Korean alias (에이오씨).
  // The card heading / alt carry "AOC" but those lines are excluded from the
  // prose check, so this passes only because of the new aoc KO alias.
  const koAltAliasOnly = [
    "## 대안: 예산형 4K 웹캠",
    "",
    "에이오씨 AC410은 10만 원대 4K60 대안입니다.",
    "",
    "### AOC AC410 4K 60FPS 웹캠 — 101,380원",
    "",
    "![AOC AC410 4K 60FPS 웹캠 (쿠팡 파트너스 API 공식 이미지)](https://ads-partners.coupang.com/image1/aoc.jpg)",
    "",
    '<p><a href="https://link.coupang.com/re/AFFSDP?lptag=AF0000000&pageKey=aoc2" target="_blank" rel="sponsored nofollow noopener"><strong>쿠팡에서 현재 가격 보기 →</strong></a></p>',
  ].join("\n");
  {
    const gate = auditWebcam(makeWebcamRoot({ draft: false, ko: koAltAliasOnly }));
    assert.deepEqual(gate.advisories, [], "KO alias 에이오씨 in the alternatives prose satisfies the brand check");
    assert.deepEqual(gate.errors, []);
  }

  // (d) 차단 유지 — a normal (non-alternatives) section card of EMEET / AOC is
  // still a brand mismatch, even though the section text names the brand.
  const enWhereToBuyEmeet = [
    "## Where to buy: Elgato Facecam Pro",
    "",
    "The EMEET S600 is listed as a cheaper webcam.",
    "",
    "### EMEET S600 4K webcam — $62.30",
    "",
    "![EMEET S600 4K webcam with autofocus and privacy cover — official AliExpress listing image](https://ae-pic-a1.aliexpress-media.com/kf/s600.jpg)",
    "",
    '<p><a href="https://s.click.aliexpress.com/e/_web3" target="_blank" rel="sponsored nofollow noopener"><strong>Check the EMEET S600 on AliExpress →</strong></a></p>',
  ].join("\n");
  const koBuyInfoAoc = [
    "## 구매 정보: 엘가토 페이스캠 프로",
    "",
    "AOC AC410은 예산 대안입니다.",
    "",
    "### AOC AC410 4K 60FPS 웹캠 — 101,380원",
    "",
    "![AOC AC410 4K 60FPS 웹캠 (쿠팡 파트너스 API 공식 이미지)](https://ads-partners.coupang.com/image1/aoc.jpg)",
    "",
    '<p><a href="https://link.coupang.com/re/AFFSDP?lptag=AF0000000&pageKey=aoc3" target="_blank" rel="sponsored nofollow noopener"><strong>쿠팡에서 현재 가격 보기 →</strong></a></p>',
  ].join("\n");
  {
    const gate = auditWebcam(makeWebcamRoot({ draft: true, en: enWhereToBuyEmeet }));
    assert.equal(gate.errors.length, 1);
    assert.match(gate.errors[0], /en\.md: model-deep-dive brand\/model mismatch \(target Elgato Facecam Pro\) — "EMEET S600/);
    assert.doesNotMatch(gate.errors[0], /alternatives section/);
  }
  {
    const gate = auditWebcam(makeWebcamRoot({ draft: false, en: enWhereToBuyEmeet }));
    assert.deepEqual(gate.errors, []);
    assert.equal(gate.advisories.length, 1);
    assert.match(gate.advisories[0], /EMEET S600.*legacy advisory — model brand\/model guard/);
    assert.doesNotMatch(gate.advisories[0], /alternatives section/);
  }
  {
    const gate = auditWebcam(makeWebcamRoot({ draft: true, ko: koBuyInfoAoc }));
    assert.equal(gate.errors.length, 1);
    assert.match(gate.errors[0], /ko\.md: model-deep-dive brand\/model mismatch \(target Elgato Facecam Pro\) — "AOC AC410/);
    assert.doesNotMatch(gate.errors[0], /alternatives section/);
  }
  {
    const gate = auditWebcam(makeWebcamRoot({ draft: false, ko: koBuyInfoAoc }));
    assert.deepEqual(gate.errors, []);
    assert.equal(gate.advisories.length, 1);
    assert.match(gate.advisories[0], /AOC AC410.*legacy advisory — model brand\/model guard/);
  }

  // (e) 차단 유지 — explicit alternatives section, but the card's brand is NOT
  // written in the section prose (only in the excluded heading/alt) → blocked.
  const enAltUnnamed = [
    "## Verified webcam alternatives on AliExpress",
    "",
    "A compact 4K webcam and a 1080p webcam that were actually listed.",
    "",
    "### EMEET S600 4K webcam — $62.30",
    "",
    "![EMEET S600 4K webcam with autofocus and privacy cover — official AliExpress listing image](https://ae-pic-a1.aliexpress-media.com/kf/s600.jpg)",
    "",
    "**4K USB webcam with autofocus and privacy cover** — $62.30. A compact alternative.",
    "",
    '<p><a href="https://s.click.aliexpress.com/e/_web4" target="_blank" rel="sponsored nofollow noopener"><strong>Check the current price on AliExpress →</strong></a></p>',
  ].join("\n");
  const koAltUnnamed = [
    "## 대안들",
    "",
    "예산형 4K 웹캠이 하나 올라와 있었습니다.",
    "",
    "### AOC AC410 4K 60FPS 웹캠 — 101,380원",
    "",
    "![AOC AC410 4K 60FPS 웹캠 (쿠팡 파트너스 API 공식 이미지)](https://ads-partners.coupang.com/image1/aoc.jpg)",
    "",
    '<p><a href="https://link.coupang.com/re/AFFSDP?lptag=AF0000000&pageKey=aoc4" target="_blank" rel="sponsored nofollow noopener"><strong>쿠팡에서 현재 가격 보기 →</strong></a></p>',
  ].join("\n");
  {
    const gate = auditWebcam(makeWebcamRoot({ draft: true, en: enAltUnnamed }));
    assert.equal(gate.errors.length, 1);
    assert.match(gate.errors[0], /alternatives section does not name this product's brand/);
  }
  {
    const gate = auditWebcam(makeWebcamRoot({ draft: false, en: enAltUnnamed }));
    assert.deepEqual(gate.errors, []);
    assert.equal(gate.advisories.length, 1);
    assert.match(gate.advisories[0], /EMEET S600.*alternatives section does not name this product's brand.*legacy advisory/);
  }
  {
    const gate = auditWebcam(makeWebcamRoot({ draft: true, ko: koAltUnnamed }));
    assert.equal(gate.errors.length, 1);
    assert.match(gate.errors[0], /AOC AC410.*alternatives section does not name this product's brand/);
  }
  {
    const gate = auditWebcam(makeWebcamRoot({ draft: false, ko: koAltUnnamed }));
    assert.deepEqual(gate.errors, []);
    assert.equal(gate.advisories.length, 1);
    assert.match(gate.advisories[0], /AOC AC410.*alternatives section does not name this product's brand.*legacy advisory/);
  }

  // (f) 대상 모델(Elgato Facecam Pro) 일치 카드는 종전대로 통과 (별칭 추가 회귀 없음).
  const enTargetCard = [
    "## Where to buy: Elgato Facecam Pro",
    "",
    "### Elgato Facecam Pro 4K webcam — $299.99",
    "",
    "![Elgato Facecam Pro 4K webcam — official AliExpress listing image](https://ae-pic-a1.aliexpress-media.com/kf/facecam.jpg)",
    "",
    '<p><a href="https://s.click.aliexpress.com/e/_web5" target="_blank" rel="sponsored nofollow noopener"><strong>Check the current price on AliExpress →</strong></a></p>',
  ].join("\n");
  {
    const gate = auditWebcam(makeWebcamRoot({ draft: false, en: enTargetCard }));
    assert.deepEqual(gate.errors, []);
    assert.deepEqual(gate.advisories, [], "the target model card still passes");
  }
}

// ── 24. EN action-cameras accessory guard (live 2026-12-25 Osmo Action 5 Pro draft) ──
{
  // The two AliExpress cards attached to 2026-action-cameras-model-deep-dive
  // (en.md, 14:03 replenish draft) were not the camera: a replacement back
  // lens ($42.30) and a spare battery ($44.55). Both named DJI + Osmo + 5 Pro,
  // so the model guard accepted them; action-cameras had no blocked terms.
  const osmoMeta = {
    contentProfile: "model-deep-dive",
    modelPickBrand: "DJI",
    modelPickName: "Osmo Action 5 Pro",
    topicId: "action-cameras",
  };
  const osmoEn = buildModelDeepDiveIdentity(osmoMeta, "en");
  const osmoKo = buildModelDeepDiveIdentity(osmoMeta, "ko");
  assert.equal(osmoEn.complete, true);
  assert.deepEqual(osmoEn.codeTokens, ["5"]);
  assert.equal(osmoEn.requireFullModelTokens, true);
  assert.ok(osmoEn.modelTokenGroups.some((g) => g.includes("osmo")), "model groups keep osmo");
  assert.ok(!osmoEn.modelTokenGroups.some((g) => g.includes("action")), "action is a category word, not a model token");
  assert.ok(osmoEn.categoryTerms.includes("action camera") && osmoEn.categoryTerms.includes("action cam"));
  assert.ok(osmoKo.categoryTerms.includes("액션캠"), "KO action-cameras category terms are registered");
  assert.equal(
    productMatchesModelIdentity("DJI Osmo Action 5 pro 스탠더드 콤보 액션캠", osmoKo),
    true,
    "existing KO Standard Combo body card still matches the model identity",
  );
  assert.equal(
    productMatchesModelIdentity("DJI Osmo Action 5 pro 어드밴처 콤보 액션캠", osmoKo),
    true,
    "existing KO Adventure Combo body card still matches the model identity",
  );

  // Blocked-term table after the 2026-12-25 independent review (over-blocking
  // fix): the leak cards stay blocked by specific accessory phrases, while the
  // standalone words that killed genuine DJI bundles ("3 Batteries", "Battery
  // Case", "Adapter Mount", "DJI Mic 2") are gone.
  const osmoBlocked = topicBlockedTerms("action-cameras");
  for (const term of [
    "replacement", "replacement lens", "back lens", "front lens", "camera lens", "lens module",
    "backup battery", "spare battery", "replacement battery", "battery charger", "charging case", "charging dock",
    "docking station", "bracket", "clamp", "chest mount", "helmet mount", "waterproof case",
    "dive case", "dive housing", "housing", "cage", "screen protector", "tempered glass",
    "protective film", "silicone cover", "nd filter", "cpl filter", "uv filter", "strap",
    "straps", "lanyard", "harness", "tripod", "monopod", "selfie stick", "gimbal",
    "floating grip", "remote control", "microphone", "spare part", "spare parts", "repair",
    "repair part", "repair parts", "lens protector", "lens cover", "lens cap", "lens guard",
    "lens filter", "lens ring", "protector", "filter",
    // 2026-12-25 16:09 KST publish-slot b10c0686 re-injection: bezel frame + bags
    "bezel", "bezel frame", "screen bezel", "storage bag", "carrying bag", "travel bag",
    "shoulder bag", "protection bag", "protective bag", "handbag", "camera bag",
    "carrying case", "travel case",
  ]) {
    assert.ok(osmoBlocked.includes(term), `action-cameras blocked terms must include "${term}"`);
  }
  for (const overBlocker of [
    "battery", "batteries", "mount", "mounts", "case", "handle", "grip", "remote", "mic",
    "charging", "charger", "adapter", "screw", "used", "parts", "accessory", "accessories",
  ]) {
    assert.ok(!osmoBlocked.includes(overBlocker), `over-blocking standalone term "${overBlocker}" must be removed`);
  }
  for (const keep of ["action camera", "action cam", "combo", "standard combo", "adventure combo", "4k", "waterproof"]) {
    assert.ok(!osmoBlocked.includes(keep), `main-unit word "${keep}" must never be blocked`);
  }

  const OSMO_BODIES = [
    "DJI Osmo Action 5 Pro Standard Combo",
    "DJI Osmo Action 5 Pro Adventure Combo",
    "DJI Osmo Action 5 Pro Action Camera",
    "DJI Osmo Action 5 Pro 4K Action Camera 20m Waterproof Dual OLED Touchscreen",
  ];
  // Genuine DJI bundles that the first revision over-blocked (independent
  // review 2026-12-25): "3 Batteries", "Battery Case", "Adapter Mount" and
  // "DJI Mic 2" are part of official combo titles and must stay selectable.
  const OSMO_BUNDLES = [
    "ALL New DJI Osmo Action 5 Pro Adventure Combo 4K Action Camera 12h Extended Battery Life With 3 Batteries, 1.5m Extension Rod, Battery Case",
    "DJI Osmo Action 5 Pro Adventure Combo 4K/120fps Camera Bundle with 3 Batteries",
    "DJI Osmo Action 5 Pro Standard Combo with Quick Release Adapter Mount",
    "DJI Osmo Action 5 Pro Vlogging Combo with DJI Mic 2",
  ];
  const OSMO_KEPT = [...OSMO_BODIES, ...OSMO_BUNDLES];
  const OSMO_ACCESSORIES = [
    "Replacement Camera Back Lens For DJI Osmo Action 5 Pro Action Camera Lens Module Repair Parts",
    "DJI Osmo Action Extreme Cold Battery 1950mAh for DJI Osmo Action 3/4/6/5 Pro & Osmo 360/360 II Enhanced Endurance Replacement Battery for Winter Sports Backup Battery Spare Parts Accessories",
    "DJI Osmo Action 5 Pro Screen Protector Tempered Glass 2 Pack",
    "DJI Osmo Action 5 Pro Magnetic Quick Release Mount Adapter Bracket",
    "DJI Osmo Action 5 Pro Waterproof Case Dive Housing Underwater 60m",
    "DJI Osmo Action 5 Pro ND Filter Set CPL UV",
    "DJI Osmo Action 5 Pro Battery Charger Charging Dock",
    "DJI Osmo Action 5 Pro Chest Strap Harness Selfie Stick Tripod",
    "DJI Osmo Action 5 Pro Camera Cage Vlog Frame",
    "DJI Osmo Action 5 Pro Replacement Lens Protector Cover Cap Ring Kit",
    "DJI Osmo Action 5 Pro Wireless Microphone Remote Control Charging Case Silicone Cover",
  ];
  // Re-injected at 2026-12-25 16:09 KST (publish-slot b10c0686) right after
  // PR #44 merged: both open with the compatible-part prefix "For DJI Osmo …".
  const OSMO_REINJECTED = [
    "For DJI Osmo Action 5 Pro Main LCD Screen Bezel Frame",
    "For DJI Osmo Action 3/4/5 pro Storage Bag Sports Camera Shoulder Protection Bag Portable Travel Prevention Handbag Box",
  ];
  const OSMO_PRODUCTS = [
    ...OSMO_ACCESSORIES.map((name) => ({ name })),
    ...OSMO_REINJECTED.map((name) => ({ name })),
    ...OSMO_KEPT.map((name) => ({ name })),
  ];
  const osmoModelOpts = {
    modelMode: true,
    requireBrandMatch: true,
    brandTokens: osmoEn.brandTokens,
    modelTokens: osmoEn.modelTokens,
    modelTokenGroups: osmoEn.modelTokenGroups,
    requireFullModelTokens: osmoEn.requireFullModelTokens,
    codeTokens: osmoEn.codeTokens,
    categoryTerms: osmoEn.categoryTerms,
  };
  // Precondition: without the blocked-term guard both leak cards (and every
  // other accessory) would pass the brand/model identity guard.
  const osmoUnguarded = selectRelevantProducts(OSMO_PRODUCTS, "DJI 4K action camera", osmoModelOpts).map((p) => p.name);
  assert.ok(osmoUnguarded.includes(OSMO_ACCESSORIES[0]), "precondition: replacement back lens passes model guard without blocked terms");
  assert.ok(osmoUnguarded.includes(OSMO_ACCESSORIES[1]), "precondition: spare battery passes model guard without blocked terms");
  for (const name of OSMO_ACCESSORIES) {
    assert.ok(osmoUnguarded.includes(name), `precondition: accessory passes model guard without blocked terms: ${name}`);
  }
  for (const name of OSMO_REINJECTED) {
    assert.ok(osmoUnguarded.includes(name), `precondition: re-injected card passes model guard without blocked terms: ${name}`);
  }
  // Every retained phrase actually drops an otherwise-valid model title.
  for (const term of [
    "replacement lens", "back lens", "front lens", "camera lens", "lens module",
    "backup battery", "spare battery", "replacement battery", "battery charger", "charging case", "charging dock",
    "docking station", "bracket", "clamp", "chest mount", "helmet mount", "waterproof case",
    "dive case", "dive housing", "housing", "cage", "screen protector", "tempered glass",
    "protective film", "silicone cover", "nd filter", "cpl filter", "uv filter", "strap",
    "straps", "lanyard", "harness", "tripod", "monopod", "selfie stick", "gimbal",
    "floating grip", "remote control", "microphone", "spare part", "spare parts", "repair",
    "repair part", "repair parts", "lens protector", "lens cover", "lens cap", "lens guard",
    "lens filter", "lens ring",
    "bezel", "bezel frame", "screen bezel", "storage bag", "carrying bag", "travel bag",
    "shoulder bag", "protection bag", "protective bag", "handbag", "camera bag",
    "carrying case", "travel case",
  ]) {
    const probe = `DJI Osmo Action 5 Pro ${term}`;
    assert.equal(
      selectRelevantProducts([{ name: probe }], "DJI 4K action camera", { ...osmoModelOpts, blockedTerms: osmoBlocked }).length,
      0,
      `retained blocked term "${term}" must drop an otherwise-valid model title`,
    );
  }
  const osmoPicked = selectRelevantProducts(OSMO_PRODUCTS, "DJI 4K action camera", {
    ...osmoModelOpts,
    blockedTerms: osmoBlocked,
  }).map((p) => p.name).sort();
  assert.deepEqual(
    osmoPicked,
    [...OSMO_KEPT].sort(),
    "action-cameras model mode: the leak cards, the re-injected bezel/bag cards and 9 accessories are blocked; every real body and genuine DJI bundle stays",
  );
  // Category mode (no model pick): the same accessories are blocked, bodies + bundles survive.
  const osmoCategoryPicked = selectRelevantProducts(OSMO_PRODUCTS, "4K action camera", {
    blockedTerms: osmoBlocked,
  }).map((p) => p.name).sort();
  assert.deepEqual(osmoCategoryPicked, [...OSMO_KEPT].sort(), "action-cameras category mode: accessories blocked, bodies + bundles survive");

  // Over-blocking fix regression: the four genuine bundle titles from the
  // independent review stay KEPT in both modes.
  for (const title of OSMO_BUNDLES) {
    assert.ok(osmoPicked.includes(title), `genuine DJI bundle must be KEPT in model mode: ${title}`);
    assert.ok(osmoCategoryPicked.includes(title), `genuine DJI bundle must be KEPT in category mode: ${title}`);
  }
  // And the 2 leak cards + 9 additional accessories stay BLOCKED.
  assert.equal(OSMO_ACCESSORIES.length, 11, "2 leak cards + 9 additional accessories");
  for (const name of OSMO_ACCESSORIES) {
    assert.ok(!osmoPicked.includes(name), `accessory must stay BLOCKED in model mode: ${name}`);
    assert.ok(!osmoCategoryPicked.includes(name), `accessory must stay BLOCKED in category mode: ${name}`);
  }

  // Re-injected cards (2026-12-25 16:09 KST b10c0686): blocked by the new
  // terms in both modes, and twice over by the compatible-part prefix guard.
  for (const name of OSMO_REINJECTED) {
    assert.ok(!osmoPicked.includes(name), `re-injected card must be BLOCKED in model mode: ${name}`);
    assert.ok(!osmoCategoryPicked.includes(name), `re-injected card must be BLOCKED in category mode: ${name}`);
    assert.equal(isCompatibleAccessoryTitle(name), true, `re-injected card opens with the "For " compatible-part prefix: ${name}`);
    assert.equal(
      productMatchesModelIdentity(name, osmoEn),
      false,
      `a "For " compatible-part title never matches the model identity, even with DJI + Osmo + 5 Pro in it: ${name}`,
    );
  }

  // Root defence — "For <brand model> …" prefix guard. Genuine DJI bodies and
  // official bundles name the brand first and must never start with "For ".
  for (const name of OSMO_KEPT) {
    assert.equal(
      isCompatibleAccessoryTitle(name),
      false,
      `genuine DJI body/bundle title must not look like a compatible part: ${name}`,
    );
  }
  assert.equal(isCompatibleAccessoryTitle("For Samsung Galaxy S25 Ultra Case"), true);
  assert.equal(isCompatibleAccessoryTitle("for DJI Osmo Action 5 Pro ND Filter"), true, "prefix match is case-insensitive");
  // Prefix guard alone (blocked terms off) drops the two For-prefixed cards in
  // model mode and keeps every genuine body/bundle.
  const osmoPrefixModel = selectRelevantProducts(OSMO_PRODUCTS, "DJI 4K action camera", {
    ...osmoModelOpts,
    rejectCompatiblePrefix: true,
    blockedTerms: [],
  }).map((p) => p.name);
  for (const name of OSMO_REINJECTED) {
    assert.ok(!osmoPrefixModel.includes(name), `For-prefix guard alone must drop the re-injected card in model mode: ${name}`);
  }
  for (const name of OSMO_KEPT) {
    assert.ok(osmoPrefixModel.includes(name), `For-prefix guard must keep the genuine DJI body/bundle: ${name}`);
  }
  // Category mode (collectProductsForLocale passes the option for action-cameras).
  const osmoPrefixCategory = selectRelevantProducts(OSMO_PRODUCTS, "4K action camera", {
    rejectCompatiblePrefix: true,
    blockedTerms: [],
  }).map((p) => p.name);
  for (const name of OSMO_REINJECTED) {
    assert.ok(!osmoPrefixCategory.includes(name), `For-prefix guard alone must drop the re-injected card in category mode: ${name}`);
  }
  for (const name of OSMO_KEPT) {
    assert.ok(osmoPrefixCategory.includes(name), `For-prefix guard must keep the genuine DJI body/bundle in category mode: ${name}`);
  }
  // The prefix guard is not a blanket rule for other topics' category mode:
  // a main-unit TV listing that happens to open with "for " still passes
  // television's own guard (no option passed there).
  const tvForTitle = "for Master Tech Japan 43 50 55 65 Inch 4K Smart LED TV China Price in Pakistan New Products Television";
  assert.equal(isCompatibleAccessoryTitle(tvForTitle), true);
  assert.equal(
    selectRelevantProducts([{ name: tvForTitle }], "Smart TV 55 inch 4K", { blockedTerms: topicBlockedTerms("television") }).length,
    1,
    "television category mode is unchanged by the action-cameras prefix guard",
  );

  // Audit gate: a re-injected "For …" card in a model deep-dive draft fails
  // closed as a compatible-part listing; a genuine body card passes.
  {
    const makeActionCamRoot = (cardName) => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), "aipick-actioncams-"));
      const slug = "2026-action-cameras-model-deep-dive";
      const dir = path.join(root, "content", "posts", slug);
      fs.mkdirSync(dir, { recursive: true });
      const meta = [
        "contentProfile: model-deep-dive",
        "topicId: action-cameras",
        "modelPickBrand: DJI",
        "modelPickName: Osmo Action 5 Pro",
        "automationBuffer: true",
        "draft: true",
      ];
      const en = [
        "---",
        "title: 'DJI Osmo Action 5 Pro deep dive'",
        ...meta,
        "---",
        "",
        "> **Affiliate disclosure:** This article includes AliExpress affiliate links. If you buy through them, AI Pick & Report may earn a commission at no extra cost to you.",
        "",
        "## Where to buy: DJI Osmo Action 5 Pro",
        "",
        `### 1. ${cardName} — $19.39`,
        "",
        `![${cardName} — official AliExpress listing image](https://ae-pic-a1.aliexpress-media.com/kf/card.jpg)`,
        "",
        '<p><a href="https://s.click.aliexpress.com/e/_actioncam1" target="_blank" rel="sponsored nofollow noopener"><strong>Check the current price on AliExpress →</strong></a></p>',
        "",
        "## FAQ",
        "",
        "### Is it worth it?",
        "",
        "Yes.",
        "",
      ].join("\n");
      const ko = [
        "---",
        "title: 'DJI 오스모 액션 5 프로 심층 분석'",
        ...meta,
        "---",
        "",
        "> **제휴 고지:** 이 글에는 쿠팡 파트너스 제휴(어필리에이트) 링크가 포함되어 있으며,",
        "",
        "## 자주 묻는 질문",
        "",
        "### 살 만한가요?",
        "",
        "네.",
        "",
      ].join("\n");
      fs.writeFileSync(path.join(dir, "en.md"), en, "utf8");
      fs.writeFileSync(path.join(dir, "ko.md"), ko, "utf8");
      return { root, slug };
    };

    const { root: bezelRoot, slug: bezelSlug } = makeActionCamRoot(OSMO_REINJECTED[0]);
    const bezelGate = auditAffiliateMonetization(bezelRoot, bezelSlug, "publish", { env: {} });
    assert.equal(bezelGate.errors.length, 1, `the For-prefixed card is the only error: ${bezelGate.errors.join(" | ")}`);
    assert.match(
      bezelGate.errors[0],
      /en\.md: model-deep-dive compatible-part listing \(title starts with "For "\) — "For DJI Osmo Action 5 Pro Main LCD Screen Bezel Frame"/,
    );
    const { root: bagRoot, slug: bagSlug } = makeActionCamRoot(OSMO_REINJECTED[1]);
    const bagGate = auditAffiliateMonetization(bagRoot, bagSlug, "publish", { env: {} });
    assert.equal(bagGate.errors.length, 1);
    assert.match(bagGate.errors[0], /compatible-part listing \(title starts with "For "\)/);
    const { root: bodyRoot, slug: bodySlug } = makeActionCamRoot("DJI Osmo Action 5 Pro Standard Combo");
    const bodyGate = auditAffiliateMonetization(bodyRoot, bodySlug, "publish", { env: {} });
    assert.deepEqual(bodyGate.errors, [], "a genuine DJI body card passes the audit gate");
  }

  // EN category query moved off the bare "action camera" phrase.
  const osmoCatQ = buildAffiliateQueries({ topicId: "action-cameras", title: "x", tags: [] }, "en");
  assert.deepEqual(osmoCatQ.primary, ["4K action camera"]);
  const osmoModelQ = buildAffiliateQueries({ ...osmoMeta, title: "x", tags: [] }, "en");
  assert.ok(osmoModelQ.primary.includes("DJI Osmo Action 5 Pro"));
  assert.deepEqual(osmoModelQ.fallback, ["4K action camera"]);
  const osmoKoQ = buildAffiliateQueries({ topicId: "action-cameras", title: "x", tags: [] }, "ko");
  assert.deepEqual(osmoKoQ.primary, ["액션캠"], "KO action-cameras query unchanged");
}

// ── 25. Meta topic reinjection guard + universal parts/goods guard (#780, 2026-12-25) ──
{
  // Live evidence: 2026-12-25 meta-solo-apartment-essentials-scenario-guide
  // draft was re-enriched through META_CATEGORY_LANES (fans · purifiers ·
  // earbuds · air fryers · robot vacs · heating) and pulled
  // "Alien Stage Campus AU Acrylic Stand Set Fan Gift Collection" ($3.68),
  // "For For Hisense Air Purifier Filter Compatible KJ400F" ($33.26),
  // "BOSMOO 가정용 리모컨 스탠드 선풍기 14인치" (29,800원) and
  // "라빌리 MLA023C 펫 공기청정기" (329,000원).

  // 25a. Meta / cross-category topics are skipped at the source.
  assert.equal(
    isMetaTopicAffiliateSkip({
      topicId: "meta-solo-apartment-essentials-scenario-benchmark",
      contentProfile: "scenario-guide",
    }),
    true,
    "the 2026-12-25 scenario-guide meta topic must be skipped",
  );
  assert.equal(isMetaTopicAffiliateSkip({ topicId: "meta-under-300", contentProfile: "head-to-head" }), true);
  assert.equal(
    isMetaTopicAffiliateSkip({ topicId: "archived-family-3-5-load", contentProfile: "scenario-guide" }),
    true,
    "a scenario-guide without a registered single-category topic query is skipped too",
  );
  assert.equal(
    isMetaTopicAffiliateSkip({ topicId: "electric-fans", contentProfile: "scenario-guide" }),
    false,
    "a single-category scenario guide keeps its topic query and guards",
  );
  assert.equal(isMetaTopicAffiliateSkip({ topicId: "air-purifiers", contentProfile: "buying-guide" }), false);
  assert.equal(isMetaTopicAffiliateSkip({ topicId: "air-fryers", contentProfile: "model-deep-dive" }), false);

  // 25b. Universal off-intent terms are on every topic's blocked list and
  // reject the observed goods / compatible-filter phrases.
  const ALIEN_STAGE = "Alien Stage Campus AU Acrylic Stand Set Fan Gift Collection";
  const HISENSE_FILTER = "For For Hisense Air Purifier Filter Compatible KJ400F";
  for (const topicId of ["electric-fans", "air-purifiers", "rice-cookers", "clothes-dryers", "air-fryers", "washing-machines", "refrigerators", "dishwashers"]) {
    const blocked = topicBlockedTerms(topicId);
    for (const term of ["acrylic stand", "gift collection", "compatible filter", "filter compatible", "replacement filter", "for for "]) {
      assert.ok(blocked.includes(term), `${topicId} blocked list must include universal term "${term}"`);
    }
  }
  assert.equal(
    selectRelevantProducts([{ name: ALIEN_STAGE }], "tower fan", {
      blockedTerms: topicBlockedTerms("electric-fans"),
    }).length,
    0,
    "a collectible whose title carries the lane word \"fan\" must be blocked even in electric-fans",
  );
  assert.equal(
    selectRelevantProducts([{ name: HISENSE_FILTER }], "HEPA air purifier", {
      blockedTerms: topicBlockedTerms("air-purifiers"),
    }).length,
    0,
    "a compatible filter must be blocked even in air-purifiers",
  );
  for (const name of [
    "HEPA Replacement Filter for Levoit Core 300",
    "Air Purifier Filter Compatible with Winix 5500-2",
    "Acrylic Stand Figure for Desk",
    "Anime Fan Gift Collection Keychain",
  ]) {
    assert.equal(
      selectRelevantProducts([{ name }], "HEPA air purifier", {
        blockedTerms: topicBlockedTerms("air-purifiers"),
      }).length,
      0,
      `universal parts/goods guard must block: ${name}`,
    );
  }

  // 25c. Genuine main units of the normal topics stay eligible (no over-blocking).
  const keptMainUnits = [
    ["electric-fans", "tower fan", ["Vornado 660 Large Air Circulator Fan", "Dreo Pilot Max 42 inch Tower Fan"]],
    ["air-purifiers", "HEPA air purifier", ["LEVOIT Core 300 Air Purifier with HEPA Filter", "Winix 5500-2 Air Purifier with HEPA Filter"]],
    ["rice-cookers", "electric rice cooker", ["Cuchen Brain IH Electric Pressure Rice Cooker 6-Person CRH-TWK0670W"]],
    ["clothes-dryers", "clothes dryer", ["LG Tromm RH10WTA 10kg Heat Pump Clothes Dryer"]],
    ["washing-machines", "fully automatic washing machine", ["Samsung WF80H21BDW 21kg Front Load Washing Machine"]],
    ["air-fryers", "air fryer oven", ["Ninja Foodi Dual Zone DZ401 Air Fryer"]],
    ["dishwashers", "built-in dishwasher", ["24 Inch Built-In Dishwasher, 16 Place Settings Stainless Steel"]],
    ["refrigerators", "french door refrigerator", ["Samsung RF29BB8600 French Door Refrigerator"]],
  ];
  for (const [topicId, query, names] of keptMainUnits) {
    const picked = selectRelevantProducts(
      names.map((name) => ({ name })),
      query,
      {
        blockedTerms: topicBlockedTerms(topicId),
        requiredTerms: topicRequiredTerms(topicId, "en"),
      },
    ).map((p) => p.name);
    assert.deepEqual([...picked].sort(), [...names].sort(), `genuine main units must stay eligible for ${topicId}`);
  }
  // Category queries for the normal topics are unchanged.
  assert.deepEqual(buildAffiliateQueries({ topicId: "electric-fans", title: "x", tags: [] }, "en").primary, ["tower fan"]);
  assert.deepEqual(buildAffiliateQueries({ topicId: "air-purifiers", title: "x", tags: [] }, "en").primary, ["HEPA air purifier"]);

  // 25d. E2E — the meta scenario-guide draft never reaches the partner APIs,
  // stays link-free, and the publish gate defers it while keys are configured.
  {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "aipick-meta-guard-"));
    const slug = "2026-meta-solo-apartment-essentials-scenario-guide-20261225";
    const dir = path.join(root, "content", "posts", slug);
    fs.mkdirSync(dir, { recursive: true });
    const en = [
      "---",
      "title: 'One-person apartment essentials: five scenarios from winter sealed air to summer outlet math'",
      "description: 'Scenario checklist for solo studios—fans, purifiers, earbuds, air fryers, robot vacs—with specs, yearly filter math, and who should buy or skip.'",
      "tags:",
      "  - solo apartment",
      "  - cross-category",
      "  - scenario guide",
      "  - winter heating",
      "  - home essentials",
      "contentProfile: scenario-guide",
      "topicId: meta-solo-apartment-essentials-scenario-benchmark",
      "draft: true",
      "noindex: true",
      "automationBuffer: true",
      "---",
      "",
      "> **Affiliate disclosure:** This article participates in the AliExpress affiliate program; where affiliate links are included, AI Pick & Report may earn a commission at no extra cost to you. Product listings and official product images below, when present, were retrieved from the partner APIs on 25 December 2026; prices and availability change often.",
      "",
      "## Checklist: map the flat before any cross-category cart",
      "",
      "Body text.",
      "",
      "## FAQ",
      "",
      "### Is it for a studio?",
      "",
      "Yes.",
      "",
    ].join("\n");
    const ko = [
      "---",
      "title: '1인 원룸 필수 가전: 겨울 밀폐 공기부터 여름 콘센트 분배까지 다섯 시나리오'",
      "description: '선풍기·공기청정기·이어폰·에어프라이어·로봇청소기 교차 시나리오—스펙·연 필터비·추천·패스 기준, 검증일 2026년 12월 25일.'",
      "tags:",
      "  - 1인 가구",
      "  - 교차 카테고리",
      "  - 시나리오 가이드",
      "  - 겨울 난방",
      "  - 홈 필수품",
      "contentProfile: scenario-guide",
      "topicId: meta-solo-apartment-essentials-scenario-benchmark",
      "draft: true",
      "noindex: true",
      "automationBuffer: true",
      "---",
      "",
      "> **제휴 고지:** 이 포스팅은 쿠팡 파트너스 제휴(어필리에이트) 활동의 일환으로, 제휴 링크가 포함된 해당 목록이 있는 경우 링크를 통해 구매하시면 추가 비용 없이 AI Pick & Report가 일정액의 수수료를 받을 수 있습니다.",
      "",
      "## 체크리스트: 교차 카테고리 장바구니 전에 평면부터",
      "",
      "본문.",
      "",
      "## 자주 묻는 질문",
      "",
      "### 원룸용인가요?",
      "",
      "네.",
      "",
    ].join("\n");
    fs.writeFileSync(path.join(dir, "en.md"), en, "utf8");
    fs.writeFileSync(path.join(dir, "ko.md"), ko, "utf8");

    const aliRow = (id, title, price) => ({
      product_id: id,
      product_title: title,
      promotion_link: `https://s.click.aliexpress.com/e/_meta-${id}`,
      product_main_image_url: `https://ae-pic-a1.aliexpress-media.com/kf/meta-${id}.jpg`,
      target_sale_price: price,
      target_sale_price_currency: "USD",
    });
    const coupangRow = (id, name, price) => ({
      productId: id,
      productName: name,
      productPrice: price,
      productUrl: `https://link.coupang.com/re/AFFSDP?lptag=AF0000000&pageKey=${id}`,
      productImage: `https://ads-partners.coupang.com/image1/meta-${id}.jpg`,
    });
    const calls = [];
    const fetchImpl = async (url) => {
      const u = String(url);
      calls.push(u);
      if (u.includes("api-gateway.coupang.com")) {
        return jsonResponse({
          rCode: "0",
          data: {
            productData: [
              coupangRow("7001", "BOSMOO 가정용 리모컨 스탠드 선풍기 14인치", 29800),
              coupangRow("7002", "라빌리 MLA023C 펫 공기청정기", 329000),
            ],
          },
        });
      }
      if (u.includes("api-sg.aliexpress.com")) {
        return jsonResponse({
          resp_result: {
            resp_code: 200,
            result: {
              products: [
                aliRow("8001", ALIEN_STAGE, "3.68"),
                aliRow("8002", HISENSE_FILTER, "33.26"),
              ],
            },
          },
        });
      }
      return new Response("not found", { status: 404 });
    };

    const out = await enrichPostWithAffiliateProducts(slug, {
      rootDir: root,
      env: ENV,
      fetchImpl,
      now: new Date("2026-12-25T13:00:00Z"),
    });
    assert.equal(out.status, "skipped_meta_topic");
    assert.equal(calls.length, 0, "no META_CATEGORY_LANES / partner API query may be sent for a meta topic");

    const enAfter = fs.readFileSync(path.join(dir, "en.md"), "utf8");
    const koAfter = fs.readFileSync(path.join(dir, "ko.md"), "utf8");
    assert.equal(countAffiliateLinks(enAfter), 0);
    assert.equal(countAffiliateLinks(koAfter), 0);
    assert.ok(!enAfter.includes("Where to buy"));
    assert.ok(!koAfter.includes("구매 정보"));
    for (const bad of ["Alien Stage", "Acrylic", "KJ400F", "Hisense", "BOSMOO", "라빌리", "MLA023C"]) {
      assert.ok(!enAfter.includes(bad) && !koAfter.includes(bad), `mismatched listing must not be re-injected: ${bad}`);
    }

    // Draft phase: meta topic is link-free by policy (2026-12-28 몰리 정정,
    // selahim_platform#780 issuecomment-8146482089) → no error, no warning.
    const draftGate = auditAffiliateMonetization(root, slug, "draft", { env: ENV });
    assert.deepEqual(draftGate.errors, []);
    assert.deepEqual(
      draftGate.warnings,
      [],
      "a meta topic is allowed link-free — no zero-link warning in draft phase",
    );

    // Publish phase with keys: 소개·메타 페이지는 제휴 링크 없이 허용 → 0 links is
    // NOT an error for a meta topic. publish-draft.mjs can go live link-free.
    const publishGate = auditAffiliateMonetization(root, slug, "publish", { env: ENV });
    assert.deepEqual(
      publishGate.errors,
      [],
      "meta topic must pass the publish gate link-free even when partner keys are configured",
    );
    assert.deepEqual(publishGate.warnings, [], "meta topic publish gate emits no zero-link warning");

    // Control — the same 0-link publish gate still fails closed for a normal
    // (non-meta) topic when partner keys are configured.
    const controlRoot = fs.mkdtempSync(path.join(os.tmpdir(), "aipick-zerolink-control-"));
    const controlSlug = "2026-electric-fans-buying-guide";
    const controlDir = path.join(controlRoot, "content", "posts", controlSlug);
    fs.mkdirSync(controlDir, { recursive: true });
    fs.writeFileSync(
      path.join(controlDir, "en.md"),
      en.replace(
        "topicId: meta-solo-apartment-essentials-scenario-benchmark",
        "topicId: electric-fans",
      ).replace("contentProfile: scenario-guide", "contentProfile: buying-guide"),
      "utf8",
    );
    fs.writeFileSync(
      path.join(controlDir, "ko.md"),
      ko.replace(
        "topicId: meta-solo-apartment-essentials-scenario-benchmark",
        "topicId: electric-fans",
      ).replace("contentProfile: scenario-guide", "contentProfile: buying-guide"),
      "utf8",
    );
    const controlGate = auditAffiliateMonetization(controlRoot, controlSlug, "publish", { env: ENV });
    assert.equal(controlGate.errors.length, 2, "a non-meta 0-link post still blocks at publish with keys");
    assert.ok(controlGate.errors.some((e) => /en\.md: no Coupang Partners \/ AliExpress affiliate link/.test(e)));
    assert.ok(controlGate.errors.some((e) => /ko\.md: no Coupang Partners \/ AliExpress affiliate link/.test(e)));
    assert.ok(
      controlGate.errors.every((e) => /enrichment keys are configured but no partner listing was injected/.test(e)),
    );

    // Publish phase without keys: the 0-link gate is unchanged (not an error).
    const noKeyGate = auditAffiliateMonetization(root, slug, "publish", { env: {} });
    assert.ok(!noKeyGate.errors.some((e) => /no Coupang Partners/.test(e)));

    // A meta draft that already carries links in both editions is left alone
    // (already_present runs before the meta skip).
    const linkedEn = `${en.replace("## FAQ", "## Where to buy: products in this guide\n\n### 1. Existing card — $1\n\n<p><a href=\"https://s.click.aliexpress.com/e/_existing\" target=\"_blank\" rel=\"sponsored nofollow noopener\"><strong>Check</strong></a></p>\n\n## FAQ")}`;
    const linkedKo = `${ko.replace("## 자주 묻는 질문", "## 추천 제품 구매 정보\n\n### 1. 기존 카드 — 1,000원\n\n<p><a href=\"https://link.coupang.com/re/AFFSDP?lptag=AF0000000&pageKey=9\" target=\"_blank\" rel=\"sponsored nofollow noopener\"><strong>보기</strong></a></p>\n\n## 자주 묻는 질문")}`;
    const linkedRoot = fs.mkdtempSync(path.join(os.tmpdir(), "aipick-meta-linked-"));
    const linkedDir = path.join(linkedRoot, "content", "posts", slug);
    fs.mkdirSync(linkedDir, { recursive: true });
    fs.writeFileSync(path.join(linkedDir, "en.md"), linkedEn, "utf8");
    fs.writeFileSync(path.join(linkedDir, "ko.md"), linkedKo, "utf8");
    const linkedOut = await enrichPostWithAffiliateProducts(slug, {
      rootDir: linkedRoot,
      env: ENV,
      fetchImpl,
      now: new Date("2026-12-25T13:00:00Z"),
    });
    assert.equal(linkedOut.status, "already_present");
    assert.equal(calls.length, 0, "an already-linked meta draft must not reach the partner APIs either");
  }

  // 25e. Normal topic E2E — the universal guard drops the goods listing and
  // the genuine main unit is still injected.
  {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "aipick-fan-guard-"));
    const slug = "2026-electric-fans-buying-guide";
    const dir = path.join(root, "content", "posts", slug);
    fs.mkdirSync(dir, { recursive: true });
    const en = [
      "---",
      "title: 'Tower fan buying guide for a small flat'",
      "description: 'Tower fan airflow and noise for a one-room flat.'",
      "tags:",
      "  - electric fans",
      "contentProfile: buying-guide",
      "topicId: electric-fans",
      "draft: true",
      "automationBuffer: true",
      "---",
      "",
      "> **Affiliate disclosure:** This article includes AliExpress affiliate links. If you buy through them, AI Pick & Report may earn a commission at no extra cost to you.",
      "",
      "## Airflow",
      "",
      "Body text.",
      "",
      "## FAQ",
      "",
      "### Is a tower fan quiet?",
      "",
      "Yes.",
      "",
    ].join("\n");
    const ko = [
      "---",
      "title: '좁은 집 타워 선풍기 구매 가이드'",
      "description: '원룸 선풍기 풍량과 소음 정리.'",
      "tags:",
      "  - 선풍기",
      "contentProfile: buying-guide",
      "topicId: electric-fans",
      "draft: true",
      "automationBuffer: true",
      "---",
      "",
      "> **제휴 고지:** 이 글에는 쿠팡 파트너스 제휴 링크가 포함되어 있으며 수수료를 받을 수 있습니다.",
      "",
      "## 풍량",
      "",
      "본문.",
      "",
      "## 자주 묻는 질문",
      "",
      "### 조용한가요?",
      "",
      "네.",
      "",
    ].join("\n");
    fs.writeFileSync(path.join(dir, "en.md"), en, "utf8");
    fs.writeFileSync(path.join(dir, "ko.md"), ko, "utf8");

    const aliRow = (id, title, price) => ({
      product_id: id,
      product_title: title,
      promotion_link: `https://s.click.aliexpress.com/e/_fan-${id}`,
      product_main_image_url: `https://ae-pic-a1.aliexpress-media.com/kf/fan-${id}.jpg`,
      target_sale_price: price,
      target_sale_price_currency: "USD",
    });
    const fetchImpl = async (url) => {
      const u = String(url);
      if (u.includes("api-gateway.coupang.com")) {
        return jsonResponse({ rCode: "0", data: { productData: [] } });
      }
      if (u.includes("api-sg.aliexpress.com")) {
        return jsonResponse({
          resp_result: {
            resp_code: 200,
            result: {
              products: [
                aliRow("9001", ALIEN_STAGE, "3.68"),
                aliRow("9002", "Vornado 660 Large Air Circulator Fan", "99.99"),
              ],
            },
          },
        });
      }
      return new Response("not found", { status: 404 });
    };

    const out = await enrichPostWithAffiliateProducts(slug, {
      rootDir: root,
      env: ENV,
      fetchImpl,
      now: new Date("2026-12-25T13:00:00Z"),
    });
    assert.equal(out.locales.en.status, "enriched");
    assert.equal(out.locales.en.count, 1);
    assert.equal(out.locales.ko.status, "no_relevant_products");
    const enAfter = fs.readFileSync(path.join(dir, "en.md"), "utf8");
    assert.equal(countAffiliateLinks(enAfter), 1);
    assert.ok(enAfter.includes("Vornado 660 Large Air Circulator Fan"), "genuine fan must still be injected");
    assert.ok(!enAfter.includes("Alien Stage"), "goods listing must be blocked by the universal guard");
  }
}

console.log("affiliate-products.test.mjs: all tests passed");
