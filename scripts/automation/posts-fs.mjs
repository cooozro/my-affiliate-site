import fs from "fs";
import path from "path";
import matter from "gray-matter";
import {
  integrityIssuesFlat,
  runPublishIntegrityGate,
} from "../lib/publish-integrity.mjs";
import { getPublishTopicHistory, inferPostTopic } from "../lib/infer-post-topic.mjs";
import {
  wouldViolateTaxonomyGroupSpread,
  wouldViolateTopicDiversity,
} from "../lib/topic-diversity.mjs";
import { getRoadmapPhase } from "../lib/content-roadmap.mjs";
import { getTopicFormatCoverage } from "../lib/topic-coverage.mjs";
import { PRODUCT_TOPICS } from "../lib/product-taxonomy.mjs";
import { kstDateString, loadState } from "./state.mjs";

const POSTS_DIR = path.join(process.cwd(), "content", "posts");

/** Internal / admin-only — never enter publish queue or go live. */
export const NEVER_PUBLISH_SLUGS = new Set([
  "welcome",
  "adsense-seo-checklist",
  "aipick-seo-precision-report",
]);

export function isNeverPublishSlug(slug) {
  return NEVER_PUBLISH_SLUGS.has(slug);
}

/**
 * Old DeepSeek-era drafts kept as one-extra-per-day legacy fillers until they
 * are revised (V2) and unlocked. `legacyDraft: true` in frontmatter is the
 * source of truth; this list is the fallback for files missing the flag.
 */
export const LEGACY_DRAFT_SLUGS = new Set([
  "2026-power-banks-anker-737-review",
  "2026-gaming-consoles-buying-guide",
  "2026-washing-machines-buying-guide",
  "2026-robot-vacuums-ecovacs-deebot-x8-review",
  "oled-vs-qled-hdmi-2-1-screen-size-smart-os-2026",
  "2026-webcams-elgato-facecam-pro-review",
]);

export function isLegacyDraftPost(slug, data) {
  if (data?.legacyDraft === true) return true;
  if (data?.legacyDraft === false) return false;
  return LEGACY_DRAFT_SLUGS.has(slug);
}

export function listSlugDirs() {
  if (!fs.existsSync(POSTS_DIR)) return [];
  return fs
    .readdirSync(POSTS_DIR, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name);
}

export function readPost(slug, locale) {
  const filePath = path.join(POSTS_DIR, slug, `${locale}.md`);
  const raw = fs.readFileSync(filePath, "utf8");
  const { data, content } = matter(raw);
  return { data, content: content.trim(), raw, filePath };
}

export function writePost(slug, locale, data, content) {
  const dir = path.join(POSTS_DIR, slug);
  fs.mkdirSync(dir, { recursive: true });
  const filePath = path.join(dir, `${locale}.md`);
  fs.writeFileSync(filePath, matter.stringify(content, data), "utf8");
  return filePath;
}

/** Draft 작성일 — admin sort uses createdAt, not scheduled `date`. */
export function ensureDraftCreatedAt(slug, at = new Date().toISOString()) {
  for (const locale of ["en", "ko"]) {
    const filePath = path.join(POSTS_DIR, slug, `${locale}.md`);
    if (!fs.existsSync(filePath)) continue;

    const { data, content } = readPost(slug, locale);
    if (!data.draft || data.createdAt) continue;

    writePost(slug, locale, { ...data, createdAt: at }, content);
  }
}

export function slugExists(slug) {
  return fs.existsSync(path.join(POSTS_DIR, slug));
}

export function listDrafts() {
  const slugs = listSlugDirs();
  const drafts = [];

  for (const slug of slugs) {
    const enPath = path.join(POSTS_DIR, slug, "en.md");
    const koPath = path.join(POSTS_DIR, slug, "ko.md");
    if (!fs.existsSync(enPath) || !fs.existsSync(koPath)) continue;

    // Admin/internal stubs must not occupy the automation buffer.
    if (isNeverPublishSlug(slug)) continue;

    const en = readPost(slug, "en");
    if (isNeverPublishSlug(slug)) continue;
    if (en.data.automationBuffer === false) continue;
    if (en.data.tags?.includes?.("internal")) continue;
    if (!en.data.draft) continue;

    drafts.push({
      slug,
      createdAt: en.data.createdAt ?? fs.statSync(enPath).mtime.toISOString(),
      title: en.data.title,
      legacyDraft: isLegacyDraftPost(slug, en.data),
    });
  }

  return drafts.sort(
    (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime(),
  );
}

/**
 * Legacy drafts still unpublished (`draft: true`, `legacyDraft: true`) — whether
 * or not they are currently queued (`automationBuffer !== false`).
 */
export function listLegacyDrafts() {
  const out = [];
  for (const slug of listSlugDirs()) {
    const enPath = path.join(POSTS_DIR, slug, "en.md");
    if (!fs.existsSync(enPath)) continue;
    const { data } = readPost(slug, "en");
    if (!data.draft) continue;
    if (!isLegacyDraftPost(slug, data)) continue;
    out.push({
      slug,
      title: data.title,
      queued: data.automationBuffer !== false,
      deferred: Boolean(data.publishAfter ?? data.scheduledPublishDate),
    });
  }
  return out.sort((a, b) => a.slug.localeCompare(b.slug));
}

/** True while any unpublished legacy draft remains (drives the +1/day slot). */
export function hasRemainingLegacyDrafts() {
  return listLegacyDrafts().length > 0;
}

/** Count live legacy posts whose KST publish day matches `dateKst`. */
export function countPublishedLegacyOnKstDate(dateKst = kstDateString()) {
  let count = 0;
  for (const slug of listSlugDirs()) {
    const enPath = path.join(POSTS_DIR, slug, "en.md");
    if (!fs.existsSync(enPath)) continue;
    const { data } = readPost(slug, "en");
    if (data.draft) continue;
    if (!isLegacyDraftPost(slug, data)) continue;
    const pubKst = data.publishedAt
      ? kstDateString(new Date(data.publishedAt))
      : String(data.date ?? "").slice(0, 10);
    if (pubKst === dateKst) count++;
  }
  return count;
}

export function countDrafts() {
  return listDrafts().length;
}

/** Count live (non-draft) posts whose KST publish day matches `dateKst`. */
export function countPublishedOnKstDate(dateKst = kstDateString()) {
  let count = 0;
  for (const slug of listSlugDirs()) {
    const enPath = path.join(POSTS_DIR, slug, "en.md");
    if (!fs.existsSync(enPath)) continue;
    const { data } = readPost(slug, "en");
    if (data.draft) continue;
    const pubKst = data.publishedAt
      ? kstDateString(new Date(data.publishedAt))
      : String(data.date ?? "").slice(0, 10);
    if (pubKst === dateKst) count++;
  }
  return count;
}

/**
 * True when draft has an explicit deferral (`publishAfter` / `scheduledPublishDate`).
 * Plain frontmatter `date` on drafts is display-only — publish overwrites it at go-live.
 */
export function isDraftDeferred(slug) {
  if (isNeverPublishSlug(slug)) return true;
  const { data } = readPost(slug, "en");
  if (!data.draft) return false;
  // Admin-only / Selahim stubs — never enter the publish queue.
  if (data.automationBuffer === false) return true;
  if (data.tags?.includes?.("internal")) return true;
  const deferred = data.publishAfter ?? data.scheduledPublishDate ?? null;
  if (!deferred) return false;
  const scheduled = String(deferred).slice(0, 10);
  const today = kstDateString();
  return Boolean(scheduled && scheduled > today);
}

/** @deprecated Use isDraftDeferred — kept for imports during transition */
export function isDraftScheduledForFuture(slug) {
  return isDraftDeferred(slug);
}

/** Drafts eligible for the next publish slot (not explicitly deferred). */
export function countPublishableDrafts(drafts = listDrafts()) {
  return drafts.filter((d) => !isDraftDeferred(d.slug)).length;
}

export function pickDraftForPublish(drafts, state = loadState()) {
  const history = getPublishTopicHistory(state);
  const roadmapPhase = getRoadmapPhase(getTopicFormatCoverage());

  for (const draft of drafts) {
    if (isNeverPublishSlug(draft.slug)) continue;
    const { data } = readPost(draft.slug, "en");
    const topic = inferPostTopic(draft.slug, data);
    const topicDef =
      PRODUCT_TOPICS.find((t) => t.id === topic.id) ?? {
        id: topic.id,
        category: topic.category,
        topicCluster: topic.cluster,
      };

    const violation = wouldViolateTopicDiversity(
      {
        id: topic.id,
        category: topic.category,
        topicCluster: topicDef.topicCluster ?? topic.cluster,
      },
      history,
    );
    const taxViolation = wouldViolateTaxonomyGroupSpread(topicDef, roadmapPhase);

    if (!violation.blocked && !taxViolation.blocked) {
      if (draft.slug !== drafts[0]?.slug) {
        console.log(
          `Publish queue: skipped earlier draft(s) — picked ${draft.slug} to avoid topic clustering (${topic.cluster ?? topic.id}).`,
        );
      }
      return draft;
    }
  }

  return null;
}

/** Publish-slot eligibility (includes topic diversity / taxonomy spread). */
export function getDraftPublishEligibility(slug, state = loadState()) {
  if (isNeverPublishSlug(slug)) {
    return { eligible: false, blockers: ["never-publish (admin/internal)"] };
  }
  if (isDraftDeferred(slug)) {
    return { eligible: false, blockers: ["deferred until publishAfter"] };
  }

  const issues = validatePostFiles(slug, {
    phase: "publish",
    state,
    applyRepair: false,
  });
  return { eligible: issues.length === 0, blockers: issues };
}

export function countPublishEligibleDrafts(drafts = listDrafts(), state = loadState()) {
  return drafts.filter((d) => getDraftPublishEligibility(d.slug, state).eligible).length;
}

/** True when every non-deferred draft fails publish-phase gates (diversity or integrity). */
export function allDraftsPublishBlocked(drafts = listDrafts(), state = loadState()) {
  const active = drafts.filter((d) => !isDraftDeferred(d.slug));
  if (active.length === 0) return false;
  return countPublishEligibleDrafts(active, state) === 0;
}

/**
 * Run publish integrity gate. Returns blocking issue messages (empty = pass).
 * @param {string} slug
 * @param {{ phase?: 'draft'|'publish', state?: object, applyRepair?: boolean, strictV2?: boolean }} [options]
 */
export function validatePostFiles(slug, options = {}) {
  const root = process.cwd();
  const phase = options.phase ?? "publish";
  const state =
    options.state ?? (phase === "publish" ? loadState() : null);
  const applyRepair = options.applyRepair !== false;

  const result = runPublishIntegrityGate(root, slug, {
    phase,
    state,
    applyRepair,
    skipGeminiReview: options.skipGeminiReview === true,
    strictV2: options.strictV2 === true,
  });

  return integrityIssuesFlat(result);
}

/**
 * Draft buffer gate — same checks as publish (FAQ, description, cover, profile)
 * without topic-diversity / format-streak blocks reserved for live publish.
 */
export function validateDraftPublishReady(slug, options = {}) {
  return validatePostFiles(slug, {
    phase: "draft",
    applyRepair: options.applyRepair !== false,
  });
}

/** Throws when a draft would fail the next publish integrity gate. */
export function assertDraftPublishReady(slug, options = {}) {
  const issues = validateDraftPublishReady(slug, options);
  if (issues.length > 0) {
    throw new Error(
      `Draft "${slug}" is not publish-ready:\n${issues.map((i) => `  • ${i}`).join("\n")}`,
    );
  }
}

/** Publish-slot blockers (topic diversity, taxonomy spread, strict integrity). */
export function validateDraftPublishEligible(slug, options = {}) {
  const state = options.state ?? loadState();
  return getDraftPublishEligibility(slug, state).blockers;
}
