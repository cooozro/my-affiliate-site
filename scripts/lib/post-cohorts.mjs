/**
 * Post cohort ledger (Phase 2 V2 rewrite vs V1 legacy vs new V2 vs noindex hold).
 *
 * Cohorts are derived deterministically from three inputs:
 *  1. data/automation/phase2-classification.json (113 slugs → { bucket, batch })
 *  2. git history of content/posts (Phase 2 batch-XX / C 버킷 commits)
 *  3. post frontmatter (noindex, draft, publishedAt, contentProfile, topicId …)
 *
 * The ledger is written to data/automation/post-cohorts.json by
 * scripts/automation/post-performance.mjs. On a shallow checkout without git
 * history the previously committed ledger is preserved as-is.
 */

import fs from "fs";
import path from "path";
import { execFileSync } from "child_process";

export const POST_COHORTS_PATH = "data/automation/post-cohorts.json";
export const PHASE2_CLASSIFICATION_PATH = "data/automation/phase2-classification.json";
export const COHORTS_SCHEMA = "aipick.post-cohorts/1";
export const CLASSIFICATION_SCHEMA = "aipick.phase2-classification/1";

export const COHORTS = Object.freeze({
  V1_LEGACY: "v1_legacy",
  V2_PHASE2: "v2_phase2",
  V2_NEW: "v2_new",
  NOINDEX_HOLD: "noindex_hold",
});

/** First published post under the V2 approval contract counts as v2_new. */
export const V2_NEW_SINCE = "2026-12-24T12:00:00Z";

/** `fix(content): Phase 2 batch-01 — V2 개편` / `fix(content): Phase 2 C 버킷 …` */
export const PHASE2_COMMIT_PATTERN = /^fix\(content\): Phase 2 (batch-\d+|C 버킷)/;
export const PHASE2_BATCH_PATTERN = /^fix\(content\): Phase 2 (batch-\d+)/;

function isoOrNull(value) {
  if (!value) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

/** Accept either our compact file (`{slugs}`) or the raw manifest (`{articles}`). */
export function normalizeClassification(input) {
  const out = {};
  if (!input || typeof input !== "object") return out;
  if (input.slugs && typeof input.slugs === "object") {
    for (const [slug, entry] of Object.entries(input.slugs)) {
      if (!slug || !entry) continue;
      out[slug] = {
        bucket: entry.bucket ?? entry.class ?? null,
        batch: entry.batch ?? null,
      };
    }
    return out;
  }
  if (Array.isArray(input.articles)) {
    for (const article of input.articles) {
      if (!article?.slug) continue;
      out[article.slug] = {
        bucket: article.class ?? article.bucket ?? null,
        batch: article.batch ?? null,
      };
    }
    return out;
  }
  // Already-normalized map: { slug: { bucket, batch } }
  for (const [slug, entry] of Object.entries(input)) {
    if (!slug || !entry || typeof entry !== "object") continue;
    if (!("bucket" in entry) && !("class" in entry)) continue;
    out[slug] = {
      bucket: entry.bucket ?? entry.class ?? null,
      batch: entry.batch ?? null,
    };
  }
  return out;
}

export function loadPhase2Classification(root = process.cwd()) {
  try {
    const file = path.join(root, PHASE2_CLASSIFICATION_PATH);
    if (!fs.existsSync(file)) return {};
    return normalizeClassification(JSON.parse(fs.readFileSync(file, "utf8")));
  } catch {
    return {};
  }
}

/**
 * Parse `git log --date=iso-strict --pretty=format:@@%H%x09%cI%x09%s --name-only -- content/posts`
 * into the most recent Phase 2 commit per slug (first hit in log order wins).
 *
 * @returns {Record<string, {commit: string, committedAt: string, subject: string, batch: string|null, kind: "batch"|"c-bucket"}>}
 */
export function parsePhase2Commits(logText) {
  const out = {};
  if (!logText) return out;
  let current = null;
  for (const rawLine of String(logText).split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith("@@")) {
      const [hash, committedAt, ...subjectParts] = line.slice(2).split("\t");
      const subject = subjectParts.join("\t");
      if (!hash || !PHASE2_COMMIT_PATTERN.test(subject)) {
        current = null;
        continue;
      }
      const batchMatch = subject.match(PHASE2_BATCH_PATTERN);
      current = {
        commit: hash.slice(0, 7),
        commitFull: hash,
        committedAt: isoOrNull(committedAt) ?? committedAt ?? null,
        subject,
        batch: batchMatch ? batchMatch[1] : null,
        kind: batchMatch ? "batch" : "c-bucket",
      };
      continue;
    }
    if (!current) continue;
    const match = line.match(/^content\/posts\/([^/]+)\//);
    if (!match) continue;
    const slug = match[1];
    // git log is newest-first: keep the first (latest) Phase 2 commit per slug.
    if (!out[slug]) out[slug] = current;
  }
  return out;
}

/** Run git log over content/posts. Returns null when git history is unavailable. */
export function readPhase2CommitsFromGit(root = process.cwd()) {
  try {
    const text = execFileSync(
      "git",
      [
        "log",
        "--date=iso-strict",
        "--pretty=format:@@%H%x09%cI%x09%s",
        "--name-only",
        "--",
        "content/posts",
      ],
      { cwd: root, encoding: "utf8", maxBuffer: 32 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] },
    );
    return parsePhase2Commits(text);
  } catch {
    return null;
  }
}

export function readGitHead(root = process.cwd()) {
  try {
    return execFileSync("git", ["rev-parse", "--short", "HEAD"], {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return null;
  }
}

export function loadPostCohorts(root = process.cwd()) {
  try {
    const file = path.join(root, POST_COHORTS_PATH);
    if (!fs.existsSync(file)) return null;
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Deterministically compute the cohort descriptor for one post.
 */
export function computePostCohort(post, context = {}) {
  const classification = context.classification ?? {};
  const phase2Commits = context.phase2Commits ?? {};
  const v2NewSince = context.v2NewSince ?? V2_NEW_SINCE;

  const cls = classification[post.slug] ?? null;
  const phase2Bucket = cls?.bucket ?? null;
  const batch = cls?.batch ?? null;
  const noindex = post.noindex === true;
  const draft = post.draft === true;
  const publishedAt = isoOrNull(post.publishedAt ?? post.date ?? null);
  const phase2Commit = phase2Commits[post.slug] ?? null;

  let cohort = COHORTS.V1_LEGACY;
  let rewrittenAt = null;
  let rewriteCommit = null;
  let effectiveBatch = batch;

  if (phase2Bucket === "C" || noindex) {
    cohort = COHORTS.NOINDEX_HOLD;
  } else if (phase2Commit && phase2Commit.kind === "batch") {
    cohort = COHORTS.V2_PHASE2;
    rewrittenAt = phase2Commit.committedAt ?? null;
    rewriteCommit = phase2Commit.commit ?? null;
    effectiveBatch = batch ?? phase2Commit.batch ?? null;
  } else if (publishedAt && Date.parse(publishedAt) >= Date.parse(v2NewSince)) {
    cohort = COHORTS.V2_NEW;
  }

  const indexable = !draft && !noindex && cohort !== COHORTS.NOINDEX_HOLD;

  return {
    cohort,
    phase2Bucket,
    batch: effectiveBatch,
    rewrittenAt,
    rewriteCommit,
    contentProfile: post.contentProfile ?? "unknown",
    topicId: post.topicId ?? null,
    topicCluster: post.topicCluster ?? null,
    indexable,
    noindex,
    draft,
    firstPublishedAt: publishedAt,
  };
}

/**
 * Pure builder: same inputs → byte-identical ledger.
 *
 * @param {{
 *   posts: Array<Record<string, unknown>>,
 *   classification?: Record<string, {bucket: string|null, batch: string|null}> | { articles?: Array<Record<string, unknown>> },
 *   phase2Commits?: Record<string, Record<string, unknown>>,
 *   now?: Date,
 *   gitHead?: string | null,
 *   v2NewSince?: string,
 * }} input
 */
export function buildPostCohorts(input) {
  const now = input.now ?? new Date();
  const classification = normalizeClassification(input.classification);
  const phase2Commits = input.phase2Commits ?? {};
  const v2NewSince = input.v2NewSince ?? V2_NEW_SINCE;

  const posts = {};
  const summary = {
    total: 0,
    v1_legacy: 0,
    v2_phase2: 0,
    v2_new: 0,
    noindex_hold: 0,
    indexable: 0,
  };

  const sorted = [...(input.posts ?? [])].sort((a, b) =>
    String(a.slug).localeCompare(String(b.slug)),
  );
  for (const post of sorted) {
    if (!post?.slug) continue;
    const entry = computePostCohort(post, { classification, phase2Commits, v2NewSince });
    posts[post.slug] = entry;
    summary.total += 1;
    summary[entry.cohort] += 1;
    if (entry.indexable) summary.indexable += 1;
  }

  return {
    schema: COHORTS_SCHEMA,
    generatedAt: now.toISOString(),
    source: {
      manifest: PHASE2_CLASSIFICATION_PATH,
      gitHead: input.gitHead ?? null,
    },
    rules: {
      v2Phase2CommitPattern: PHASE2_COMMIT_PATTERN.source,
      v2NewSince,
    },
    summary,
    posts,
  };
}
