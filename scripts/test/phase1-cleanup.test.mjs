/**
 * Phase 1 cleanup checks (2026-12-24):
 *  - fixed-H2 bonuses removed from adsense-quality-score.mjs
 *  - draft-salvage / related-guides / faq-section-repair no longer auto-insert
 *    fixed H2 sections (Final Verdict / Related guides / FAQ …)
 *  - body-length-repair no longer anchors on fixed H2 labels
 *  - markdown-gfm-safe converts unit-suffixed tilde ranges to en-dash instead of
 *    "약 N" (the "12만약 13만" mistranslation)
 *
 * Run: node scripts/test/phase1-cleanup.test.mjs
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const score = await import("../adsense-quality-score.mjs");
const salvage = await import("../lib/draft-salvage.mjs");
const related = await import("../lib/related-guides.mjs");
const lengthRepair = await import("../lib/body-length-repair.mjs");
const faqRepair = await import("../lib/faq-section-repair.mjs");
const gfmSafe = await import("../lib/guardian/markdown-gfm-safe.mjs");

// ---------- 1. fixed-H2 bonuses removed from the AdSense score ----------
{
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "aipick-score-"));
  const bodyBase = [
    "## Intro",
    "Public spec sheets and listed prices were cross-checked for this report.",
    "| Model | Price |",
    "| --- | --- |",
    "| Galaxy S26 Ultra | 1,700,000원 |",
    "| Galaxy S26 Ultra | 1,700,000원 |",
    "| Galaxy S26 Ultra | 1,700,000원 |",
    "### FAQ question one",
    "### FAQ question two",
    "### FAQ question three",
    "".padEnd(5000, "x"),
  ].join("\n");
  const scoreFor = (slug, extra) => {
    const dir = path.join(root, "content/posts", slug);
    fs.mkdirSync(dir, { recursive: true });
    const md = `---\ntitle: Test ${slug}\ncontentProfile: buying-guide\ndraft: false\ndate: '2026-12-24'\n---\n${bodyBase}\n${extra}\n`;
    fs.writeFileSync(path.join(dir, "ko.md"), md);
    fs.writeFileSync(path.join(dir, "en.md"), md);
    return score.scorePost(path.join(root, "content/posts"), slug);
  };
  const plain = scoreFor("plain", "");
  const stamped = scoreFor(
    "stamped",
    "## 편집부 개요\n\noverview text\n\n## 최종 평가\n\nverdict text",
  );
  assert.equal(
    stamped.judge,
    plain.judge,
    "Editorial Overview / Final Verdict labels must no longer change judge score",
  );
  assert.equal(
    stamped.struct,
    plain.struct,
    "Editorial Overview / Final Verdict labels must no longer change struct score",
  );
  assert.equal(stamped.total, plain.total);

  // Phase 1.5 (2026-12-24): the Related guides / 관련 가이드 label no longer earns
  // the +2 struct bonus either (the heading is optional now).
  const related = scoreFor(
    "related",
    "## 관련 가이드\n\n- [Other guide](/ko/blog/other-a) — summary",
  );
  assert.equal(
    related.struct,
    plain.struct,
    "Related guides label must no longer change struct score",
  );
  assert.equal(related.total, plain.total);

  // Phase 1.5 (2026-12-24): the fixed "Editorial read / 편집부 해석" label no longer earns
  // the +5 judge bonus, nor the +8 WHY bonus through its regex token.
  const editorialRead = scoreFor(
    "editorial-read",
    "## 편집부 해석\n\n**편집부 해석:** 이 제품은 공개 스펙 기준으로 살펴봤습니다.\n\n**Editorial read:** Based on public specs.",
  );
  assert.equal(
    editorialRead.judge,
    plain.judge,
    "Editorial read label must no longer change judge score",
  );
  assert.equal(editorialRead.total, plain.total);
  fs.rmSync(root, { recursive: true, force: true });
}

// ---------- 2. draft-salvage does not insert fixed H2 sections ----------
{
  const en = "## Intro\n\nSome buying advice paragraph.\n\n## Which one fits a studio?\n\nAnswer here.\n";
  const ko = "## 도입\n\n구매 조언 문단입니다.\n\n## 원룸에는 어떤 모델이 맞을까?\n\n답변입니다.\n";
  const outEn = salvage.salvageDraftMarkdown(en, { locale: "en", profile: "buying-guide" });
  const outKo = salvage.salvageDraftMarkdown(ko, { locale: "ko", profile: "buying-guide" });
  for (const [label, out] of [["en", outEn], ["ko", outKo]]) {
    assert.ok(!/^\s*##\s*(Final Verdict|최종 평가)\s*$/m.test(out), `${label}: no Final Verdict auto-insert`);
    assert.ok(!/^\s*##\s*(Who should buy|Who should skip|이런 분께 추천|이런 분은 패스)\s*$/m.test(out), `${label}: no who-should auto-insert`);
    assert.ok(!/^\s*##\s*(Related guides|관련 가이드)\s*$/m.test(out), `${label}: no Related guides auto-insert`);
  }
  const explainerEn = salvage.salvageDraftMarkdown("## What is it\n\nExplainer body.\n", {
    locale: "en",
    profile: "explainer",
  });
  assert.ok(!/^##\s*Key takeaways\s*$/m.test(explainerEn), "explainer: no Key takeaways auto-insert");
  const explainerKo = salvage.salvageDraftMarkdown("## 개념 설명\n\n본문입니다.\n", {
    locale: "ko",
    profile: "explainer",
  });
  assert.ok(!/^##\s*핵심 정리\s*$/m.test(explainerKo), "explainer: no 핵심 정리 auto-insert");
}

// ---------- 3. related-guides never inserts the fixed heading ----------
{
  const index = new Map(
    ["other-a", "other-b", "other-c", "other-d"].map((slug) => [
      slug,
      {
        slug,
        topic: { id: "t1", category: "c", cluster: "cl" },
        tags: ["test"],
        titleEn: `Title ${slug}`,
        titleKo: `제목 ${slug}`,
        descriptionEn: "desc",
        descriptionKo: "설명",
        publishedAt: null,
      },
    ]),
  );
  const source = { slug: "self", topic: { id: "t1" }, tags: ["test"], titleEn: "Self", titleKo: "자신", descriptionEn: "", descriptionKo: "" };
  const body = "## Intro\n\nBody text.\n\n## End\n\nClosing words.\n";
  const res = related.repairRelatedGuidesInBody(body, "en", "self", index, { source });
  assert.equal(res.changed, false, "no Related guides insertion when section missing");
  assert.equal(res.body, body);
  assert.ok(!/Related guides/i.test(res.body));

  const withSection = `${body}\n## Related guides\n\n- [Title other-a](/en/blog/other-a) — desc\n`;
  const res2 = related.repairRelatedGuidesInBody(withSection, "en", "self", index, { source });
  assert.equal(res2.changed, true, "existing Related guides section is still maintained");
  assert.ok(res2.body.includes("## Related guides"));
  assert.ok((res2.body.match(/\/en\/blog\//g) ?? []).length >= 3);
}

// ---------- 4. body-length-repair does not anchor on fixed H2 labels ----------
{
  const data = { contentProfile: "buying-guide", tags: ["test"] };
  const shortBody = "## Opening\n\nShort body about an air purifier.\n\n## Closing thoughts\n\nDone.\n";
  const res = lengthRepair.expandEnglishBodyIfNeeded(shortBody, "2026-test-guide", data, {
    minBytes: 4000,
  });
  assert.equal(res.changed, true, "short English body still expands");
  assert.ok(res.body.includes("## Extended pre-purchase notes"), "supplement added");
  // Inserted before the last H2 section (generic), not tied to a fixed label.
  const insertIdx = res.body.indexOf("## Extended pre-purchase notes");
  const closingIdx = res.body.indexOf("## Closing thoughts");
  assert.ok(insertIdx > 0 && closingIdx > insertIdx, "supplement placed before the final section");
}

// ---------- 5. faq-section-repair no longer inserts a FAQ section ----------
{
  const bodyNoFaq = "## Intro\n\nBody text.\n\n## End\n\nClosing.\n";
  const unchanged = faqRepair.replaceFaqSection(bodyNoFaq, "en", [
    { q: "Q1?", a: "A1." },
    { q: "Q2?", a: "A2." },
  ]);
  assert.equal(unchanged, bodyNoFaq.trim(), "missing FAQ section is not auto-inserted");

  const bodyWithFaq = `${bodyNoFaq}\n## FAQ\n\n### Old question?\n\nOld answer.\n`;
  const replaced = faqRepair.replaceFaqSection(bodyWithFaq, "en", [
    { q: "New question?", a: "New answer." },
  ]);
  assert.ok(replaced.includes("## FAQ"));
  assert.ok(replaced.includes("### New question?"));
  assert.ok(!replaced.includes("Old question?"));
}

// ---------- 6. GFM tilde range repair (no "약" inside ranges) ----------
{
  const cases = [
    ["12만~13만 원대", "ko", "12만–13만 원대"],
    ["94,610원~131,040원", "ko", "94,610원–131,040원"],
    ["45W~100W", "ko", "45W–100W"],
    ["6개월~1년", "ko", "6개월–1년"],
    ["3~5인 가족", "ko", "3–5인 가족"],
    ["2GB~8GB", "ko", "2GB–8GB"],
    ["2K(약 300만~400만 화소)", "ko", "2K(약 300만–400만 화소)"],
    ["~16인치", "ko", "약 16인치"],
    ["약 70–110달러", "ko", "약 70–110달러"],
    ["100갤런/~3개월", "ko", "100갤런/약 3개월"],
    ["~$100", "en", "about $100"],
    ["$90~$120", "en", "$90–$120"],
  ];
  for (const [input, locale, expected] of cases) {
    const out = gfmSafe.repairGfmTildeRanges(input, { locale });
    assert.equal(out.text, expected, `${locale}: ${input}`);
  }
}

console.log("phase1-cleanup.test: OK");
