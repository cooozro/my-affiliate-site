/**
 * #780 P0-1c — aipick approval contract gate (D1 B' + D2).
 *
 * D1 B' (affiliate policy, mirrors selahim v2/affiliate_links.py):
 *   - at most 2 affiliate links per article
 *   - promo wording blocked (지금 구매·구매 링크·최저가·쿠폰·무료 배송·할인 코드·buy now·shop now·discount code·coupon)
 *   - top affiliate disclosure must sit above the first affiliate link
 * D2 (structure band): H2 count 5–9
 *
 * Boundary: new/publish-target drafts are blocked fail-closed; already-published
 * legacy posts only produce non-blocking advisories (--strict-v2 forces blocking).
 *
 * Run: node scripts/test/approval-contract-gate.test.mjs
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  AIPICK_D1_BPRIME_MAX_AFFILIATE_LINKS,
  AIPICK_D1_BPRIME_POLICY_ID,
  AIPICK_D1_BPRIME_PROMO_RE,
  auditAffiliateMonetization,
  findAipickPromoWordHits,
  isAipickApprovalContractTarget,
} from "../lib/affiliate-products.mjs";
import {
  AIPICK_D2_H2_MAX,
  AIPICK_D2_H2_MIN,
  evaluateAipickH2Band,
  verifyPostIntegrity,
} from "../lib/publish-integrity.mjs";

const COUPANG = (n) =>
  `https://link.coupang.com/re/AFFSDP?lptag=AF0000000&pageKey=${n}`;
const ALIEXPRESS = (n) => `https://s.click.aliexpress.com/e/_item${n}`;
const affiliateAnchor = (url, label = "Check the current price") =>
  `<p><a href="${url}" target="_blank" rel="sponsored nofollow noopener"><strong>${label}</strong></a></p>`;

const DISCLOSURE = {
  ko: "> **제휴 고지:** 이 글에는 쿠팡 파트너스 제휴 링크가 포함되어 있으며, 구매 시 수수료를 받을 수 있습니다.",
  en: "> **Affiliate disclosure:** This article includes Coupang Partners affiliate links. We may earn a commission.",
};

function bodyFor(locale, { h2Count = 7, linkUrls = [], disclosure = "top", promoLine = "", heading = null } = {}) {
  const mixed = locale === "ko" ? "구매 전 확인할 사항" : "What to check before buying";
  const lines = [];
  if (disclosure === "top") lines.push(DISCLOSURE[locale], "");
  for (let i = 1; i <= h2Count; i += 1) {
    const title = i === 1 && heading ? heading : `${mixed} ${i}`;
    lines.push(`## ${title}`, "", `Paragraph ${i}: listed prices and public specs are compared.`, "");
    if (i === 1) {
      for (const url of linkUrls) lines.push(affiliateAnchor(url), "");
      if (promoLine) lines.push(promoLine, "");
    }
  }
  if (disclosure === "below-links") lines.push("", DISCLOSURE[locale]);
  return `${lines.join("\n")}\n`;
}

function makeRoot({ slug = "2026-test-approval-contract", en, ko, meta = {} } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "aipick-contract-"));
  const dir = path.join(root, "content", "posts", slug);
  fs.mkdirSync(dir, { recursive: true });
  const fmLines = [
    "---",
    "title: Contract gate fixture",
    "description: Contract gate fixture description long enough for meta limits.",
    "contentProfile: buying-guide",
    "topicId: test-topic",
    `draft: ${meta.draft !== undefined ? meta.draft : true}`,
  ];
  if (meta.noindex !== undefined) fmLines.push(`noindex: ${meta.noindex}`);
  if (meta.automationBuffer !== undefined) fmLines.push(`automationBuffer: ${meta.automationBuffer}`);
  if (meta.legacyDraft !== undefined) fmLines.push(`legacyDraft: ${meta.legacyDraft}`);
  fmLines.push("---", "");
  const fm = fmLines.join("\n");
  fs.writeFileSync(path.join(dir, "en.md"), fm + en, "utf8");
  fs.writeFileSync(path.join(dir, "ko.md"), fm + ko, "utf8");
  return { root, slug };
}

const contractMessages = (result) => [
  ...(result.errors ?? []).map((e) => e.message),
  ...(result.warnings ?? []).map((w) => w.message),
];
const advisoryMessages = (result) => (result.advisories ?? []).map((a) => a.message);

// ── 1. Contract constants (parity with selahim D1 B' / D2) ─────────────────
{
  assert.equal(AIPICK_D1_BPRIME_POLICY_ID, "D1_B_PRIME");
  assert.equal(AIPICK_D1_BPRIME_MAX_AFFILIATE_LINKS, 2);
  assert.equal(AIPICK_D2_H2_MIN, 5);
  assert.equal(AIPICK_D2_H2_MAX, 9);

  for (const token of [
    "지금 구매",
    "구매 링크",
    "최저가",
    "쿠폰",
    "무료 배송",
    "할인 코드",
    "buy now",
    "shop now",
    "discount code",
    "coupon",
  ]) {
    assert.ok(
      AIPICK_D1_BPRIME_PROMO_RE.test(token),
      `promo contract must block '${token}'`,
    );
  }
}

// ── 2. Promo wording scan (visible text only) ───────────────────────────────
{
  assert.deepEqual(findAipickPromoWordHits("지연 비용이 쿠폰보다 큽니다"), ["쿠폰"]);
  assert.deepEqual(findAipickPromoWordHits("## Buy now, wait for a sale"), ["Buy now"]);
  assert.deepEqual(findAipickPromoWordHits("지금 구매하세요"), ["지금 구매"]);
  assert.deepEqual(findAipickPromoWordHits("무료 배송 혜택과 할인 코드"), ["무료 배송", "할인 코드"]);

  // Neutral words inside headings / sentences must pass (no contract relaxation).
  assert.deepEqual(findAipickPromoWordHits("## 구매 전 확인할 사항과 할인율 비교"), []);
  assert.deepEqual(findAipickPromoWordHits("## What to check before buying\n\nA discount-free comparison."), []);
  // Link targets (URLs) and HTML attributes are not visible text.
  assert.deepEqual(
    findAipickPromoWordHits('[listing](https://example.com/item?coupon=1) <a href="https://example.com/?coupon=2">공식 안내</a>'),
    [],
  );
}

// ── 3. D1 B' — affiliate link cap (3 blocked, 2 pass) ───────────────────────
{
  const three = [COUPANG(1), COUPANG(2), ALIEXPRESS(3)];
  const { root, slug } = makeRoot({
    en: bodyFor("en", { linkUrls: three }),
    ko: bodyFor("ko", { linkUrls: three }),
  });
  const gate = auditAffiliateMonetization(root, slug, "publish", { env: {} });
  assert.ok(
    gate.errors.some((e) => /en\.md: 3 affiliate links exceed the D1 B' cap of 2 per article/.test(e)),
    "3 links must be blocked (EN)",
  );
  assert.ok(
    gate.errors.some((e) => /ko\.md: 3 affiliate links exceed the D1 B' cap of 2 per article/.test(e)),
    "3 links must be blocked (KO)",
  );
  assert.equal(gate.advisories.length, 0, "contract target must not downgrade to advisory");
}
{
  const two = [COUPANG(1), ALIEXPRESS(2)];
  const { root, slug } = makeRoot({
    en: bodyFor("en", { linkUrls: two, heading: "What to check before buying" }),
    ko: bodyFor("ko", { linkUrls: two, heading: "구매 전 확인할 사항" }),
  });
  const gate = auditAffiliateMonetization(root, slug, "publish", { env: {} });
  assert.deepEqual(gate.errors, [], "2 links + top disclosure + neutral heading must pass");
  assert.deepEqual(gate.advisories, []);
}

// ── 4. D1 B' — promo wording blocked on contract target ────────────────────
{
  const two = [COUPANG(1), COUPANG(2)];
  const { root, slug } = makeRoot({
    en: bodyFor("en", { linkUrls: two, promoLine: "**Buy now** before the sale ends." }),
    ko: bodyFor("ko", { linkUrls: two, promoLine: "**지금 구매**—연말 준비가 필요할 때." }),
  });
  const gate = auditAffiliateMonetization(root, slug, "publish", { env: {} });
  assert.ok(gate.errors.some((e) => /en\.md: D1 B' promotional wording blocked — 'Buy now'/.test(e)));
  assert.ok(gate.errors.some((e) => /ko\.md: D1 B' promotional wording blocked — '지금 구매'/.test(e)));
}

// ── 5. D1 B' — disclosure missing / below the first affiliate link ─────────
{
  const two = [COUPANG(1), COUPANG(2)];
  const { root, slug } = makeRoot({
    en: bodyFor("en", { linkUrls: two, disclosure: "none" }),
    ko: bodyFor("ko", { linkUrls: two, disclosure: "none" }),
  });
  const gate = auditAffiliateMonetization(root, slug, "publish", { env: {} });
  assert.ok(gate.errors.some((e) => /en\.md: affiliate links present but a top affiliate disclosure is missing/.test(e)));
  assert.ok(gate.errors.some((e) => /ko\.md: affiliate links present but a top affiliate disclosure is missing/.test(e)));
}
{
  const two = [COUPANG(1), COUPANG(2)];
  const { root, slug } = makeRoot({
    en: bodyFor("en", { linkUrls: two, disclosure: "below-links" }),
    ko: bodyFor("ko", { linkUrls: two, disclosure: "below-links" }),
  });
  const gate = auditAffiliateMonetization(root, slug, "publish", { env: {} });
  assert.ok(
    gate.errors.some((e) => /en\.md: affiliate disclosure must appear above the first affiliate link \(D1 B'\)/.test(e)),
  );
  assert.ok(
    gate.errors.some((e) => /ko\.md: affiliate disclosure must appear above the first affiliate link \(D1 B'\)/.test(e)),
  );
}

// ── 6. Boundary — legacy published post: advisories only, never blocking ───
{
  const three = [COUPANG(1), COUPANG(2), ALIEXPRESS(3)];
  const { root, slug } = makeRoot({
    meta: { draft: false },
    en: bodyFor("en", { h2Count: 15, linkUrls: three, promoLine: "Grab this coupon today." }),
    ko: bodyFor("ko", { h2Count: 15, linkUrls: three, promoLine: "쿠폰 혜택을 확인하세요." }),
  });
  const legacy = auditAffiliateMonetization(root, slug, "publish", { env: {} });
  assert.deepEqual(legacy.errors, [], "legacy published post must not be blocked by D1 B'");
  assert.equal(legacy.advisories.length, 4, "en+ko link cap + en+ko promo → 4 advisories");
  assert.ok(legacy.advisories.every((a) => /legacy advisory — D1 B'/.test(a)));
  assert.ok(legacy.advisories.some((a) => /3 affiliate links exceed the D1 B' cap of 2/.test(a)));
  assert.ok(legacy.advisories.some((a) => /promotional wording blocked — 'coupon'/.test(a)));
  assert.ok(legacy.advisories.some((a) => /promotional wording blocked — '쿠폰'/.test(a)));

  const strict = auditAffiliateMonetization(root, slug, "publish", { env: {}, strictV2: true });
  assert.equal(strict.errors.length, 4, "strictV2 must promote legacy findings to errors");
  assert.equal(strict.advisories.length, 0);
}

// ── 7. D2 band (5–9 H2) ─────────────────────────────────────────────────────
{
  for (const count of [0, 4]) {
    const band = evaluateAipickH2Band(count);
    assert.equal(band.ok, false, `H2 ${count} must be below band`);
    assert.match(band.message, /below the D2 band \(5–9\)/);
  }
  for (const count of [5, 7, 9]) {
    assert.equal(evaluateAipickH2Band(count).ok, true, `H2 ${count} must be inside band`);
  }
  for (const count of [10, 15]) {
    const band = evaluateAipickH2Band(count);
    assert.equal(band.ok, false, `H2 ${count} must be above band`);
    assert.match(band.message, /above the D2 band \(5–9\)/);
  }
}

// ── 8. Contract target boundary (new drafts enforced, legacy advisory) ──────
{
  assert.equal(isAipickApprovalContractTarget({ draft: true }), true);
  assert.equal(isAipickApprovalContractTarget({ draft: false }), false);
  assert.equal(isAipickApprovalContractTarget({ draft: true, noindex: true }), false);
  assert.equal(isAipickApprovalContractTarget({ draft: true, automationBuffer: false }), false);
  assert.equal(isAipickApprovalContractTarget({ draft: true, legacyDraft: true }), false);
  assert.equal(isAipickApprovalContractTarget({ draft: false }, true), true);
}

// ── 9. Integration — verifyPostIntegrity wires both gates ───────────────────
{
  const three = [COUPANG(1), COUPANG(2), ALIEXPRESS(3)];
  const en = bodyFor("en", { h2Count: 15, linkUrls: three, promoLine: "**Buy now** — limited stock." });
  const ko = bodyFor("ko", { h2Count: 15, linkUrls: three, promoLine: "**최저가** 보장." });

  const draftPost = makeRoot({ en, ko, meta: { draft: true } });
  const draftResult = verifyPostIntegrity(draftPost.root, draftPost.slug, {
    phase: "draft",
    repairs: [],
    skipGeminiReview: true,
  });
  const draftMsgs = contractMessages(draftResult);
  assert.equal(draftResult.ok, false);
  assert.ok(draftMsgs.some((m) => /en\.md: H2 count 15 above the D2 band \(5–9\)/.test(m)));
  assert.ok(draftMsgs.some((m) => /ko\.md: H2 count 15 above the D2 band \(5–9\)/.test(m)));
  assert.ok(draftMsgs.some((m) => /3 affiliate links exceed the D1 B' cap of 2/.test(m)));
  assert.ok(draftMsgs.some((m) => /promotional wording blocked — 'Buy now'/.test(m)));
  assert.ok(draftMsgs.some((m) => /promotional wording blocked — '최저가'/.test(m)));
  assert.equal(advisoryMessages(draftResult).length, 0);

  // Same body already published (legacy): the D1 B'/D2 findings become advisories.
  const legacyPost = makeRoot({ en, ko, meta: { draft: false } });
  const legacyResult = verifyPostIntegrity(legacyPost.root, legacyPost.slug, {
    phase: "publish",
    repairs: [],
    skipGeminiReview: true,
  });
  const legacyMsgs = contractMessages(legacyResult);
  assert.ok(!legacyMsgs.some((m) => /D2 band \(5–9\)/.test(m)), "legacy H2 finding must not block");
  assert.ok(!legacyMsgs.some((m) => /D1 B'/.test(m)), "legacy D1 B' finding must not block");
  assert.ok(advisoryMessages(legacyResult).some((m) => /H2 count 15 above the D2 band/.test(m)));
  assert.ok(advisoryMessages(legacyResult).some((m) => /3 affiliate links exceed the D1 B' cap of 2/.test(m)));

  // --strict-v2 (strictV2 option) forces the same findings to block.
  const strictResult = verifyPostIntegrity(legacyPost.root, legacyPost.slug, {
    phase: "publish",
    repairs: [],
    skipGeminiReview: true,
    strictV2: true,
  });
  const strictMsgs = contractMessages(strictResult);
  assert.ok(strictMsgs.some((m) => /en\.md: H2 count 15 above the D2 band \(5–9\)/.test(m)));
  assert.ok(strictMsgs.some((m) => /3 affiliate links exceed the D1 B' cap of 2/.test(m)));
}

console.log("approval-contract-gate.test.mjs: all tests passed");
