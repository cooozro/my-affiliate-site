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

// ── 13b. dishwashers EN listings kept (main units, reviewed 2026-12-25) ────
{
  // 2026-dishwashers-model-deep-dive/en.md keeps its two AliExpress listings:
  // both are 24-inch built-in dishwasher MAIN UNITS (16 place settings, 42dB),
  // not accessories/parts. Brand is not Bosch, but the model-mode query finds
  // no Bosch main unit on AliExpress, and the category fallback ("built-in
  // dishwasher") is the same main-unit standard PR #19 / PR #29 apply.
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

console.log("affiliate-products.test.mjs: all tests passed");
