#!/usr/bin/env node
/**
 * Collect per-post performance (GA4 page views + affiliate_click events, and
 * GSC search impressions/clicks/queries when GSC_SITE_URL is set) and write the
 * feedback snapshot consumed by the admin dashboard and the writing module
 * (topic picker / prompts / CTA guidance).
 *
 * Outputs (data/automation/):
 *   post-performance.json      v2 snapshot (GA4 + GSC + indexing + cohorts)
 *   performance-feedback.md    prompt section
 *   post-cohorts.json          V1/V2 cohort ledger
 *   performance-learning.json  signals · improvement candidates · mode
 *
 * Usage:
 *   node scripts/automation/post-performance.mjs           # collect + write
 *   node scripts/automation/post-performance.mjs --dry-run # print, no write
 *
 * Env: GA4_PROPERTY_ID, GOOGLE_SERVICE_ACCOUNT_JSON (Actions Secrets / .env),
 *      GSC_SITE_URL (optional GitHub variable — unset ⇒ gsc.connected:false).
 */

import crypto from "crypto";
import fs from "fs";
import path from "path";
import { pathToFileURL } from "url";
import matter from "gray-matter";
import { loadEnvFile, logGa4EnvStatus } from "../lib/load-env.mjs";
import { fetchGaPostMetrics } from "../lib/ga-post-metrics.mjs";
import { fetchGscPostMetrics } from "../lib/gsc-post-metrics.mjs";
import {
  buildPostPerformanceSnapshot,
  PERFORMANCE_FEEDBACK_PATH,
  PERFORMANCE_SNAPSHOT_PATH,
} from "../lib/post-performance.mjs";
import {
  buildPostCohorts,
  POST_COHORTS_PATH,
  loadPhase2Classification,
  loadPostCohorts,
  readGitHead,
  readPhase2CommitsFromGit,
} from "../lib/post-cohorts.mjs";
import {
  buildPerformanceLearning,
  PERFORMANCE_LEARNING_PATH,
} from "../lib/performance-learning.mjs";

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
      noindex: primary.noindex === true,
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

function loadSnapshotFile(root) {
  try {
    const file = path.join(root, PERFORMANCE_SNAPSHOT_PATH);
    if (!fs.existsSync(file)) return null;
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * @param {{
 *   root?: string,
 *   dryRun?: boolean,
 *   ga?: Record<string, unknown>,
 *   gsc?: Record<string, unknown>,
 *   classification?: Record<string, unknown>,
 *   phase2Commits?: Record<string, unknown>,
 *   cohorts?: Record<string, unknown>,
 *   now?: Date,
 * }} [options]
 * @returns {Promise<{ ok: boolean, snapshot?: Record<string, unknown>, learning?: Record<string, unknown>, cohorts?: Record<string, unknown>, error?: string }>}
 */
export async function collectPostPerformance(options = {}) {
  const root = options.root ?? process.cwd();
  const dryRun = options.dryRun === true;
  const now = options.now ?? new Date();

  const posts = readPostDescriptors(root);
  const classification =
    options.classification ?? loadPhase2Classification(root);

  let cohorts = options.cohorts ?? null;
  let cohortsPreserved = false;
  if (!cohorts) {
    const phase2Commits =
      options.phase2Commits !== undefined
        ? options.phase2Commits
        : readPhase2CommitsFromGit(root);
    if (phase2Commits === null) {
      // Shallow checkout / no git history: keep the previously committed ledger.
      const previousCohorts = loadPostCohorts(root);
      if (previousCohorts) {
        cohorts = previousCohorts;
        cohortsPreserved = true;
      } else {
        cohorts = buildPostCohorts({ posts, classification, phase2Commits: {}, now });
      }
    } else {
      cohorts = buildPostCohorts({
        posts,
        classification,
        phase2Commits,
        gitHead: readGitHead(root),
        now,
      });
    }
  }

  const previous = loadSnapshotFile(root);
  const ga = options.ga ?? (await fetchGaPostMetrics({ now }));
  const gsc = options.gsc ?? (await fetchGscPostMetrics({ now }));
  const snapshot = buildPostPerformanceSnapshot({
    ga,
    posts,
    gsc,
    cohorts,
    previous,
    now,
    source: gsc?.connected ? "ga4-live+gsc" : "ga4-live",
  });

  if (!snapshot.connected) {
    return {
      ok: false,
      snapshot,
      error: snapshot.error ?? "GA4 not connected",
    };
  }

  const snapshotJson = `${JSON.stringify(snapshot, null, 2)}\n`;
  const snapshotSha256 = crypto
    .createHash("sha256")
    .update(snapshotJson)
    .digest("hex");
  const learning = buildPerformanceLearning({
    snapshot,
    snapshotSha256,
    now,
  });

  if (!dryRun) {
    fs.mkdirSync(path.join(root, "data", "automation"), { recursive: true });
    if (!cohortsPreserved) {
      fs.writeFileSync(
        path.join(root, POST_COHORTS_PATH),
        `${JSON.stringify(cohorts, null, 2)}\n`,
        "utf8",
      );
    }
    fs.writeFileSync(path.join(root, PERFORMANCE_SNAPSHOT_PATH), snapshotJson, "utf8");
    fs.writeFileSync(
      path.join(root, PERFORMANCE_FEEDBACK_PATH),
      `${snapshot.feedback?.text ?? ""}\n`,
      "utf8",
    );
    fs.writeFileSync(
      path.join(root, PERFORMANCE_LEARNING_PATH),
      `${JSON.stringify(learning, null, 2)}\n`,
      "utf8",
    );
  }
  return { ok: true, snapshot, learning, cohorts };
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
  const learning = result.learning;
  console.log(
    `Post performance ${dryRun ? "(dry-run) " : ""}updated: ${PERFORMANCE_SNAPSHOT_PATH} / ${PERFORMANCE_FEEDBACK_PATH} / ${POST_COHORTS_PATH} / ${PERFORMANCE_LEARNING_PATH}`,
  );
  console.log(
    `GA4 property ${snapshot.propertyIdMasked} — blog views 7d ${snapshot.totals.views7d}, 28d ${snapshot.totals.views28d}; affiliate_click 7d ${snapshot.totals.affiliateClicks7d}, 28d ${snapshot.totals.affiliateClicks28d}`,
  );
  console.log(
    snapshot.gsc?.connected
      ? `GSC ${snapshot.gsc.propertyUri} — impressions 28d ${snapshot.totals.impressions28d}, clicks 28d ${snapshot.totals.clicks28d}`
      : `GSC not connected (${snapshot.gsc?.error ?? "GSC_SITE_URL 미설정"}) — fail-closed, GA4 only`,
  );
  console.log(
    `Cohorts: v1_legacy ${snapshot.cohorts?.v1_legacy?.posts ?? 0} · v2_phase2 ${snapshot.cohorts?.v2_phase2?.posts ?? 0} · v2_new ${snapshot.cohorts?.v2_new?.posts ?? 0} · noindex_hold ${snapshot.cohorts?.noindex_hold?.posts ?? 0}`,
  );
  console.log(
    `Learning mode: ${learning?.mode} — signals high ${learning?.signals?.highPerforming?.length ?? 0}, lowCTR ${learning?.signals?.lowCtrHighImpression?.length ?? 0}, striking ${learning?.signals?.strikingDistance?.length ?? 0}, zeroView ${learning?.signals?.zeroViewReview?.length ?? 0}; candidates ${learning?.improvementCandidates?.length ?? 0} (blocked ${learning?.blockedCandidates?.length ?? 0})`,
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
