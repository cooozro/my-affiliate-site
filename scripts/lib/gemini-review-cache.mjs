/**
 * Gemini pre-publish review cache + sync gate helpers.
 *
 * Cache file: data/automation/gemini-review/<slug>.json
 * The cache key is a SHA-256 hash of both locale editions (title, description,
 * body) plus the reviewer prompt version — any edit makes the cached review stale.
 */

import crypto from "crypto";
import fs from "fs";
import path from "path";
import { readLocalePostFile } from "./post-completion.mjs";

/** Bump when the reviewer prompt/contract changes so old caches go stale. */
export const REVIEW_PROMPT_VERSION = "2026-12-20.1";

export const REVIEW_CACHE_DIR_REL = path.join(
  "data",
  "automation",
  "gemini-review",
);

export function reviewCacheDir(root) {
  return path.join(root, REVIEW_CACHE_DIR_REL);
}

export function reviewCachePath(root, slug) {
  return path.join(reviewCacheDir(root), `${slug}.json`);
}

/**
 * Both editions as reviewed (title/description/body). Returns nulls when a file
 * is missing.
 */
export function buildReviewPayload(root, slug) {
  const pick = (locale) => {
    const file = readLocalePostFile(root, slug, locale);
    if (!file) return null;
    return {
      title: String(file.data.title ?? "").trim(),
      description: String(file.data.description ?? "").trim(),
      body: file.body,
    };
  };
  return { slug, en: pick("en"), ko: pick("ko") };
}

export function computeReviewHash(payload) {
  const canonical = {
    promptVersion: REVIEW_PROMPT_VERSION,
    en: payload?.en
      ? {
          title: payload.en.title,
          description: payload.en.description,
          body: payload.en.body,
        }
      : null,
    ko: payload?.ko
      ? {
          title: payload.ko.title,
          description: payload.ko.description,
          body: payload.ko.body,
        }
      : null,
  };
  return crypto
    .createHash("sha256")
    .update(JSON.stringify(canonical))
    .digest("hex");
}

export function readReviewCache(root, slug) {
  const filePath = reviewCachePath(root, slug);
  if (!fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
}

export function writeReviewCache(root, slug, record) {
  const dir = reviewCacheDir(root);
  fs.mkdirSync(dir, { recursive: true });
  const filePath = reviewCachePath(root, slug);
  fs.writeFileSync(filePath, `${JSON.stringify(record, null, 2)}\n`, "utf8");
  return filePath;
}

/**
 * Synchronous publish gate check — reads the cached review and verifies it
 * matches the current files.
 *
 * @returns {{ ok: boolean, issues: string[], cache: object | null, hash: string | null }}
 */
export function evaluateGeminiReviewGate(root, slug) {
  const payload = buildReviewPayload(root, slug);
  if (!payload.en || !payload.ko) {
    return {
      ok: false,
      issues: [`${slug}: Gemini review not possible — en.md and ko.md must both exist`],
      cache: null,
      hash: null,
    };
  }

  const hash = computeReviewHash(payload);
  const cache = readReviewCache(root, slug);
  if (!cache) {
    return {
      ok: false,
      issues: [
        `${slug}: Gemini review missing — run "node scripts/automation/gemini-review.mjs ${slug}" (publish-slot runs it automatically)`,
      ],
      cache: null,
      hash,
    };
  }

  if (cache.promptVersion !== REVIEW_PROMPT_VERSION) {
    return {
      ok: false,
      issues: [
        `${slug}: Gemini review outdated (prompt ${cache.promptVersion ?? "?"} ≠ ${REVIEW_PROMPT_VERSION}) — re-run gemini-review`,
      ],
      cache,
      hash,
    };
  }

  if (cache.hash !== hash) {
    return {
      ok: false,
      issues: [
        `${slug}: Gemini review stale — en.md/ko.md changed after the last review; re-run gemini-review`,
      ],
      cache,
      hash,
    };
  }

  if (cache.verdict !== "pass") {
    const errorIssues = Array.isArray(cache.issues)
      ? cache.issues.filter((item) => item?.severity === "error")
      : [];
    const detail = errorIssues
      .slice(0, 3)
      .map(
        (item) =>
          `[${item.category ?? "review"}${item.locale ? `/${item.locale}` : ""}] ${item.detail ?? ""}`,
      )
      .join(" | ");
    return {
      ok: false,
      issues: [
        `${slug}: Gemini review failed — ${cache.summary ?? "reviewer rejected the draft"}${detail ? ` — ${detail}` : ""}`,
      ],
      cache,
      hash,
    };
  }

  return { ok: true, issues: [], cache, hash };
}
