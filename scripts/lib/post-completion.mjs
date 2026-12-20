/**
 * Both-locale completion gate for publish candidates.
 *
 * A publish candidate must have finished, non-stub editions for BOTH `en.md`
 * and `ko.md` (a translated edition still "in preparation" blocks publishing).
 */

import fs from "fs";
import path from "path";
import matter from "gray-matter";
import {
  MIN_EN_BODY_BYTES,
  MIN_KO_BODY_CHARS,
} from "./content-profiles.mjs";

/** Leftover placeholder / editor-note wording from unfinished translations. */
const STUB_TEXT_PATTERNS = [
  /edition in preparation/i,
  /edition is still in draft/i,
  /still in draft\b/i,
  /번역\s*준비\s*중/,
  /(한국어판|영어판|영문판|국문판)[^\n]{0,24}준비\s*중/,
  /(한국어판|영어판|영문판|국문판)[^\n]{0,24}아직\s*초안/,
  /`?draft:\s*true`?인?\s*동안\s*공개되지\s*않습니다/,
  /not served publicly while/i,
];

/** Minimum `## ` section headings for a finished edition. */
const MIN_H2_SECTIONS = 2;

export function readLocalePostFile(root, slug, locale) {
  const filePath = path.join(root, "content", "posts", slug, `${locale}.md`);
  if (!fs.existsSync(filePath)) return null;
  const raw = fs.readFileSync(filePath, "utf8");
  const { data, content } = matter(raw);
  return { data, body: content.trim(), raw, filePath };
}

/**
 * Returns a short reason when the edition looks like a stub/placeholder, else null.
 */
export function detectStubReason(data, body) {
  const text = `${String(data?.title ?? "")}\n${String(data?.description ?? "")}\n${String(body ?? "")}`;
  for (const pattern of STUB_TEXT_PATTERNS) {
    if (pattern.test(text)) {
      return "placeholder text (edition in preparation / draft note)";
    }
  }
  const h2Count = (String(body ?? "").match(/^##\s+\S+/gm) ?? []).length;
  if (h2Count < MIN_H2_SECTIONS) {
    return `too few sections (## headings: ${h2Count}, need ≥${MIN_H2_SECTIONS})`;
  }
  return null;
}

/**
 * One locale's completion report.
 * @returns {{ locale: string, exists: boolean, complete: boolean, issues: string[] }}
 */
export function evaluateLocaleCompletion(root, slug, locale) {
  const issues = [];
  const file = readLocalePostFile(root, slug, locale);
  if (!file) {
    return {
      locale,
      exists: false,
      complete: false,
      issues: [`${slug}/${locale}.md: missing file`],
    };
  }

  const { data, body } = file;
  if (locale === "ko") {
    if (body.length < MIN_KO_BODY_CHARS) {
      issues.push(
        `${slug}/ko.md: Korean edition incomplete/stub (${body.length} chars, need ≥${MIN_KO_BODY_CHARS})`,
      );
    }
  } else {
    const bytes = Buffer.byteLength(body, "utf8");
    if (bytes < MIN_EN_BODY_BYTES) {
      issues.push(
        `${slug}/en.md: English edition incomplete/stub (${bytes} bytes, need ≥${MIN_EN_BODY_BYTES})`,
      );
    }
  }

  const stubReason = detectStubReason(data, body);
  if (stubReason) {
    issues.push(`${slug}/${locale}.md: ${stubReason}`);
  }

  return { locale, exists: true, complete: issues.length === 0, issues };
}

/**
 * Both-locale completion issues (empty array = both editions finished).
 */
export function auditPostLocaleCompletion(root, slug) {
  const issues = [];
  for (const locale of ["en", "ko"]) {
    issues.push(...evaluateLocaleCompletion(root, slug, locale).issues);
  }
  return issues;
}

export function isPostLocalesComplete(root, slug) {
  return auditPostLocaleCompletion(root, slug).length === 0;
}
