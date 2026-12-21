#!/usr/bin/env node
/**
 * Collect per-post GA4 performance (page views + affiliate_click events) and
 * write the feedback snapshot consumed by the admin dashboard and the writing
 * module (topic picker / prompts / CTA guidance).
 *
 * Usage:
 *   node scripts/automation/post-performance.mjs           # collect + write
 *   node scripts/automation/post-performance.mjs --dry-run # print, no write
 *
 * Env: GA4_PROPERTY_ID, GOOGLE_SERVICE_ACCOUNT_JSON (Actions Secrets / .env).
 */

import fs from "fs";
import path from "path";
import { pathToFileURL } from "url";
import matter from "gray-matter";
import { loadEnvFile, logGa4EnvStatus } from "../lib/load-env.mjs";
import { fetchGaPostMetrics } from "../lib/ga-post-metrics.mjs";
import {
  buildPostPerformanceSnapshot,
  PERFORMANCE_FEEDBACK_PATH,
  PERFORMANCE_SNAPSHOT_PATH,
} from "../lib/post-performance.mjs";

export function readPostDescriptors(root = process.cwd()) {
  const postsDir = path.join(root, "content", "posts");
  if (!fs.existsSync(postsDir)) return [];
  const posts = [];

  for (const entry of fs.readdirSync(postsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const slug = entry.name;
    const enPath = path.join(postsDir, slug, "en.md");
    const koPath = path.join(postsDir, slug, "ko.md");
    const hasEn = fs.existsSync(enPath);
    const hasKo = fs.existsSync(koPath);
    if (!hasEn && !hasKo) continue;

    const en = hasEn ? matter(fs.readFileSync(enPath, "utf8")).data : {};
    const ko = hasKo ? matter(fs.readFileSync(koPath, "utf8")).data : {};
    const primary = hasEn ? en : ko;

    posts.push({
      slug,
      title: String(primary.title ?? slug),
      titleKo: String(ko.title ?? en.title ?? slug),
      draft: Boolean(primary.draft),
      date: primary.date ? String(primary.date) : null,
      publishedAt: primary.publishedAt ? String(primary.publishedAt) : null,
      topicId: primary.topicId ? String(primary.topicId) : null,
      topicCluster: primary.topicCluster ? String(primary.topicCluster) : null,
      contentAngle: primary.contentAngle ? String(primary.contentAngle) : null,
      category: primary.category ? String(primary.category) : null,
      contentProfile: primary.contentProfile ? String(primary.contentProfile) : null,
      tags: Array.isArray(primary.tags) ? primary.tags.map(String) : [],
      liveData: Boolean(primary.liveData),
      legacyDraft: primary.legacyDraft === true,
      automationBuffer: primary.automationBuffer,
      hasEn,
      hasKo,
      manualOrigin: primary.manualOrigin === true || primary.writingProvider === "manual",
    });
  }
  return posts;
}

/**
 * @param {{ root?: string, dryRun?: boolean, ga?: Record<string, unknown> }} [options]
 * @returns {Promise<{ ok: boolean, snapshot?: Record<string, unknown>, error?: string }>}
 */
export async function collectPostPerformance(options = {}) {
  const root = options.root ?? process.cwd();
  const dryRun = options.dryRun === true;

  const posts = readPostDescriptors(root);
  const ga = options.ga ?? (await fetchGaPostMetrics());
  const snapshot = buildPostPerformanceSnapshot({
    ga,
    posts,
    source: "ga4-live",
  });

  if (!snapshot.connected) {
    return {
      ok: false,
      snapshot,
      error: snapshot.error ?? "GA4 not connected",
    };
  }

  const snapshotPath = path.join(root, PERFORMANCE_SNAPSHOT_PATH);
  const feedbackPath = path.join(root, PERFORMANCE_FEEDBACK_PATH);
  if (!dryRun) {
    fs.mkdirSync(path.dirname(snapshotPath), { recursive: true });
    fs.writeFileSync(snapshotPath, `${JSON.stringify(snapshot, null, 2)}\n`, "utf8");
    fs.writeFileSync(
      feedbackPath,
      `${snapshot.feedback?.text ?? ""}\n`,
      "utf8",
    );
  }
  return { ok: true, snapshot };
}

async function main() {
  const root = process.cwd();
  loadEnvFile(root);
  logGa4EnvStatus();
  const dryRun = process.argv.includes("--dry-run");

  const result = await collectPostPerformance({ root, dryRun });
  if (!result.ok || !result.snapshot) {
    console.error(
      `Post performance collection failed: ${result.error ?? "GA4 not connected"} — keeping previous snapshot.`,
    );
    process.exitCode = 1;
    return;
  }

  const snapshot = result.snapshot;
  console.log(
    `Post performance ${dryRun ? "(dry-run) " : ""}updated: ${PERFORMANCE_SNAPSHOT_PATH} / ${PERFORMANCE_FEEDBACK_PATH}`,
  );
  console.log(
    `GA4 property ${snapshot.propertyIdMasked} — blog views 7d ${snapshot.totals.views7d}, 28d ${snapshot.totals.views28d}; affiliate_click 7d ${snapshot.totals.affiliateClicks7d}, 28d ${snapshot.totals.affiliateClicks28d}`,
  );
  console.log(
    `Posts measured: ${Object.keys(snapshot.posts).length}; top: ${snapshot.topPosts
      .filter((p) => p.views28d > 0 || p.views7d > 0)
      .slice(0, 3)
      .map((p) => `${p.slug}(${p.views7d}/${p.views28d})`)
      .join(", ") || "(none)"}`,
  );
  if (snapshot.affiliateEventError) {
    console.warn(`affiliate_click report warning: ${snapshot.affiliateEventError}`);
  }
}

const invokedDirectly =
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (invokedDirectly) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
