/**
 * Publish-time frontmatter checks:
 *  - updatedAt / publishedAt stay real UTC instants (not KST wall-clock + Z)
 *  - frontmatter description {{today}} / {{today_ko}} / {{today_locale}}
 *    resolve to the KST publish date in en / ko format
 *
 * Run: node scripts/test/publish-frontmatter.test.mjs
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  buildPublishedFrontmatter,
  formatPublishDate,
  resolveTodayPlaceholders,
} from "../lib/publish-frontmatter.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..", "..");

// ---------- 1. date formatting (KST calendar date) ----------
assert.equal(formatPublishDate("en", "2026-12-22"), "December 22, 2026");
assert.equal(formatPublishDate("ko", "2026-12-22"), "2026년 12월 22일");
assert.equal(formatPublishDate("en", "2026-01-05"), "January 5, 2026");
assert.equal(formatPublishDate("ko", "2026-01-05"), "2026년 1월 5일");

// ---------- 2. description placeholder substitution ----------
assert.equal(
  resolveTodayPlaceholders("cross-checked on {{today}} — buy or wait", "en", "2026-12-22"),
  "cross-checked on December 22, 2026 — buy or wait",
);
assert.equal(
  resolveTodayPlaceholders("2026년 12월 기준 {{today_ko}} 교차 검증", "ko", "2026-12-22"),
  "2026년 12월 기준 2026년 12월 22일 교차 검증",
);
// {{today}} in a ko file renders in Korean; {{today_ko}} in an en file renders in Korean
assert.equal(
  resolveTodayPlaceholders("{{today}} 기준", "ko", "2026-12-22"),
  "2026년 12월 22일 기준",
);
assert.equal(
  resolveTodayPlaceholders("as of {{today_ko}}", "en", "2026-12-22"),
  "as of 2026년 12월 22일",
);
// {{today_locale}} follows the file locale; spacing / case variants match site-engine
assert.equal(
  resolveTodayPlaceholders("as of {{ today_locale }}", "en", "2026-12-22"),
  "as of December 22, 2026",
);
assert.equal(
  resolveTodayPlaceholders("기준 {{TODAY}}", "ko", "2026-12-22"),
  "기준 2026년 12월 22일",
);
// no placeholder / non-string values pass through untouched
assert.equal(resolveTodayPlaceholders("plain description", "en", "2026-12-22"), "plain description");
assert.equal(resolveTodayPlaceholders(undefined, "en", "2026-12-22"), undefined);
assert.equal(resolveTodayPlaceholders(null, "ko", "2026-12-22"), null);

// ---------- 3. buildPublishedFrontmatter ----------
{
  // Publish at 2026-12-22 00:14:51 UTC = 2026-12-22 09:14:51 KST
  const publishDate = "2026-12-22";
  const updatedAt = "2026-12-22T00:14:51.000Z";
  const original = {
    title: "PlayStation 5 Pro: storage, 4K ray tracing",
    description: "PS5 Pro output cross-checked on {{today}} — buy, wait, or skip.",
    draft: true,
    date: "2026-12-21",
    createdAt: "2026-12-21T10:00:00.000Z",
    tags: ["PlayStation 5 Pro"],
    liveData: true,
  };
  const snapshot = JSON.stringify(original);

  const en = buildPublishedFrontmatter(original, "en", { publishDate, updatedAt });
  assert.equal(en.draft, false);
  assert.equal(en.date, "2026-12-22");
  assert.equal(en.updatedAt, "2026-12-22T00:14:51.000Z");
  assert.equal(en.publishedAt, "2026-12-22T00:14:51.000Z");
  assert.equal("createdAt" in en, false, "createdAt is dropped on publish");
  assert.equal(en.description, "PS5 Pro output cross-checked on December 22, 2026 — buy, wait, or skip.");
  assert.deepEqual(en.tags, ["PlayStation 5 Pro"]);
  assert.equal(en.liveData, true);

  const ko = buildPublishedFrontmatter(
    { ...original, description: "플레이스테이션 5 프로 출력을 {{today_ko}} 기준으로 교차 검증." },
    "ko",
    { publishDate, updatedAt },
  );
  assert.equal(ko.description, "플레이스테이션 5 프로 출력을 2026년 12월 22일 기준으로 교차 검증.");

  // pure: original draft frontmatter is not mutated
  assert.equal(JSON.stringify(original), snapshot);

  // missing / empty description stays absent
  const noDesc = buildPublishedFrontmatter({ title: "x", draft: true }, "en", { publishDate, updatedAt });
  assert.equal("description" in noDesc, false);
}

// ---------- 4. KST day rollover: date vs UTC timestamp ----------
{
  // 2026-12-21 16:30 UTC = 2026-12-22 01:30 KST → date + description use KST Dec 22,
  // while timestamps stay at the real UTC instant (no +9h shift).
  const nowUtc = "2026-12-21T16:30:00.000Z";
  const kstDate = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(nowUtc));
  assert.equal(kstDate, "2026-12-22");

  const next = buildPublishedFrontmatter(
    { description: "as of {{today}}", draft: true },
    "en",
    { publishDate: kstDate, updatedAt: nowUtc },
  );
  assert.equal(next.date, "2026-12-22");
  assert.equal(next.description, "as of December 22, 2026");
  assert.equal(next.publishedAt, "2026-12-21T16:30:00.000Z");
  // not shifted 9 hours into the future (old kstNow bug produced 2026-12-22T01:30:00.000Z)
  assert.notEqual(next.publishedAt, "2026-12-22T01:30:00.000Z");
  assert.equal(new Date(next.publishedAt).getTime() - new Date(nowUtc).getTime(), 0);
}

// ---------- 5. regression guard on publish-draft.mjs source ----------
{
  const src = fs.readFileSync(
    path.join(repoRoot, "scripts/automation/publish-draft.mjs"),
    "utf8",
  );
  assert.equal(
    src.includes("kstNow().toISOString()"),
    false,
    "publish-draft.mjs must not stamp KST wall-clock as a Z UTC timestamp",
  );
  assert.ok(
    src.includes('from "../lib/publish-frontmatter.mjs"'),
    "publish-draft.mjs uses buildPublishedFrontmatter for publish frontmatter",
  );
  assert.ok(
    /const updatedAt = new Date\(\)\.toISOString\(\);/.test(src),
    "publish-draft.mjs computes updatedAt as a real UTC instant",
  );
}

console.log("publish-frontmatter.test.mjs: ok");
