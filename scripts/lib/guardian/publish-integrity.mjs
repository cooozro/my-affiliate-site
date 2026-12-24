/**
 * Pipeline Guardian — publish integrity gate (do not import outside guardian/index).
 * Auto-repair then verify before draft save / LIVE publish.
 * Phases: draft (lenient) | publish (strict).
 */

import fs from "fs";
import path from "path";
import matter from "gray-matter";

import {
  auditPostForPublish,
  listPublishedSlugs,
  resolveContentProfile,
  MAX_DESCRIPTION_CHARS,
} from "../content-quality.mjs";
import { listCorpusPosts, coverageFamily } from "../topic-coverage.mjs";
import {
  auditContentPolicyText,
  auditContentPolicyTitle,
  HANGUL_LATIN_TYPO_RE,
  repairContentPolicyText,
} from "./content-policy.mjs";
import {
  repairRelatedGuidesInBody,
  unlinkNonIndexableBlogLinks,
  MAX_RELATED_GUIDE_LINKS,
  loadPublishedPostIndex,
} from "../related-guides.mjs";
import { repairShortEnglishBody, expandEnglishBodyIfNeeded } from "../body-length-repair.mjs";
import { writeContentRepair } from "../post-updated-at.mjs";
import { FORMULAIC_TITLE_PATTERNS } from "./editorial-standards.mjs";
import { CONTENT_PROFILES } from "../content-profiles.mjs";
import { inferPostTopic } from "../infer-post-topic.mjs";
import { getTopicById } from "../../automation/topics.mjs";
import { auditPostLocaleCompletion } from "../post-completion.mjs";
import { evaluateGeminiReviewGate } from "../gemini-review-cache.mjs";
import { getCurrentSeason, isTopicInSeason, SEASONAL_ONLY_TOPIC_IDS } from "../season-topics.mjs";
import { validateReplenishTopicUnique } from "./automation-guard.mjs";
import { wouldViolateTopicDiversity } from "../topic-diversity.mjs";
import {
  assetKey,
  hashFile,
  hashImageContentFile,
  loadImageRegistry,
} from "../used-images.mjs";
import { repairGfmTildeRanges } from "./markdown-gfm-safe.mjs";
import { auditHelpNavFrontmatter } from "../help-nav.mjs";
import {
  dedupeEditorialBlocks,
  countConsecutiveDuplicateParagraphs,
} from "../editorial-block-dedupe.mjs";
import { repairShortlistTables, hasClonedShortlistCells } from "../shortlist-table.mjs";
import { auditEditorialTransparency } from "../editorial-transparency.mjs";
import {
  hasOrphanShortlistAnchor,
  hasPipelineHtmlComment,
} from "../site-engine/index.mjs";
import { repairModelDeepDiveBody } from "../repair-model-deep-dive-body.mjs";
import {
  coverFileExists,
  extractPostImageRefs,
  imageRefExists,
  repairCoverFrontmatter,
  resolveCoverWebPath,
  stripBrokenImageRefs,
  stripCoverDuplicatesFromBody,
} from "../draft-image-integrity.mjs";
import { auditImageSeoForPost } from "../image-seo-gate.mjs";
import {
  auditAffiliateMonetization,
  isAipickApprovalContractTarget,
} from "../affiliate-products.mjs";

export const INTEGRITY_PHASES = ["draft", "publish"];

// D2 approval band for aipick (mirrors selahim v2/purpose_contract.py
// APPROVAL_H2_BY_SITE["aipick"] = {min: 5, max: 9}). Enforced for new drafts /
// strictV2; legacy published posts only get a non-blocking advisory.
export const AIPICK_D2_H2_MIN = 5;
export const AIPICK_D2_H2_MAX = 9;

export function evaluateAipickH2Band(h2Count) {
  const count = Number(h2Count) || 0;
  const min = AIPICK_D2_H2_MIN;
  const max = AIPICK_D2_H2_MAX;
  if (count < min || count > max) {
    const where = count < min ? "below" : "above";
    return {
      ok: false,
      count,
      min,
      max,
      message: `H2 count ${count} ${where} the D2 band (${min}–${max})`,
    };
  }
  return { ok: true, count, min, max, message: "" };
}

const INTERNAL_BLOG_LINK_RE = /]\(\/(en|ko)\/blog\/([a-z0-9][a-z0-9-]*)\)/gi;
const PREVIEW_URL_RE = /(?:draft|preview|localhost|127\.0\.0\.1)/i;
const EN_TEMPLATE_TITLE_RE = /^(How to|Stop|Why you|What to|When to)\b/i;

const INTEGRITY_EXEMPT_SLUGS = new Set([
  "welcome",
  "adsense-seo-checklist",
  "aipick-seo-precision-report",
]);

/** Same set — publish phase must hard-fail (exempt only skips draft-quality checks). */
const NEVER_PUBLISH_SLUGS = INTEGRITY_EXEMPT_SLUGS;
const MIN_RELATED_GUIDES_PUBLISH = 3;
const MAX_RELATED_GUIDES_PUBLISH = MAX_RELATED_GUIDE_LINKS;
const MIN_TAGS_PUBLISH = 3;
const TITLE_SIMILARITY_BLOCK = 0.82;

function isIntegrityExempt(slug, data) {
  if (INTEGRITY_EXEMPT_SLUGS.has(slug)) return true;
  if (data?.tags?.includes("internal")) return true;
  if (resolveContentProfile(data ?? {}) === "editorial") return true;
  return false;
}

function postsDir(root) {
  return path.join(root, "content", "posts");
}

function readLocaleFile(root, slug, locale) {
  const filePath = path.join(postsDir(root), slug, `${locale}.md`);
  if (!fs.existsSync(filePath)) return null;
  const raw = fs.readFileSync(filePath, "utf8");
  const { data, content } = matter(raw);
  return { raw, data, content: content.trim(), filePath };
}

function writeLocaleFile(root, slug, locale, data, content) {
  const filePath = path.join(postsDir(root), slug, `${locale}.md`);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  writeContentRepair(filePath, data, content, fs, matter);
}

function normalizeTitleForCompare(title) {
  return String(title ?? "")
    .toLowerCase()
    .replace(/20\d{2}/g, "")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function titleSimilarity(a, b) {
  const wa = new Set(normalizeTitleForCompare(a).split(" ").filter(Boolean));
  const wb = new Set(normalizeTitleForCompare(b).split(" ").filter(Boolean));
  if (wa.size === 0 || wb.size === 0) return 0;
  let inter = 0;
  for (const w of wa) if (wb.has(w)) inter += 1;
  return inter / Math.max(wa.size, wb.size);
}

function listH2Headings(body) {
  return (body.match(/^##\s+(.+)$/gm) ?? []).map((line) =>
    line.replace(/^##\s+/, "").trim(),
  );
}

function countInternalBlogLinks(body, selfSlug) {
  const seen = new Set();
  for (const match of body.matchAll(INTERNAL_BLOG_LINK_RE)) {
    const target = match[2];
    if (target === selfSlug || seen.has(target)) continue;
    seen.add(target);
  }
  return seen.size;
}

function kstYear() {
  return Number(
    new Intl.DateTimeFormat("en-US", {
      timeZone: "Asia/Seoul",
      year: "numeric",
    }).format(new Date()),
  );
}

function fixStringTypos(str, locale = "en") {
  return repairContentPolicyText(str, locale).text;
}

function trimDescriptionToMetaLimit(text, max = MAX_DESCRIPTION_CHARS) {
  const s = String(text ?? "").trim();
  if (s.length <= max) return s;
  const cut = s.slice(0, max - 1);
  const lastSpace = cut.lastIndexOf(" ");
  const trimmed =
    lastSpace > Math.floor(max * 0.5) ? cut.slice(0, lastSpace) : cut;
  return `${trimmed.trimEnd()}…`;
}

/**
 * Auto-repair one locale file. Returns repairs applied.
 */
export function repairPostLocale(root, slug, locale) {
  const file = readLocaleFile(root, slug, locale);
  if (!file) return { repaired: false, repairs: [] };

  let { data, content } = file;
  const repairs = [];

  const coverFix = repairCoverFrontmatter(root, slug, data);
  if (coverFix.repaired) {
    data = coverFix.data;
    repairs.push(`${slug}/${locale}.md: synced coverImage to on-disk file (${coverFix.coverPath})`);
  }

  const stripped = stripBrokenImageRefs(root, content);
  if (stripped.changed) {
    content = stripped.body;
    repairs.push(
      ...stripped.repairs.map((r) => `${slug}/${locale}.md: ${r}`),
    );
  }

  const coverDup = stripCoverDuplicatesFromBody(content, data.coverImage);
  if (coverDup.changed) {
    content = coverDup.body;
    repairs.push(
      ...coverDup.repairs.map((r) => `${slug}/${locale}.md: ${r}`),
    );
  }

  for (const key of ["title", "description", "coverImageAlt", "coverImageAltKo"]) {
    if (typeof data[key] === "string") {
      const original = data[key];
      let value = original;
      if (key === "description" && value.length > MAX_DESCRIPTION_CHARS) {
        const trimmed = trimDescriptionToMetaLimit(value);
        if (trimmed !== value) {
          value = trimmed;
          repairs.push(
            `${slug}/${locale}.md: trimmed description to ${MAX_DESCRIPTION_CHARS} chars`,
          );
        }
      }
      const fixed = fixStringTypos(value, locale);
      if (fixed !== value) {
        repairs.push(`${slug}/${locale}.md: policy/spelling fix in ${key}`);
      }
      if (fixed !== original) {
        data[key] = fixed;
      }
    }
  }

  const policyBody = repairContentPolicyText(content, locale);
  let body = policyBody.text;
  if (policyBody.repairs.length > 0) {
    repairs.push(
      ...policyBody.repairs.map((r) => `${slug}/${locale}.md: ${r}`),
    );
  }

  const gfmTilde = repairGfmTildeRanges(body, { locale });
  if (gfmTilde.changed) {
    body = gfmTilde.text;
    repairs.push(
      `${slug}/${locale}.md: replaced ${gfmTilde.count} ASCII tilde range(s) with en-dash (GFM strikethrough fix)`,
    );
  }

  const title = String(data.title ?? "").trim();
  const h1Match = body.match(/^#\s+(.+)$/m);
  if (h1Match && normalizeTitleForCompare(h1Match[1]) === normalizeTitleForCompare(title)) {
    body = body.replace(/^#\s+.+\n+/, "");
    repairs.push(`${slug}/${locale}.md: removed duplicate H1 matching frontmatter title`);
  }

  const wrongPrefix = locale === "en" ? "](/ko/blog/" : "](/en/blog/";
  const rightPrefix = locale === "en" ? "](/en/blog/" : "](/ko/blog/";
  if (body.includes(wrongPrefix)) {
    body = body.replaceAll(wrongPrefix, rightPrefix);
    repairs.push(`${slug}/${locale}.md: fixed internal links to ${locale} locale`);
  }

  if (PREVIEW_URL_RE.test(body)) {
    body = body.replace(/\[([^\]]*)\]\([^)]*(?:draft|preview|localhost)[^)]*\)/gi, "");
    repairs.push(`${slug}/${locale}.md: removed draft/preview URL links`);
  }

  const postIndex = loadPublishedPostIndex(root);
  // New drafts are not in the published index — still rewrite Related guides to indexable slugs.
  if (!isIntegrityExempt(slug, data)) {
    const related = repairRelatedGuidesInBody(body, locale, slug, postIndex, {
      source: {
        slug,
        topic: inferPostTopic(slug, data),
        tags: Array.isArray(data.tags) ? data.tags : [],
        titleEn: String(data.title ?? slug),
        titleKo: String(data.title ?? slug),
        descriptionEn: String(data.description ?? ""),
        descriptionKo: String(data.description ?? ""),
        publishedAt: data.publishedAt ?? data.date ?? null,
      },
    });
    if (related.changed) {
      body = related.body;
      repairs.push(...related.repairs);
    }
    const unlinked = unlinkNonIndexableBlogLinks(body, locale, postIndex, slug);
    if (unlinked.changed) {
      body = unlinked.body;
      repairs.push(
        ...unlinked.repairs.map((r) => `${slug}/${locale}.md: ${r}`),
      );
    }
  }

  if (!isIntegrityExempt(slug, data)) {
    const deepDive = repairModelDeepDiveBody(data, body, locale, { root });
    if (deepDive.repairs.length > 0) {
      body = deepDive.body;
      repairs.push(
        ...deepDive.repairs.map((r) => `${slug}/${locale}.md: ${r}`),
      );
    }
  }

  if (locale === "en" && !isIntegrityExempt(slug, data)) {
    const expanded = expandEnglishBodyIfNeeded(body, slug, data, {
      includeDrafts: Boolean(data.draft),
    });
    if (expanded.changed) {
      body = expanded.body;
      repairs.push(...expanded.repairs);
    }
  }

  if (!isIntegrityExempt(slug, data)) {
    const deduped = dedupeEditorialBlocks(body, {
      label: `${slug}/${locale}.md`,
    });
    if (deduped.changed) {
      body = deduped.body;
      repairs.push(...deduped.repairs);
    }
  }

  if (!isIntegrityExempt(slug, data)) {
    const shortlist = repairShortlistTables(body, locale, slug);
    if (shortlist.changed) {
      body = shortlist.body;
      repairs.push(
        `${slug}/${locale}.md: repaired shortlist table / pipeline comments / numbered stump`,
      );
    }
  }

  body = body.replace(/\n{4,}/g, "\n\n\n").trim();

  const repaired = repairs.length > 0 || body !== content;
  if (repaired) {
    writeLocaleFile(root, slug, locale, data, body);
  }

  return { repaired, repairs };
}

/**
 * Apply repairs to all locales for a post.
 */
export function repairPost(root, slug) {
  const allRepairs = [];
  for (const locale of ["en", "ko"]) {
    const { repairs } = repairPostLocale(root, slug, locale);
    allRepairs.push(...repairs);
  }
  return allRepairs;
}

function addError(bucket, message) {
  bucket.errors.push({ severity: "error", message });
}

function addWarning(bucket, message) {
  bucket.warnings.push({ severity: "warning", message });
}

// Non-blocking legacy finding (D1 B' / D2 on already-published posts).
function addAdvisory(bucket, message) {
  if (!Array.isArray(bucket.advisories)) bucket.advisories = [];
  bucket.advisories.push({ severity: "advisory", message });
}

function auditStructural(root, slug, locale, data, body, phase, bucket, strictV2 = false) {
  const label = `${slug}/${locale}.md`;
  const profile = resolveContentProfile(data);

  if (profile === "editorial") return;

  const h2s = listH2Headings(body);
  const uniqueH2 = new Set(h2s.map((h) => h.toLowerCase()));
  if (h2s.length !== uniqueH2.size) {
    addError(bucket, `${label}: duplicate H2 headings`);
  }

  const minH2ByProfile = {
    "buying-guide": 4,
    "head-to-head": 3,
    "scenario-guide": 4,
    explainer: 4,
    checklist: 4,
  };
  const minH2 = minH2ByProfile[profile] ?? 3;
  if (h2s.length < minH2) {
    addError(bucket, `${label}: need at least ${minH2} H2 sections (found ${h2s.length})`);
  }

  // D2 H2 band (5–9) — blocking for new/publish-target drafts; legacy published
  // posts are reported as non-blocking advisories so the existing corpus CI
  // does not collapse at once.
  const h2Band = evaluateAipickH2Band(h2s.length);
  if (!h2Band.ok) {
    const message = `${label}: ${h2Band.message}`;
    if (isAipickApprovalContractTarget(data, strictV2)) addError(bucket, message);
    else addAdvisory(bucket, `${message} (legacy advisory — D2 band)`);
  }

  const relatedCount = countInternalBlogLinks(body, slug);
  const indexable = loadPublishedPostIndex(root);
  for (const match of body.matchAll(INTERNAL_BLOG_LINK_RE)) {
    const target = match[2];
    if (target !== slug && !indexable.has(target)) {
      addError(
        bucket,
        `${label}: internal link to noindex/unpublished ${target}`,
      );
    }
  }
  if (relatedCount < MIN_RELATED_GUIDES_PUBLISH) {
    if (phase === "publish") {
      addError(
        bucket,
        `${label}: needs ≥${MIN_RELATED_GUIDES_PUBLISH} internal links to other published posts (found ${relatedCount}) — any natural section, no fixed heading required`,
      );
    } else {
      addWarning(
        bucket,
        `${label}: needs ≥${MIN_RELATED_GUIDES_PUBLISH} internal links to other published posts (found ${relatedCount}; required at publish)`,
      );
    }
  } else if (relatedCount > MAX_RELATED_GUIDES_PUBLISH) {
    addWarning(
      bucket,
      `${label}: internal links to other posts: ${relatedCount} (max ${MAX_RELATED_GUIDES_PUBLISH})`,
    );
  }

  const tags = data.tags ?? [];
  if (!Array.isArray(tags) || tags.length < MIN_TAGS_PUBLISH) {
    if (phase === "publish") {
      addError(
        bucket,
        `${label}: need at least ${MIN_TAGS_PUBLISH} tags (found ${tags?.length ?? 0})`,
      );
    } else {
      addWarning(
        bucket,
        `${label}: need at least ${MIN_TAGS_PUBLISH} tags (found ${tags?.length ?? 0})`,
      );
    }
  }

  if (locale === "en" && EN_TEMPLATE_TITLE_RE.test(String(data.title ?? ""))) {
    if (phase === "publish") {
      addError(
        bucket,
        `${label}: EN title starts with template hook (How to / Stop / …)`,
      );
    } else {
      addWarning(bucket, `${label}: EN title uses template hook — vary headline`);
    }
  }

  if (locale === "ko" && EN_TEMPLATE_TITLE_RE.test(String(data.title ?? ""))) {
    addError(bucket, `${label}: Korean file has English template title`);
  }

  if (locale === "ko" && HANGUL_LATIN_TYPO_RE.test(body)) {
    addError(
      bucket,
      `${label}: Korean body has hangul-latin mixed tokens (repair or fix manually)`,
    );
  }

  const dupParagraphs = countConsecutiveDuplicateParagraphs(body);
  if (dupParagraphs > 0) {
    addError(
      bucket,
      `${label}: ${dupParagraphs} consecutive duplicate paragraph(s) (editorial stump / pad loop)`,
    );
  }

  if (hasPipelineHtmlComment(body)) {
    addError(bucket, `${label}: pipeline HTML comment leaked into body`);
  }
  if (hasOrphanShortlistAnchor(body)) {
    addError(bucket, `${label}: numbered shortlist decision-anchor stump`);
  }
  if (hasClonedShortlistCells(body)) {
    addError(bucket, `${label}: shortlist 근거/메모 (or Evidence/Note) cloned across rows`);
  }

  for (const issue of auditContentPolicyTitle(String(data.title ?? ""), locale, label)) {
    if (issue.severity === "error") {
      addError(bucket, issue.message);
    } else {
      addWarning(bucket, issue.message);
    }
  }

  for (const issue of auditContentPolicyText(body, locale, label)) {
    if (issue.severity === "error") {
      addError(bucket, issue.message);
    } else if (phase === "publish") {
      addWarning(bucket, issue.message);
    }
  }

  for (const issue of auditContentPolicyText(String(data.description ?? ""), locale, label)) {
    if (issue.severity === "error") {
      addError(bucket, issue.message);
    }
  }

  if (locale === "en" && /[\uAC00-\uD7A3]{4,}/.test(String(data.title ?? ""))) {
    addError(bucket, `${label}: English file title contains Korean text`);
  }

  if (profile === "buying-guide") {
    for (const pattern of FORMULAIC_TITLE_PATTERNS) {
      if (pattern.test(String(data.title ?? ""))) {
        addError(bucket, `${label}: formulaic buying-guide title`);
        break;
      }
    }
  }

  if (profile === "checklist") {
    const items = body.match(/^\d+\.\s+/gm) ?? [];
    const withWhy = (body.match(/(?:\*\*(?:이유|Why it matters|Why|중요한 이유):?\*\*|(?:^|\n)(?:Why it matters|중요한 이유)\s*:)/gi) ?? []).length;
    if (items.length >= 7 && withWhy < 5) {
      addError(bucket, `${label}: checklist items missing **이유** / **Why** blocks`);
    }
  }

  if (!data.liveData && /\{\{today/.test(body)) {
    if (phase === "publish") {
      addError(bucket, `${label}: liveData false but {{today}} placeholder remains`);
    } else {
      addWarning(bucket, `${label}: liveData false but {{today}} placeholder present`);
    }
  }

  // liveData placeholders must only appear when liveData:true (site expands at render).
  const hasKrwPh = /\{\{krw:[\d.]+\}\}/.test(body) || /\{\{usd_krw_rate\}\}/.test(body);
  if (hasKrwPh && !data.liveData) {
    if (phase === "publish") {
      addError(
        bucket,
        `${label}: {{krw:}}/{{usd_krw_rate}} present but liveData is not true — set liveData or replace with concrete KRW`,
      );
    } else {
      addWarning(
        bucket,
        `${label}: currency placeholders without liveData:true — will leak raw template text`,
      );
    }
  }

  const editorial = auditEditorialTransparency(body, {
    profile,
    title: String(data.title ?? ""),
    liveData: Boolean(data.liveData),
  });
  for (const message of editorial.errors) {
    if (phase === "publish") addError(bucket, `${label}: ${message}`);
    else addWarning(bucket, `${label}: ${message}`);
  }
  for (const message of editorial.warnings) {
    addWarning(bucket, `${label}: ${message}`);
  }

  if (/20\d{2}/.test(String(data.title ?? ""))) {
    if (phase === "publish") {
      addError(bucket, `${label}: title must not contain a calendar year (20xx)`);
    } else {
      addWarning(bucket, `${label}: title contains year — remove before publish`);
    }
  }

  const slugYear = slug.match(/20(\d{2})/);
  const currentYear = kstYear();
  if (slugYear && Number(`20${slugYear[1]}`) < currentYear - 1) {
    addWarning(bucket, `${label}: slug year looks stale (KST ${currentYear})`);
  }

  for (const match of body.matchAll(INTERNAL_BLOG_LINK_RE)) {
    const linkLocale = match[1];
    if (linkLocale !== locale) {
      addError(bucket, `${label}: internal link uses /${linkLocale}/ in ${locale} file`);
    }
  }

  for (const ref of extractPostImageRefs(body)) {
    if (!imageRefExists(root, ref)) {
      addError(bucket, `${label}: broken in-body image ${ref}`);
    }
  }
}

function auditPostLevel(root, slug, phase, bucket, state) {
  const enFile = readLocaleFile(root, slug, "en");
  if (!enFile) {
    addError(bucket, `${slug}/en.md: missing file`);
    return;
  }

  const profile = resolveContentProfile(enFile.data);
  const publishedSlugs = listPublishedSlugs(root);
  if (!CONTENT_PROFILES.includes(profile) && profile !== "editorial") {
    bucket.errors.push({
      severity: "error",
      message: `${slug}: invalid contentProfile "${profile}"`,
    });
  }

  if (!coverFileExists(root, slug, enFile.data)) {
    addError(bucket, `${slug}: missing cover image file on disk`);
  } else {
    const resolvedCover = resolveCoverWebPath(root, slug, enFile.data);
    const fmCover = String(enFile.data.coverImage ?? "").trim();
    if (resolvedCover && fmCover && fmCover !== resolvedCover) {
      addError(
        bucket,
        `${slug}: coverImage frontmatter stale (${fmCover} — file at ${resolvedCover})`,
      );
    }
  }

  const registry = loadImageRegistry();
  const coverPath = enFile.data.coverImage
    ? path.join(root, "public", String(enFile.data.coverImage).replace(/^\//, ""))
    : null;
  const hash = coverPath && fs.existsSync(coverPath) ? hashFile(coverPath) : null;
  const contentHash =
    coverPath && fs.existsSync(coverPath) ? hashImageContentFile(coverPath) : null;
  const key =
    enFile.data.coverImageProvider && enFile.data.coverImageAssetId
      ? assetKey(enFile.data.coverImageProvider, enFile.data.coverImageAssetId)
      : null;

  const usedByOther = registry.entries.some(
    (e) =>
      e.slug !== slug &&
      ((hash && e.hash === hash) ||
        (contentHash &&
          (e.contentHash === contentHash || e.hash === contentHash)) ||
        (key && e.assetKey === key) ||
        (enFile.data.coverImageSourceUrl &&
          e.url === String(enFile.data.coverImageSourceUrl).split("?")[0].toLowerCase())),
  );

  if (usedByOther) {
    addError(
      bucket,
      `${slug}: cover image already used on another post (duplicate hero — same file, asset, or visual content)`,
    );
  }

  // Topic uniqueness check is for replenish/draft safety only.
  // Applying it to all published posts creates noisy false positives in admin audit.
  if (phase !== "publish") {
    const topicDup = validateReplenishTopicUnique(slug, root);
    if (!topicDup.ok) {
      addError(bucket, topicDup.reason);
    }
  }

  for (const msg of auditHelpNavFrontmatter(enFile.data, slug)) {
    addError(bucket, msg);
  }

  if (phase === "publish" && state) {
    const topic = inferPostTopic(slug, enFile.data);
    const violation = wouldViolateTopicDiversity(
      { id: topic.id, category: topic.category, topicCluster: topic.cluster },
      state.topicHistory ?? [],
    );
    if (violation.blocked) {
      addError(bucket, `${slug}: topic diversity — ${violation.reason}`);
    }

    const formatHistory = state.formatHistory ?? [];
    const last2 = formatHistory.slice(-2);
    if (
      last2.length === 2 &&
      last2[0] === profile &&
      last2[1] === profile &&
      CONTENT_PROFILES.includes(profile)
    ) {
      addError(bucket, `${slug}: same contentProfile "${profile}" would be 3 in a row`);
    }
  }

  const corpus = listCorpusPosts(root);
  const topicId = inferPostTopic(slug, enFile.data).id;
  const family = coverageFamily(profile);
  for (const other of corpus) {
    if (other.slug === slug) continue;
    const sameFamily =
      other.topicId === topicId && coverageFamily(other.profile) === family;
    const sim = titleSimilarity(enFile.data.title, other.title);
    if (sameFamily || sim >= TITLE_SIMILARITY_BLOCK) {
      const where = other.noindex ? "noindex" : other.draft ? "draft" : "published";
      const detail = sameFamily
        ? `topic "${topicId}" ${family} already occupied by ${where} "${other.slug}"`
        : `title too similar to ${where} "${other.slug}" (${Math.round(sim * 100)}%)`;
      addError(bucket, `${slug}: ${detail}`);
      break;
    }
  }
}

/**
 * Verify post integrity without writing repairs.
 */
export function verifyPostIntegrity(root, slug, options = {}) {
  const phase = options.phase ?? "publish";
  const state = options.state ?? null;
  const priorRepairs = options.repairs ?? [];
  const skipGeminiReview = options.skipGeminiReview === true;
  const strictV2 = options.strictV2 === true;

  const enPeek = readLocaleFile(root, slug, "en");
  const koPeek = readLocaleFile(root, slug, "ko");
  const peekData = enPeek?.data ?? koPeek?.data ?? {};

  // Admin/internal posts: skip draft-quality noise, but NEVER allow LIVE publish.
  if (NEVER_PUBLISH_SLUGS.has(slug) && phase === "publish") {
    return {
      ok: false,
      phase,
      slug,
      errors: [
        {
          severity: "error",
          message: `${slug}: never-publish (admin/internal) — cannot go live`,
        },
      ],
      warnings: [],
      repairs: [...priorRepairs],
      exempt: false,
      neverPublish: true,
      advisories: [],
    };
  }

  if (isIntegrityExempt(slug, peekData)) {
    return {
      ok: true,
      phase,
      slug,
      errors: [],
      warnings: [],
      repairs: [...priorRepairs],
      exempt: true,
      advisories: [],
    };
  }

  const bucket = { errors: [], warnings: [], advisories: [], repairs: [...priorRepairs] };

  const topicId =
    typeof peekData.topicId === "string" ? peekData.topicId.trim() : "";
  if (topicId && !topicId.startsWith("meta-")) {
    const topic = getTopicById(topicId);
    if (
      topic &&
      SEASONAL_ONLY_TOPIC_IDS.has(topicId) &&
      !isTopicInSeason(topic)
    ) {
      bucket.errors.push({
        severity: "error",
        message: `${slug}: off-season topic ${topicId} for ${getCurrentSeason()} (KST) — blocked until in-season`,
      });
    }
  }

  auditPostLevel(root, slug, phase, bucket, state);

  for (const locale of ["en", "ko"]) {
    const file = readLocaleFile(root, slug, locale);
    if (!file) {
      bucket.errors.push({
        severity: "error",
        message: `${slug}/${locale}.md: missing file`,
      });
      continue;
    }
    auditStructural(root, slug, locale, file.data, file.content, phase, bucket, strictV2);
  }

  // Publish candidates (still draft) must have BOTH editions finished (no stub
  // / "edition in preparation") and a current passing Gemini review.
  if (phase === "publish" && peekData?.draft === true) {
    for (const message of auditPostLocaleCompletion(root, slug)) {
      addError(bucket, message);
    }
    if (!skipGeminiReview) {
      const reviewGate = evaluateGeminiReviewGate(root, slug);
      if (!reviewGate.ok) {
        for (const message of reviewGate.issues) {
          addError(bucket, message);
        }
      }
    }
  }

  const qualityIssues = auditPostForPublish(root, slug);
  for (const message of qualityIssues) {
    addError(bucket, message);
  }

  // Image SEO gate — filename hash/generic ban + locale-correct alt text
  // (language, length, core keyword, no title copy). Applies to draft and publish.
  const imageSeo = auditImageSeoForPost(root, slug);
  for (const message of imageSeo.errors) {
    addError(bucket, message);
  }

  // Affiliate monetization gate — once partner API keys are configured, a
  // publish candidate must carry official Coupang Partners / AliExpress links
  // with a top disclosure and rel="sponsored". Draft phase only warns because
  // the pipeline injects partner listings after the writer finishes.
  const affiliate = auditAffiliateMonetization(root, slug, phase, { strictV2 });
  for (const message of affiliate.errors) {
    addError(bucket, message);
  }
  for (const message of affiliate.warnings) {
    addWarning(bucket, message);
  }
  for (const message of affiliate.advisories ?? []) {
    addAdvisory(bucket, message);
  }

  const blockWarnings = phase === "publish";
  const ok =
    bucket.errors.length === 0 && (!blockWarnings || bucket.warnings.length === 0);
  return { ok, phase, slug, ...bucket };
}

/**
 * Repair (optional) then verify. Returns result; does not throw.
 */
export function runPublishIntegrityGate(root, slug, options = {}) {
  const phase = options.phase ?? "publish";
  const applyRepair = options.applyRepair !== false;
  const state = options.state ?? null;
  const skipGeminiReview = options.skipGeminiReview === true;
  const strictV2 = options.strictV2 === true;

  const repairs = applyRepair ? repairPost(root, slug) : [];
  const result = verifyPostIntegrity(root, slug, {
    phase,
    state,
    repairs,
    skipGeminiReview,
    strictV2,
  });

  if (!result.ok) {
    console.error(`❌ publish blocked — integrity gate (${phase}): ${slug}`);
    for (const e of result.errors) {
      console.error(`  ERROR: ${e.message}`);
    }
  } else if (result.warnings.length > 0) {
    console.warn(`⚠ integrity warnings (${phase}): ${slug}`);
    for (const w of result.warnings) {
      console.warn(`  WARN: ${w.message}`);
    }
  } else {
    console.log(`✅ integrity gate passed (${phase}): ${slug}`);
  }

  if (result.advisories.length > 0) {
    console.log(`ℹ legacy advisory (D1 B'/D2, non-blocking): ${slug}`);
    for (const a of result.advisories) {
      console.log(`  ADVISORY: ${a.message}`);
    }
  }

  if (result.repairs.length > 0) {
    console.log(`  auto-repaired: ${result.repairs.length} item(s)`);
    for (const r of result.repairs) {
      console.log(`    · ${r}`);
    }
  }

  return result;
}

export function formatIntegrityReport(result) {
  const lines = [];
  lines.push(
    result.ok
      ? `OK [${result.phase}] ${result.slug}`
      : `BLOCKED [${result.phase}] ${result.slug}`,
  );
  for (const e of result.errors) lines.push(`  ERROR: ${e.message}`);
  for (const w of result.warnings) lines.push(`  WARN: ${w.message}`);
  for (const a of result.advisories ?? []) lines.push(`  ADVISORY: ${a.message}`);
  for (const r of result.repairs) lines.push(`  FIX: ${r}`);
  return lines.join("\n");
}

export function integrityIssuesFlat(result) {
  const errors = result.errors.map((e) => e.message);
  if (result.phase === "publish") {
    return [...errors, ...result.warnings.map((w) => w.message)];
  }
  return errors;
}
