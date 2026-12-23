/**
 * Regression tests: 3-provider cover fallback + topic-match gate + affiliate body fallback.
 * Run: node scripts/test/image-cover-fallback.mjs
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { evaluateTopicMatch, passesTopicMatch } from "../lib/image-vision.mjs";
import { resolveImageContext } from "../lib/image-query.mjs";

const JPEG_A = Buffer.from("/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAoHBwgHBgoICAgLCgoLDhgQDg0NDh0VFhEYIx8lJCIfIiEmKzcvJik0KSEiMEExNDk7Pj4+JS5ESUM8SDc9Pjv/2wBDAQoLCw4NDhwQEBw7KCIoOzs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozv/wAARCAAYABgDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD1qiiigAooooAKKKKACiiigD//2Q==", "base64");
const JPEG_B = Buffer.from("/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAoHBwgHBgoICAgLCgoLDhgQDg0NDh0VFhEYIx8lJCIfIiEmKzcvJik0KSEiMEExNDk7Pj4+JS5ESUM8SDc9Pjv/2wBDAQoLCw4NDhwQEBw7KCIoOzs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozv/wAARCAAYABgDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDnaKKK+0PACiiigAooooAKKKKAP//Z", "base64");

const origCwd = process.cwd();
const origFetch = globalThis.fetch;
const origEnv = {
  UNSPLASH_ACCESS_KEY: process.env.UNSPLASH_ACCESS_KEY,
  PEXELS_API_KEY: process.env.PEXELS_API_KEY,
  PIXABAY_API_KEY: process.env.PIXABAY_API_KEY,
};

// Registry path is resolved from cwd at module import — import cover-image from
// an isolated temp cwd so this test never touches the repo's image registry.
const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), "cover-fallback-reg-"));
process.chdir(tmpBase);
const {
  availableImageProviders,
  extractAffiliateProductImages,
  fetchCoverImage,
  fetchAffiliateBodyCover,
} = await import("../lib/cover-image.mjs");

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function searchResponse(url) {
  const pathname = new URL(url).pathname;
  if (pathname.startsWith("/search/photos")) {
    // Unsplash returns nothing → next provider
    return jsonResponse({ results: [] });
  }
  if (pathname.startsWith("/v1/search")) {
    // Pexels returns only an off-topic camera shot → topic gate must reject it
    return jsonResponse({
      photos: [
        {
          id: 900001,
          alt: "Leica camera on pink background studio shot",
          src: {
            large2x: "https://images.pexels.com/photos/900001/off-topic.jpg",
            medium: "https://images.pexels.com/photos/900001/off-topic-thumb.jpg",
          },
        },
      ],
    });
  }
  if (pathname === "/api/" || pathname === "/api") {
    // Pixabay returns an on-topic air fryer shot → wins after fallback
    return jsonResponse({
      hits: [
        {
          id: 900002,
          tags: "air fryer, kitchen, appliance",
          largeImageURL: "https://cdn.pixabay.com/photo/air-fryer-test.jpg",
          previewURL: "https://cdn.pixabay.com/photo/air-fryer-thumb.jpg",
        },
      ],
    });
  }
  if (url.startsWith("https://cdn.pixabay.com/photo/air-fryer-test.jpg")) {
    return new Response(JPEG_A, { status: 200 });
  }
  if (url.startsWith("https://ads-partners.coupang.com/image1/test-dehumidifier.jpg")) {
    return new Response(JPEG_B, { status: 200 });
  }
  return new Response("not found", { status: 404 });
}

function makeTempRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "cover-fallback-"));
}

try {
  // --- 1. Provider fallback order is Unsplash → Pexels → Pixabay ---
  process.env.UNSPLASH_ACCESS_KEY = "test-unsplash";
  process.env.PEXELS_API_KEY = "test-pexels";
  process.env.PIXABAY_API_KEY = "test-pixabay";
  assert.deepEqual(availableImageProviders(), ["unsplash", "pexels", "pixabay"]);
  delete process.env.PEXELS_API_KEY;
  assert.deepEqual(availableImageProviders(), ["unsplash", "pixabay"]);
  delete process.env.PIXABAY_API_KEY;
  assert.deepEqual(availableImageProviders(), ["unsplash"]);
  process.env.PEXELS_API_KEY = "test-pexels";
  process.env.PIXABAY_API_KEY = "test-pixabay";

  // --- 2. Deterministic topic-match gate rejects off-topic stock metadata ---
  const airFryerCtx = resolveImageContext("2026-air-fryers-checklist", {
    title: "Air Fryer Checklist: Basket Size, Wattage, Coating and Cleanup",
    tags: ["air fryer", "checklist", "kitchen"],
  });
  assert.equal(passesTopicMatch("black air fryer basket on a kitchen counter", airFryerCtx), true);
  assert.equal(passesTopicMatch("steel electric kettle and chopped vegetables", airFryerCtx), false);
  assert.equal(passesTopicMatch("Leica camera on pink background", airFryerCtx), false);
  assert.equal(passesTopicMatch("", airFryerCtx), false);
  const rejected = evaluateTopicMatch("Leica camera on pink background", airFryerCtx);
  assert.equal(rejected.ok, false);
  assert.match(rejected.reason, /anchor|keyword/);

  // --- 3. End-to-end: unsplash empty → pexels off-topic rejected → pixabay wins ---
  const tmpA = makeTempRoot();
  process.chdir(tmpA);
  fs.mkdirSync(path.join(tmpA, "content/posts/2026-air-fryers-checklist"), { recursive: true });
  fs.writeFileSync(
    path.join(tmpA, "content/posts/2026-air-fryers-checklist/ko.md"),
    "---\ntitle: test\n---\n\n## test\n",
    "utf8",
  );
  globalThis.fetch = async (input) => searchResponse(String(input));

  const picked = await fetchCoverImage(
    "2026-air-fryers-checklist",
    {
      title: "Air Fryer Checklist: Basket Size, Wattage, Coating and Cleanup",
      tags: ["air fryer", "checklist", "kitchen"],
    },
    { rootDir: tmpA, skipOfficial: true },
  );
  assert.ok(picked, "pixabay candidate should be picked after earlier providers fail/reject");
  assert.equal(picked.coverImageProvider, "pixabay");
  assert.match(picked.coverImage, /\/images\/posts\/2026-air-fryers-checklist\/[a-z0-9-]+-cover\.jpg$/);
  assert.ok(fs.existsSync(path.join(tmpA, "public", picked.coverImage.replace(/^\//, ""))));

  // --- 3b. Official partner body image wins over stock (2026-12-21 owner rule) ---
  const tmpA2 = makeTempRoot();
  process.chdir(tmpA2);
  fs.mkdirSync(path.join(tmpA2, "content/posts/2026-air-fryers-checklist"), { recursive: true });
  fs.writeFileSync(
    path.join(tmpA2, "content/posts/2026-air-fryers-checklist/ko.md"),
    [
      "---",
      "title: test",
      "---",
      "",
      "![홈플래닛 에어프라이어 5L (쿠팡 파트너스 API 공식 이미지)](https://ads-partners.coupang.com/image1/test-air-fryer.jpg)",
      "",
    ].join("\n"),
    "utf8",
  );
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.startsWith("https://ads-partners.coupang.com/image1/test-air-fryer.jpg")) {
      // Flip one content byte so the shared used-image registry treats it as a new asset.
      const distinct = Buffer.from(JPEG_B);
      distinct[100] ^= 0xff;
      return new Response(distinct, { status: 200 });
    }
    return searchResponse(url);
  };
  const officialFirst = await fetchCoverImage(
    "2026-air-fryers-checklist",
    {
      title: "Air Fryer Checklist: Basket Size, Wattage, Coating and Cleanup",
      tags: ["air fryer", "checklist", "kitchen"],
    },
    { rootDir: tmpA2, skipOfficial: true },
  );
  assert.ok(officialFirst, "official partner image should be chosen before stock");
  assert.equal(officialFirst.coverImageProvider, "coupang-partners");
  globalThis.fetch = async (input) => searchResponse(String(input));

  // --- 4. End-to-end: all providers fail → official Coupang product image from body ---
  const tmpB = makeTempRoot();
  process.chdir(tmpB);
  fs.mkdirSync(path.join(tmpB, "content/posts/2026-dehumidifiers-guide"), { recursive: true });
  fs.writeFileSync(
    path.join(tmpB, "content/posts/2026-dehumidifiers-guide/ko.md"),
    [
      "---",
      "title: test dehumidifier",
      "---",
      "",
      "![위닉스 뽀송 인버터 제습기 20L (쿠팡 파트너스 API 공식 이미지)](https://ads-partners.coupang.com/image1/test-dehumidifier.jpg)",
      "![알리 제습기 (알리익스프레스 공식 이미지)](https://ae-pic-a1.aliexpress-media.com/kf/test-dehumidifier.jpg)",
      "",
    ].join("\n"),
    "utf8",
  );

  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.startsWith("https://ads-partners.coupang.com/image1/test-dehumidifier.jpg")) {
      return new Response(JPEG_B, { status: 200 });
    }
    if (url.includes("/api/") || url.includes("/v1/search") || url.includes("/search/photos")) {
      return new Response("upstream down", { status: 503 });
    }
    return new Response("not found", { status: 404 });
  };

  const affiliate = await fetchCoverImage(
    "2026-dehumidifiers-guide",
    { title: "Dehumidifier Guide for Winter Condensation", tags: ["dehumidifier", "home appliance"] },
    { rootDir: tmpB, skipOfficial: true },
  );
  assert.ok(affiliate, "affiliate body fallback should return a cover");
  assert.equal(affiliate.coverImageProvider, "coupang-partners");
  assert.equal(affiliate.coverImageSourceUrl, "https://ads-partners.coupang.com/image1/test-dehumidifier.jpg");
  assert.match(affiliate.coverImage, /-cover\.jpg$/);
  assert.ok(fs.existsSync(path.join(tmpB, "public", affiliate.coverImage.replace(/^\//, ""))));
  assert.match(affiliate.coverImageAltKo, /제습기/);

  // --- 5. Extract only official affiliate CDN images from markdown/html ---
  const extracted = extractAffiliateProductImages(
    '![a](https://ads-partners.coupang.com/image1/a.jpg) <img alt="b" src="https://ae-pic-a1.aliexpress-media.com/kf/b.jpg" /> ![c](https://example.com/c.jpg)',
  );
  assert.equal(extracted.length, 2);
  assert.equal(extracted[0].provider, "coupang-partners");
  assert.equal(extracted[1].provider, "aliexpress-affiliate");

  // --- 6. No providers and no affiliate images → null ---
  const tmpC = makeTempRoot();
  process.chdir(tmpC);
  fs.mkdirSync(path.join(tmpC, "content/posts/2026-dehumidifiers-guide"), { recursive: true });
  fs.writeFileSync(
    path.join(tmpC, "content/posts/2026-dehumidifiers-guide/ko.md"),
    "---\ntitle: x\n---\nno images\n",
    "utf8",
  );
  delete process.env.UNSPLASH_ACCESS_KEY;
  delete process.env.PEXELS_API_KEY;
  delete process.env.PIXABAY_API_KEY;
  assert.deepEqual(availableImageProviders(), []);
  const none = await fetchAffiliateBodyCover("2026-dehumidifiers-guide", {}, { rootDir: tmpC });
  assert.equal(none, null);

  console.log("image-cover-fallback: all tests passed");
} finally {
  globalThis.fetch = origFetch;
  process.chdir(origCwd);
  for (const [k, v] of Object.entries(origEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
}
