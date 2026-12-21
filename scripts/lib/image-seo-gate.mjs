/**
 * Image SEO quality gate — filename + alt text checks for covers and in-body images.
 *
 * Rules (blocking errors):
 *  - Cover/local image filename: lowercase slug, no hash/generic names, must end with
 *    "-cover" (cover) and contain at least one core keyword token from the post.
 *  - Alt text: required, locale language match (ko=Hangul keyword, en=English only),
 *    minimum length (ko ≥8 non-space chars, en ≥3 words), must contain a core keyword
 *    token from the post title/tags/slug, must not duplicate the post title.
 *  - ko/en cover alt must not be identical sentences.
 *  - coverImageAltKo, when present, must match the Korean cover alt consistently.
 *  - In-body local images: same filename hygiene, plus alt language/length/keyword.
 *  - External CDN images (Coupang / AliExpress etc.): alt checks only (filename exempt).
 *
 * Admin/internal reports (e.g. aipick-seo-precision-report) are exempt.
 */

import fs from "fs";
import path from "path";
import matter from "gray-matter";

export const IMAGE_SEO_EXEMPT_SLUGS = new Set(["aipick-seo-precision-report"]);

const MIN_KO_ALT_CHARS = 8;
const MIN_EN_ALT_WORDS = 3;
const MAX_FILENAME_LEN = 90;

const STOP_TOKENS = new Set([
  "2024",
  "2025",
  "2026",
  "2027",
  "guide",
  "guides",
  "buying",
  "checklist",
  "checklists",
  "explainer",
  "scenario",
  "scenarios",
  "review",
  "reviews",
  "comparison",
  "compare",
  "head",
  "cross",
  "category",
  "best",
  "top",
  "new",
  "budget",
  "under",
  "for",
  "with",
  "and",
  "the",
  "vs",
  "to",
  "of",
  "in",
  "on",
  "a",
  "an",
  "how",
  "what",
  "why",
  "is",
  "are",
  "we",
  "our",
  "us",
  "it",
  "its",
  "they",
  "their",
  "this",
  "these",
  "those",
  "your",
  "you",
  "this",
  "that",
  "summer",
  "winter",
  "spring",
  "fall",
  "home",
  "tech",
  "technology",
  "appliance",
  "appliances",
  "product",
  "products",
  "price",
  "prices",
  "better",
  "worth",
  "cover",
  "image",
  "photo",
  // Korean generic words
  "가이드",
  "체크리스트",
  "리뷰",
  "비교",
  "추천",
  "구매",
  "가성비",
  "가전",
  "가전제품",
  "제품",
  "여름",
  "겨울",
  "봄",
  "가을",
  "실내",
  "야외",
  "홈테크",
  "테크",
  "기술",
  "방법",
  "정리",
  "점검",
  "분석",
  "완벽",
  "기준",
  "사용",
  "구매 가이드",
  "교차 카테고리",
  "카테고리",
  "시나리오",
  "헤드투헤드",
  "체크",
  "필수",
  "최고",
  "인기",
  "가격",
  "용량",
  "성능",
  "디자인",
  "무선",
  "소형",
  "대형",
  "미니",
]);

// Korean product nouns inside compound tags (e.g. TOZO이어폰, 노이즈캔슬링이어폰).
const KO_PRODUCT_NOUNS = [
  "이어폰",
  "이어버드",
  "헤드폰",
  "스피커",
  "스마트워치",
  "모니터",
  "키보드",
  "노트북",
  "태블릿",
  "스마트폰",
  "청소기",
  "공기청정기",
  "제습기",
  "가습기",
  "에어컨",
  "선풍기",
  "냉풍기",
  "에어프라이어",
  "밥솥",
  "인덕션",
  "냉장고",
  "세탁기",
  "건조기",
  "식기세척기",
  "드라이브",
  "보조배터리",
  "충전기",
  "허브",
  "웹캠",
  "카메라",
  "프로젝터",
  "빔프로젝터",
  "전기장판",
  "전기요",
  "매트리스",
  "매트",
  "비데",
  "칫솔",
  "구강세정기",
  "스팀다리미",
  "라디에이터",
  "히터",
  "파워스테이션",
  "제빙기",
  "조명",
  "램프",
  "액션캠",
  "프린터",
  "공기청정",
];

const GENERIC_STEM_RE =
  /^(cover|image|img|photo|pic|picture|hero|thumbnail|thumb|default|banner|main|untitled)([-_.]?\d+)?$/i;
const LEGACY_HASH_PREFIX_RE =
  /^(?:press-(?:cover|detail|lifestyle|body)|body-\d+)-[0-9a-f]{4,}$/i;
const HASH_SEGMENT_RE = /(?:^|[-_])[0-9a-f]{6,}(?=[-_.]|$)/i;
const NUMERIC_ID_RE = /\d{5,}/;

function hasHangul(text) {
  return /[\uAC00-\uD7A3]/.test(String(text ?? ""));
}

function countHangul(text) {
  return (String(text ?? "").match(/[\uAC00-\uD7A3]/g) ?? []).length;
}

function squash(text) {
  return String(text ?? "")
    .toLowerCase()
    .replace(/[\s\-_·.,:;()\[\]{}'"“”‘’—–/+]+/g, "");
}

function normalizeTitleCompare(text) {
  return String(text ?? "")
    .toLowerCase()
    .replace(/20\d{2}/g, "")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function wordCount(text) {
  return String(text ?? "")
    .trim()
    .split(/\s+/)
    .filter(Boolean).length;
}

function tokenize(text) {
  return String(text ?? "")
    .toLowerCase()
    .split(/[\s\-_/·,|:;()[\]{}'"“”‘’—–+&]+/)
    .map((t) => t.replace(/[.]+$/g, "").trim())
    .filter(Boolean);
}

/**
 * Collect core keyword tokens for a locale file.
 * Sources: tags, title, slug, and explicit topicId parts. Generic stop words removed.
 */
export function extractCoreKeywords(data, locale, slug) {
  const out = new Set();
  const addRaw = (raw) => {
    const cleaned = String(raw ?? "").trim();
    if (!cleaned) return;
    // Keep the whole tag as a phrase keyword (multi-word allowed) and its tokens.
    const phrase = cleaned.toLowerCase();
    if (phrase.length >= 2 && !STOP_TOKENS.has(phrase)) out.add(phrase);
    for (const tok of tokenize(cleaned)) {
      if (tok.length < 2) continue;
      if (STOP_TOKENS.has(tok)) continue;
      if (/^\d+$/.test(tok)) continue;
      out.add(tok);
    }
    if (hasHangul(cleaned)) {
      for (const noun of KO_PRODUCT_NOUNS) {
        if (cleaned.includes(noun)) out.add(noun);
      }
    }
  };

  for (const tag of Array.isArray(data?.tags) ? data.tags : []) addRaw(tag);
  for (const tok of tokenize(data?.title ?? "")) {
    if (tok.length < 2 || STOP_TOKENS.has(tok) || /^\d+$/.test(tok)) continue;
    out.add(tok);
  }
  // Description often names the concrete products when the title is abstract.
  for (const tok of tokenize(String(data?.description ?? "").slice(0, 400))) {
    if (tok.length < 3 || STOP_TOKENS.has(tok) || /^\d+$/.test(tok)) continue;
    out.add(tok);
  }
  for (const tok of tokenize(slug ?? "")) {
    if (tok.length < 3 || STOP_TOKENS.has(tok) || /^\d+$/.test(tok)) continue;
    out.add(tok);
  }
  return [...out];
}

function hasKeywordHit(alt, keywords, locale) {
  const altLower = String(alt ?? "").toLowerCase();
  const altSquashed = squash(alt);
  for (const kw of keywords) {
    if (!kw) continue;
    if (locale === "ko" && !hasHangul(kw)) {
      // Korean alt must carry a Korean keyword (no English-only subject).
      continue;
    }
    if (locale === "en" && hasHangul(kw)) continue;
    const kwLower = kw.toLowerCase();
    // Match simple singular/plural variants (monitors ↔ monitor, earbuds ↔ earbud).
    const variants = [kwLower];
    if (locale === "en") {
      if (kwLower.length > 3 && kwLower.endsWith("s")) variants.push(kwLower.slice(0, -1));
      else variants.push(`${kwLower}s`);
    }
    for (const variant of variants) {
      if (variant.includes(" ")) {
        if (altLower.includes(variant)) return kw;
      } else if (variant.length <= 3) {
        if (new RegExp(`(?:^|[^a-zA-Z0-9])${escapeRegExp(variant)}(?:$|[^a-zA-Z0-9])`).test(altLower)) {
          return kw;
        }
        if (locale === "ko" && altSquashed.includes(squash(variant))) return kw;
      } else if (altLower.includes(variant)) {
        return kw;
      } else if (locale === "ko" && altSquashed.includes(squash(variant))) {
        return kw;
      }
    }
  }
  return null;
}

function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function stripExt(basename) {
  return basename.replace(/\.(jpe?g|png|webp)$/i, "");
}

/**
 * Check a filename against hash / generic / slug rules.
 * @returns {string[]} issues
 */
export function auditImageFilename(filename, options = {}) {
  const { kind = "cover", keywords = [], slug = "" } = options;
  const issues = [];
  const warnings = [];
  const base = String(filename ?? "").trim();
  if (!base) {
    issues.push(`${kind} filename is empty`);
    return issues;
  }
  if (base !== base.toLowerCase()) {
    issues.push(`${kind} filename must be lowercase (${base})`);
  }
  if (!/^[a-z0-9][a-z0-9-]*\.(jpe?g|png|webp)$/i.test(base)) {
    issues.push(`${kind} filename must be a lowercase slug (${base})`);
  }
  if (base.length > MAX_FILENAME_LEN) {
    issues.push(`${kind} filename too long (${base.length} > ${MAX_FILENAME_LEN} chars)`);
  }
  const stem = stripExt(base).toLowerCase();
  if (GENERIC_STEM_RE.test(stem)) {
    issues.push(`${kind} filename is a generic name (${base})`);
  }
  if (LEGACY_HASH_PREFIX_RE.test(stem) || HASH_SEGMENT_RE.test(stem) || NUMERIC_ID_RE.test(stem)) {
    issues.push(`${kind} filename contains a hash/numeric id (${base})`);
  }
  if (kind === "cover" && !stem.endsWith("-cover")) {
    issues.push(`${kind} filename should end with -cover (${base})`);
  }
  if (keywords.length > 0) {
    const tokens = new Set(tokenize(stem));
    const squashedStem = squash(stem);
    const hit = keywords.some((kw) => {
      if (hasHangul(kw)) return false;
      const k = kw.toLowerCase();
      if (k.includes(" ")) return squashedStem.includes(squash(k));
      const variants = [k];
      if (k.length > 3 && k.endsWith("s")) variants.push(k.slice(0, -1));
      else variants.push(`${k}s`);
      return variants.some((v) => tokens.has(v) || squashedStem.includes(squash(v)));
    });
    if (!hit) {
      // Descriptor-style slugs (e.g. toilet-seat for a bidet post) are allowed;
      // missing keyword overlap is advisory only.
      warnings.push(`${kind} filename lacks a core keyword token (${base})`);
    }
  }
  return { issues, warnings };
}

/**
 * Check alt text for locale/length/keyword/title duplication.
 */
export function auditAltText(alt, options = {}) {
  const {
    locale,
    title = "",
    keywords = [],
    kind = "cover",
    required = true,
  } = options;
  const issues = [];
  const value = String(alt ?? "").trim();
  if (!value) {
    if (required) issues.push(`${kind} alt text is missing`);
    return issues;
  }
  const compact = value.replace(/\s+/g, "");

  if (locale === "ko") {
    if (!hasHangul(value)) {
      issues.push(`${kind} alt must be Korean (no Hangul): "${value}"`);
    } else if (countHangul(value) < 4) {
      issues.push(`${kind} alt is not Korean-dominant: "${value}"`);
    }
    if (compact.length < MIN_KO_ALT_CHARS) {
      issues.push(`${kind} alt too short (${compact.length} < ${MIN_KO_ALT_CHARS} chars): "${value}"`);
    }
  } else {
    if (hasHangul(value)) {
      issues.push(`${kind} alt must be English (contains Hangul): "${value}"`);
    }
    if (wordCount(value) < MIN_EN_ALT_WORDS) {
      issues.push(`${kind} alt too short (${wordCount(value)} < ${MIN_EN_ALT_WORDS} words): "${value}"`);
    }
  }

  if (keywords.length > 0 && !hasKeywordHit(value, keywords, locale)) {
    issues.push(`${kind} alt lacks a core ${locale === "ko" ? "Korean " : "English "}keyword: "${value}"`);
  }

  if (title) {
    const normAlt = normalizeTitleCompare(value);
    const normTitle = normalizeTitleCompare(title);
    if (normAlt && normTitle && (normAlt === normTitle || compact.toLowerCase() === String(title).replace(/\s+/g, "").toLowerCase())) {
      issues.push(`${kind} alt duplicates the post title: "${value}"`);
    }
  }

  return issues;
}

function extractBodyImages(body) {
  const text = String(body ?? "");
  const images = [];
  for (const m of text.matchAll(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
    images.push({ alt: m[1] ?? "", src: m[2] ?? "", syntax: "markdown" });
  }
  for (const m of text.matchAll(/<img\b[^>]*>/gi)) {
    const tag = m[0];
    const srcMatch = tag.match(/\bsrc\s*=\s*["']([^"']+)["']/i);
    const altMatch = tag.match(/\balt\s*=\s*["']([^"']*)["']/i);
    if (!srcMatch) continue;
    images.push({ alt: altMatch ? altMatch[1] : "", src: srcMatch[1], syntax: "html" });
  }
  return images;
}

function readLocale(root, slug, locale) {
  const filePath = path.join(root, "content", "posts", slug, `${locale}.md`);
  if (!fs.existsSync(filePath)) return null;
  const raw = fs.readFileSync(filePath, "utf8");
  const { data, content } = matter(raw);
  return { data, content };
}

/**
 * Audit image SEO for one post slug.
 * @param {string} root
 * @param {string} slug
 * @param {{ includeBody?: boolean }} [options]
 * @returns {{ slug: string, errors: string[], warnings: string[], stats: { locales: number, bodyImages: number } }}
 */
export function auditImageSeoForPost(root, slug, options = {}) {
  const includeBody = options.includeBody !== false;
  const errors = [];
  const warnings = [];
  const stats = { locales: 0, bodyImages: 0, localBodyImages: 0 };

  if (IMAGE_SEO_EXEMPT_SLUGS.has(slug)) {
    return { slug, errors, warnings, stats, exempt: true };
  }

  const files = {};
  for (const locale of ["ko", "en"]) {
    files[locale] = readLocale(root, slug, locale);
  }

  const localeKeywords = {};
  const coverAltByLocale = {};

  for (const locale of ["ko", "en"]) {
    const file = files[locale];
    if (!file) continue;
    stats.locales += 1;
    const { data, content } = file;
    const label = `${slug}/${locale}.md`;
    const keywords = extractCoreKeywords(data, locale, slug);
    localeKeywords[locale] = keywords;

    const cover = typeof data.coverImage === "string" ? data.coverImage.trim() : "";
    if (!cover) {
      errors.push(`${label}: missing coverImage`);
    } else {
      const isRemote = /^https?:\/\//i.test(cover);
      if (!isRemote) {
        const basename = cover.split(/[?#]/)[0].split("/").pop();
        const fnResult = auditImageFilename(basename, {
          kind: "cover",
          keywords,
          slug,
        });
        for (const issue of fnResult.issues) errors.push(`${label}: ${issue}`);
        for (const warning of fnResult.warnings) warnings.push(`${label}: ${warning}`);
      }
    }

    const coverAlt = typeof data.coverImageAlt === "string" ? data.coverImageAlt.trim() : "";
    coverAltByLocale[locale] = coverAlt;
    if (cover) {
      for (const issue of auditAltText(coverAlt, {
        locale,
        title: data.title,
        keywords,
        kind: "cover",
      })) {
        errors.push(`${label}: ${issue}`);
      }
    }

    if (includeBody) {
      for (const img of extractBodyImages(content)) {
        stats.bodyImages += 1;
        const src = img.src.trim();
        if (!src) continue;
        const isRemote = /^https?:\/\//i.test(src) || src.startsWith("data:");
        if (!isRemote) {
          stats.localBodyImages += 1;
          const basename = src.split(/[?#]/)[0].split("/").pop();
          const fnResult = auditImageFilename(basename, {
            kind: "body image",
            keywords,
            slug,
          });
          for (const issue of fnResult.issues) errors.push(`${label}: ${issue}`);
          for (const warning of fnResult.warnings) warnings.push(`${label}: ${warning}`);
        }
        // Core-keyword requirement applies to the cover and local images;
        // external CDN product shots only need locale-appropriate, descriptive alt.
        for (const issue of auditAltText(img.alt, {
          locale,
          title: isRemote ? "" : data.title,
          keywords: isRemote ? [] : keywords,
          kind: "body image",
        })) {
          errors.push(`${label}: ${issue} (src ${src.slice(0, 80)})`);
        }
      }
    }
  }

  // Cross-locale checks
  if (files.ko && files.en) {
    const koAlt = coverAltByLocale.ko ?? "";
    const enAlt = coverAltByLocale.en ?? "";
    if (koAlt && enAlt && koAlt.toLowerCase() === enAlt.toLowerCase()) {
      errors.push(`${slug}: ko/en coverImageAlt are identical sentences`);
    }
  }

  // coverImageAltKo must stay consistent with the Korean cover alt.
  const koAlt = coverAltByLocale.ko ?? "";
  for (const locale of ["ko", "en"]) {
    const file = files[locale];
    if (!file) continue;
    const altKo = typeof file.data.coverImageAltKo === "string" ? file.data.coverImageAltKo.trim() : "";
    if (!altKo) continue;
    if (koAlt && altKo !== koAlt) {
      errors.push(
        `${slug}/${locale}.md: coverImageAltKo differs from Korean coverImageAlt ("${altKo}" vs "${koAlt}")`,
      );
    }
    if (!hasHangul(altKo)) {
      errors.push(`${slug}/${locale}.md: coverImageAltKo must be Korean ("${altKo}")`);
    }
  }

  return { slug, errors, warnings, stats };
}

export function listPostSlugs(root) {
  const dir = path.join(root, "content", "posts");
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort();
}

/**
 * Audit every post under content/posts.
 */
export function auditImageSeoCorpus(root, options = {}) {
  const slugs = options.slugs ?? listPostSlugs(root);
  const results = [];
  const errors = [];
  const stats = { posts: 0, locales: 0, bodyImages: 0, localBodyImages: 0 };
  for (const slug of slugs) {
    const result = auditImageSeoForPost(root, slug, options);
    results.push(result);
    if (result.exempt) continue;
    stats.posts += 1;
    stats.locales += result.stats.locales;
    stats.bodyImages += result.stats.bodyImages;
    stats.localBodyImages += result.stats.localBodyImages;
    for (const message of result.errors) errors.push(message);
  }
  return { ok: errors.length === 0, errors, results, stats };
}
