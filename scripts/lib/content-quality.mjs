import fs from "fs";
import path from "path";
import matter from "gray-matter";

import {
  FORMULAIC_TITLE_PATTERNS,
  MISLEADING_SOURCE_PATTERNS,
  FORBIDDEN_AD_PATTERNS,
  CJK_HANJA_RE,
} from "./guardian/index.mjs";
import {
  auditFaqSection,
  MIN_FAQ_BY_PROFILE,
} from "./faq-section-audit.mjs";
import {
  BLOCKED_ASSET_IDS,
  passesProductAltGate,
  passesVacuumTypeAltGate,
  isRobotVacuumAsset,
  resolveImageContext,
} from "./image-query.mjs";
import {
  CONTENT_PROFILES,
  MIN_EN_BODY_BYTES,
  MIN_KO_BODY_CHARS,
  MIN_SCENARIO_SECTION_CHARS,
  PROFILE_MIN_BODY_CHARS,
} from "./content-profiles.mjs";

export const MIN_BODY_CHARS = 2500;
export const MIN_DESCRIPTION_CHARS = 50;
export const MAX_DESCRIPTION_CHARS = 160;

const FORBIDDEN_PATTERNS = FORBIDDEN_AD_PATTERNS;

import {
  countH2Sections,
  countInBodyPostImages,
  hasEditorialOverviewSection,
  hasFinalVerdictSection,
  hasMethodologySection,
  listH2Headings,
} from "./content-body-utils.mjs";
const WHO_SHOULD_BUY_PATTERN =
  /(Who should buy|이런 분께 추천|이런 분에게 추천)/i;
const WHO_SHOULD_SKIP_PATTERN =
  /(Who should skip|이런 분은 패스)/i;
const CONCLUSION_PATTERN = /##\s*(결론|Conclusion)/i;
const MIN_INTERNAL_BLOG_LINKS = 3;
// Closing decision/verdict heading — any natural wording counts as long as the
// article ends with a clear recommendation section. The old fixed label
// ("Final Verdict" / "최종 평가") is accepted but no longer the only option.
const DECISION_HEADING_RE =
  /(verdict|bottom line|final (?:word|call|takeaway|recommendation|pick|buy)|decision|conclusion|who should (?:buy|skip)|buy or skip|should you buy|worth (?:it|buying)|총평|결론|최종|판단|추천|결정|사야|건너뛰|패스)/i;

function countInternalBlogLinks(body, selfSlug) {
  const seen = new Set();
  for (const match of String(body ?? "").matchAll(INTERNAL_BLOG_LINK_RE)) {
    const target = match[1];
    if (target === selfSlug || seen.has(target)) continue;
    seen.add(target);
  }
  return seen.size;
}

export function hasDecisionSection(body) {
  if (hasFinalVerdictSection(body)) return true;
  return listH2Headings(body).some((heading) => DECISION_HEADING_RE.test(heading));
}
const SCENARIO_PATTERN =
  /##\s*(Scenario:\s|시나리오:\s)/i;
const SCENARIO_HEADER_RE = /^##\s*(Scenario:|시나리오:)/;
const PRODUCT_SECTION_PATTERN = /^##\s*\d+\.\s+/gm;
/** OEM-style model token e.g. FHWW083WBE, MAW08V1QWT, SHPM65Z55N */
const OEM_MODEL_CODE_RE = /\b[A-Z][A-Za-z0-9]{1,}[0-9][A-Za-z0-9-]{2,}\b/;
const RECOMMENDED_PICK_LINE_RE =
  /\*\*(Recommended pick|Recommended|추천|추천:)[^*\n]*\*\*/i;

function extractScenarioSections(body) {
  const sections = [];
  let current = null;
  for (const line of body.split("\n")) {
    if (SCENARIO_HEADER_RE.test(line)) {
      if (current !== null) sections.push(current.trim());
      current = "";
    } else if (current !== null) {
      current += `${line}\n`;
    }
  }
  if (current !== null) sections.push(current.trim());
  return sections;
}

function scenarioSectionHasNamedProduct(sectionBody) {
  const pickLine = sectionBody.match(RECOMMENDED_PICK_LINE_RE)?.[0] ?? "";
  if (!pickLine) return false;

  const inner = pickLine.replace(/^\*\*/, "").replace(/\*\*$/, "");
  const afterLabel = inner
    .replace(/^(Recommended pick|Recommended|추천|추천:)\s*:?\s*/i, "")
    .trim();
  if (afterLabel.length < 6) return false;

  if (OEM_MODEL_CODE_RE.test(afterLabel)) return true;
  if (/\d/.test(afterLabel)) return true;
  if (/(?:[A-Za-z][A-Za-z0-9]*\s+){1,}[A-Za-z]/.test(afterLabel)) return true;
  return false;
}

function isHttpUrl(value) {
  return /^https?:\/\//i.test(String(value ?? "").trim());
}

function hasCoverImage(root, data) {
  const cover = String(data.coverImage ?? "").trim();
  if (!cover) return false;
  // Remote CDN / press-kit URLs render via enrichPost; do not require a local file.
  if (isHttpUrl(cover)) return true;
  const relative = cover.replace(/^\/+/, "");
  if (fs.existsSync(path.join(root, "public", relative))) return true;
  return isHttpUrl(data.coverImageSourceUrl);
}

function auditShared(root, slug, locale, raw, profile, options) {
  const { forPublish = true } = options;
  const issues = [];
  const { data, content } = matter(raw);
  const body = content.trim();
  const label = `${slug}/${locale}.md`;

  if (!data.title?.trim()) {
    issues.push(`${label}: missing title`);
  } else if (profile === "buying-guide") {
    for (const pattern of FORMULAIC_TITLE_PATTERNS) {
      if (pattern.test(data.title.trim())) {
        issues.push(
          `${label}: title looks formulaic (vary format — see editorial-standards.mjs)`,
        );
        break;
      }
    }
  }

  for (const pattern of MISLEADING_SOURCE_PATTERNS) {
    if (pattern.test(raw)) {
      issues.push(
        `${label}: misleading API/database claim — use public editorial sources only`,
      );
      break;
    }
  }

  const desc = data.description?.trim() ?? "";
  if (!desc) {
    issues.push(`${label}: missing description`);
  } else if (desc.length < MIN_DESCRIPTION_CHARS) {
    issues.push(`${label}: description under ${MIN_DESCRIPTION_CHARS} chars`);
  } else if (desc.length > MAX_DESCRIPTION_CHARS) {
    issues.push(`${label}: description over ${MAX_DESCRIPTION_CHARS} chars`);
  }

  if (forPublish && !data.draft && !data.date) {
    issues.push(`${label}: missing date`);
  }

  if (!data.coverImage) {
    issues.push(`${label}: missing coverImage`);
  } else if (!hasCoverImage(root, data)) {
    issues.push(`${label}: cover image file not found`);
  } else if (!data.coverImageAlt?.trim()) {
    issues.push(`${label}: missing coverImageAlt`);
  } else if (locale === "en") {
    if (data.coverImageProvider && data.coverImageAssetId != null) {
      const assetKey = `${data.coverImageProvider}:${data.coverImageAssetId}`;
      if (BLOCKED_ASSET_IDS.has(assetKey)) {
        issues.push(`${label}: cover uses blocked asset ${assetKey} — re-fetch cover`);
      }
      if (
        data.topicId === "cordless-vacuums" &&
        isRobotVacuumAsset(data.coverImageProvider, data.coverImageAssetId)
      ) {
        issues.push(
          `${label}: cover asset ${assetKey} is a known robot vacuum — re-fetch stick vacuum cover`,
        );
      }
    }
    const imgCtx = resolveImageContext(slug, {
      title: data.title,
      tags: data.tags,
      topicId: data.topicId,
      imageSearchKeywords: data.imageSearchKeywords,
    });
    const anchors = imgCtx.requiredAnchors ?? [];
    if (
      anchors.length > 0 &&
      !passesProductAltGate(data.coverImageAlt, anchors)
    ) {
      issues.push(
        `${label}: coverImageAlt must mention product (${anchors.join(" | ")})`,
      );
    }
    if (!passesVacuumTypeAltGate(data.coverImageAlt, data.topicId, slug)) {
      issues.push(
        `${label}: coverImageAlt mismatches vacuum type (stick vs robot)`,
      );
    }
  }

  for (const pattern of FORBIDDEN_PATTERNS) {
    if (pattern.test(raw)) {
      issues.push(`${label}: forbidden pattern (${pattern})`);
    }
  }

  const koPolicyText = [data.title, data.description, body]
    .filter(Boolean)
    .join("\n");
  if (locale === "ko" && CJK_HANJA_RE.test(koPolicyText)) {
    issues.push(
      `${label}: Korean content must not include Hanja/CJK ideographs — use Hangul`,
    );
  }

  const minChars =
    PROFILE_MIN_BODY_CHARS[profile] ?? PROFILE_MIN_BODY_CHARS.editorial;
  if (profile !== "editorial" && body.length < minChars) {
    issues.push(
      `${label}: body too short (${body.length} chars, min ${minChars} for ${profile})`,
    );
  } else if (profile === "editorial" && body.length < 800) {
    issues.push(`${label}: body too short (${body.length} chars, min 800)`);
  }

  if (profile === "editorial") {
    return issues;
  }

  // Analysis methodology belongs on /about. Neither Editorial Overview nor a fixed
  // "Related guides" heading is required (repeated fixed H2s = scaled-content signal).
  // The substance stays: at least 3 internal links to other published posts.

  if (countInternalBlogLinks(body, slug) < MIN_INTERNAL_BLOG_LINKS) {
    issues.push(
      `${label}: needs at least ${MIN_INTERNAL_BLOG_LINKS} internal links to other published posts (/en/blog/… or /ko/blog/…) — any natural section, no fixed heading required`,
    );
  }

  return { issues, body, label };
}

function auditBuyingGuide(body, label) {
  const issues = [];

  const h2Count = countH2Sections(body);
  if (h2Count < 4) {
    issues.push(`${label}: need at least 4 H2 sections (found ${h2Count})`);
  }

  if (!/\|.+\|/.test(body)) {
    issues.push(`${label}: missing comparison table`);
  }

  if (!hasDecisionSection(body)) {
    issues.push(`${label}: missing a closing verdict / decision section (any natural heading — e.g. verdict, bottom line, 총평, 결론)`);
  }

  if (!WHO_SHOULD_BUY_PATTERN.test(body)) {
    issues.push(`${label}: missing Who should buy / 이런 분께 추천 section`);
  }

  if (!WHO_SHOULD_SKIP_PATTERN.test(body)) {
    issues.push(`${label}: missing Who should skip / 이런 분은 패스 section`);
  }

  const listItems = (body.match(/^\d+\.\s+/gm) ?? []).length;
  if (listItems < 3) {
    issues.push(`${label}: need at least 3 numbered checklist items`);
  }

  return issues;
}

function auditHeadToHead(body, label) {
  const issues = [];

  if (!/\|.+\|/.test(body)) {
    issues.push(`${label}: missing comparison table`);
  }

  const productSections = (body.match(PRODUCT_SECTION_PATTERN) ?? []).length;
  if (productSections < 2) {
    issues.push(`${label}: head-to-head needs at least 2 numbered product sections`);
  }

  if (
    !/(Scenario winners|시나리오별 승자|Scenario winner)/i.test(body) &&
    !hasDecisionSection(body)
  ) {
    issues.push(`${label}: missing Scenario winners or a closing verdict / decision section`);
  }

  if (!hasDecisionSection(body)) {
    issues.push(`${label}: missing a closing verdict / decision section (any natural heading — e.g. verdict, bottom line, 총평, 결론)`);
  }

  return issues;
}

function auditScenarioGuide(body, label) {
  const issues = [];

  const scenarioSections = extractScenarioSections(body);
  if (scenarioSections.length < 3) {
    issues.push(
      `${label}: scenario-guide needs at least 3 scenario sections (found ${scenarioSections.length})`,
    );
  }

  scenarioSections.forEach((section, index) => {
    const n = index + 1;
    if (section.length < MIN_SCENARIO_SECTION_CHARS) {
      issues.push(
        `${label}: scenario section ${n} too short (${section.length} chars, min ${MIN_SCENARIO_SECTION_CHARS})`,
      );
    }
    if (!scenarioSectionHasNamedProduct(section)) {
      issues.push(
        `${label}: scenario section ${n} missing named product recommendation (see docs/templates/scenario-guide.md)`,
      );
    }
  });

  if (!/\|.+\|/.test(body)) {
    issues.push(`${label}: missing comparison table`);
  }

  if (!hasDecisionSection(body)) {
    issues.push(`${label}: missing a closing verdict / decision section (any natural heading — e.g. verdict, bottom line, 총평, 결론)`);
  }

  return issues;
}

function auditExplainer(body, label) {
  const issues = [];

  if (!/\|.+\|/.test(body)) {
    issues.push(`${label}: missing reference or comparison table`);
  }

  if (
    !/(Key takeaways|핵심 정리)/i.test(body) &&
    (body.match(/^\d+\.\s+/gm) ?? []).length < 3
  ) {
    issues.push(`${label}: explainer needs Key takeaways or numbered summary (≥3 items)`);
  }

  return issues;
}

function auditChecklist(body, label) {
  const issues = [];

  const listItems = (body.match(/^\d+\.\s+/gm) ?? []).length;
  if (listItems < 7) {
    issues.push(`${label}: checklist needs at least 7 numbered items (found ${listItems})`);
  }

  if (!hasDecisionSection(body)) {
    issues.push(`${label}: missing a closing verdict / decision section (any natural heading — e.g. verdict, bottom line, 총평, 결론)`);
  }

  return issues;
}

function auditModelDeepDive(body, label, data = {}, options = {}) {
  const { locale = "en" } = options;
  const issues = [];

  const h2Count = countH2Sections(body);
  if (h2Count < 4) {
    issues.push(`${label}: model-deep-dive needs at least 4 H2 sections (found ${h2Count})`);
  }

  if (!/\|.+\|/.test(body)) {
    issues.push(`${label}: missing spec or comparison table`);
  }

  const modelToken =
    data.modelPickName ??
    data.modelPickBrand ??
    "";
  if (modelToken) {
    const token = String(modelToken);
    const enHit = body.toLowerCase().includes(token.toLowerCase());
    const brandHit =
      data.modelPickBrand &&
      body.toLowerCase().includes(String(data.modelPickBrand).toLowerCase());
    const koBrandHit =
      locale === "ko" &&
      data.modelPickBrand === "Samsung" &&
      /갤럭시|삼성/.test(body);
    if (!enHit && !brandHit && !koBrandHit) {
      issues.push(
        `${label}: body should mention the focus model (${token})`,
      );
    }
  }

  if (
    !/(strength|weakness|장점|아쉬운|단점)/i.test(body)
  ) {
    issues.push(`${label}: missing Strengths & weaknesses section`);
  }

  if (!WHO_SHOULD_BUY_PATTERN.test(body)) {
    issues.push(`${label}: missing Who should buy / 이런 분께 추천 section`);
  }

  if (!WHO_SHOULD_SKIP_PATTERN.test(body)) {
    issues.push(`${label}: missing Who should skip / 이런 분은 패스 section`);
  }

  if (!hasDecisionSection(body)) {
    issues.push(`${label}: missing a closing verdict / decision section (any natural heading — e.g. verdict, bottom line, 총평, 결론)`);
  }

  const bodyImgs = countInBodyPostImages(body);
  if (bodyImgs < 1) {
    issues.push(
      `${label}: model-deep-dive needs ≥1 in-body product/lifestyle image with ALT (pipeline stock)`,
    );
  }

  return issues;
}

/**
 * Google Search Essentials / people-first self-audit before publish.
 */
export function auditLocalePost(root, slug, locale, raw, options = {}) {
  const { forPublish = true, profile = "buying-guide", publishedSlugs } = options;

  const shared = auditShared(root, slug, locale, raw, profile, { forPublish });
  if (Array.isArray(shared)) {
    return shared;
  }

  const { issues, body, label } = shared;
  const { data } = matter(raw);

  if (profile === "buying-guide") {
    issues.push(...auditBuyingGuide(body, label));
  } else if (profile === "head-to-head") {
    issues.push(...auditHeadToHead(body, label));
  } else if (profile === "scenario-guide") {
    issues.push(...auditScenarioGuide(body, label));
  } else if (profile === "explainer") {
    issues.push(...auditExplainer(body, label));
  } else if (profile === "checklist") {
    issues.push(...auditChecklist(body, label));
  } else if (profile === "model-deep-dive") {
    issues.push(...auditModelDeepDive(body, label, data, { locale }));
  }

  if (MIN_FAQ_BY_PROFILE[profile] > 0) {
    issues.push(...auditFaqSection(body, label, profile));
  }

  if (publishedSlugs) {
    issues.push(...auditInternalBlogLinks(slug, locale, body, publishedSlugs));
  }

  return issues;
}

const INTERNAL_BLOG_LINK_RE = /]\(\/(?:en|ko)\/blog\/([a-z0-9][a-z0-9-]*)\)/gi;

export function listPublishedSlugs(root) {
  const postsDir = path.join(root, "content", "posts");
  const slugs = new Set();
  if (!fs.existsSync(postsDir)) return slugs;

  for (const entry of fs.readdirSync(postsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const enPath = path.join(postsDir, entry.name, "en.md");
    if (!fs.existsSync(enPath)) continue;
    const { data } = matter(fs.readFileSync(enPath, "utf8"));
    if (!data.draft) slugs.add(entry.name);
  }

  return slugs;
}

export function auditInternalBlogLinks(slug, locale, body, publishedSlugs) {
  const issues = [];
  const label = `${slug}/${locale}.md`;

  for (const match of body.matchAll(INTERNAL_BLOG_LINK_RE)) {
    const target = match[1];
    if (!publishedSlugs.has(target)) {
      issues.push(
        `${label}: broken internal link → /blog/${target} (post missing or draft)`,
      );
    }
  }

  return issues;
}

export function resolveContentProfile(data) {
  if (data.contentProfile && CONTENT_PROFILES.includes(data.contentProfile)) {
    return data.contentProfile;
  }
  if (data.contentProfile === "editorial") {
    return "editorial";
  }
  return data.liveData ? "buying-guide" : "editorial";
}

export function auditPostForPublish(root, slug) {
  const postDir = path.join(root, "content", "posts", slug);
  const issues = [];
  const bodyLengths = {};
  const publishedSlugs = listPublishedSlugs(root);

  for (const locale of ["en", "ko"]) {
    const filePath = path.join(postDir, `${locale}.md`);
    if (!fs.existsSync(filePath)) {
      issues.push(`${slug}/${locale}.md: missing file`);
      continue;
    }
    const raw = fs.readFileSync(filePath, "utf8");
    const { data, content } = matter(raw);
    const profile = resolveContentProfile(data);
    bodyLengths[locale] = content.trim().length;
    issues.push(
      ...auditLocalePost(root, slug, locale, raw, {
        forPublish: true,
        profile,
        publishedSlugs,
      }),
    );
  }

  const koLen = bodyLengths.ko ?? 0;
  if (koLen > 0 && koLen < MIN_KO_BODY_CHARS) {
    issues.push(
      `${slug}/ko.md: Korean body too short (${koLen} chars, need ≥${MIN_KO_BODY_CHARS})`,
    );
  }

  const enLen = bodyLengths.en ?? 0;
  if (enLen > 0) {
    const enPath = path.join(postDir, "en.md");
    const enBody = matter(fs.readFileSync(enPath, "utf8")).content.trim();
    const enBytes = Buffer.byteLength(enBody, "utf8");
    if (enBytes < MIN_EN_BODY_BYTES) {
      issues.push(
        `${slug}/en.md: English body too short (${enBytes} bytes, need ≥${MIN_EN_BODY_BYTES})`,
      );
    }
  }

  return issues;
}

export function auditPublishedPost(root, slug, locale, publishedSlugs) {
  const filePath = path.join(root, "content", "posts", slug, `${locale}.md`);
  if (!fs.existsSync(filePath)) {
    return [`${slug}/${locale}.md: missing file`];
  }

  const raw = fs.readFileSync(filePath, "utf8");
  const { data } = matter(raw);
  if (data.draft) return [];

  const profile = resolveContentProfile(data);
  return auditLocalePost(root, slug, locale, raw, {
    forPublish: true,
    profile,
    publishedSlugs,
  });
}
