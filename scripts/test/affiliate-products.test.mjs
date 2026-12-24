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

console.log("affiliate-products.test.mjs: all tests passed");
