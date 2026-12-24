/**
 * Regression checks for the KO price mangling bug (2026-12-24):
 *  - `FAKE_PRICE_RE` used to match the tail `000원` of valid thousands-grouped
 *    prices (`232,000원`, `1,250,000원`, `10,000원`) and even plain numbers
 *    (`50000원`, `232000원`), rewriting them to the "confirm live prices"
 *    fallback notice.
 *  - The placeholder pattern must still catch standalone fake zero prices
 *    (`000원`, `0000원`, `가격: 000원`).
 *  - Mirrors tests/site-engine-price-fallback.test.mjs for lib/site-engine.ts (PR #9).
 *
 * Run: node scripts/test/site-engine-price-fallback.test.mjs
 */
import assert from "node:assert/strict";
import {
  PRICE_FALLBACK_EN,
  PRICE_FALLBACK_KO,
  applyPriceFallback,
  resolveLivePlaceholders,
} from "../lib/site-engine/index.mjs";

const KO = PRICE_FALLBACK_KO;
const EN = PRICE_FALLBACK_EN;

let checks = 0;
function expectUnchanged(input, locale = "ko") {
  const out = applyPriceFallback(input, locale);
  assert.equal(
    out,
    input,
    `expected unchanged (${locale}): ${JSON.stringify(input)} -> ${JSON.stringify(out)}`,
  );
  checks += 1;
}
function expectReplaced(input, expected) {
  const out = applyPriceFallback(input, "ko");
  assert.equal(
    out,
    expected,
    `expected fallback replacement: ${JSON.stringify(input)} -> ${JSON.stringify(out)}`,
  );
  checks += 1;
}

// 1. Valid KO prices with thousand separators must survive (the reported bug).
expectUnchanged("가격은 232,000원입니다.");
expectUnchanged("번들 구성 1,250,000원");
expectUnchanged("최저가 1,000,000원");
expectUnchanged("정상 10,000원");
expectUnchanged("정상 3,000원");
expectUnchanged("정상 29,900원");
expectUnchanged("한국어 본문 | 스마트 모니터 | 232,000원 | 재고 있음");
expectUnchanged("| Model | Price |\n| --- | --- |\n| LG 32UN650 | 549,000원 |");
// Plain numbers (no comma) are valid amounts, not zero placeholders.
expectUnchanged("오타 아님 50000원");
expectUnchanged("오타 아님 232000원");
// Other normal price notation must not be touched either.
expectUnchanged("미국 가격 $29.99 (세금 별도)", "en");
expectUnchanged("가격 $1,299 — 프로모션가", "ko");
expectUnchanged("₩29,900", "ko");
expectUnchanged("₩232,000원", "ko");

// 2. Standalone zero placeholders must still be replaced.
expectReplaced("단독 000원", `단독 ${KO}`);
expectReplaced("단독 0000원", `단독 ${KO}`);
expectReplaced("단독 00000원", `단독 ${KO}`);
expectReplaced("가격: 000원", `가격: ${KO}`);
expectReplaced("가격은 000원입니다", `가격은 ${KO}입니다`);
expectReplaced("| A | 000원 |", `| A | ${KO} |`);

// 3. The pre-existing fake-price patterns keep working.
expectReplaced("가격: $XX", `가격: ${KO}`);
expectReplaced("$??", KO);
expectReplaced("₩??", KO);
expectReplaced("가격 미정", KO);
expectReplaced("가격 확인중", KO);
expectReplaced("가격 TBD", KO);
expectReplaced("TBD price", KO);
expectReplaced("lorem price", KO);
assert.equal(applyPriceFallback("$XX", "en"), EN, "EN fallback text");
checks += 1;

// 4. Render path: `{{krw:...}}` resolves to a normal KO price and must survive
//    the trailing applyPriceFallback() call inside resolveLivePlaceholders().
{
  const now = new Date("2026-12-24T00:00:00Z");
  const out = resolveLivePlaceholders("정가 {{krw:200}} (원화 환산)", "ko", {
    now,
    usdKrwRate: 1160,
  });
  assert.equal(out, "정가 232,000원 (원화 환산)");
  checks += 1;

  const out2 = resolveLivePlaceholders("번들 {{krw:1077.5862}}", "ko", {
    now,
    usdKrwRate: 1160,
  });
  assert.ok(out2.startsWith("번들 1,250,"), `resolveLivePlaceholders -> ${out2}`);
  assert.ok(out2.endsWith("원"), `resolveLivePlaceholders -> ${out2}`);
  assert.ok(!out2.includes(KO), "resolved KO price must not be replaced by fallback");
  checks += 1;

  // Unresolved placeholder without a USD/KRW rate still falls back.
  const out3 = resolveLivePlaceholders("가격 {{krw:200}}", "ko", { now });
  assert.equal(out3, `가격 ${KO}`);
  checks += 1;
}

console.log(`scripts site-engine price fallback: ${checks} checks passed`);
