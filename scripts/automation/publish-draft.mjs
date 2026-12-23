import { distributePublishedPost } from "./distributor.mjs";
import {
  countPublishedLegacyOnKstDate,
  countPublishedOnKstDate,
  countPublishableDrafts,
  countPublishEligibleDrafts,
  hasRemainingLegacyDrafts,
  isDraftDeferred,
  isNeverPublishSlug,
  listDrafts,
  pickDraftForPublish,
  readPost,
  validatePostFiles,
  writePost,
} from "./posts-fs.mjs";
import { maintainDraftBuffer } from "./generate-draft.mjs";
import {
  queueCursorDraftReplenish,
  ensureDraftReplenishQueued,
  ensurePublishableDraftBuffer,
} from "./cursor-draft-request.mjs";
import { inferPostTopic } from "../lib/infer-post-topic.mjs";
import {
  logAutomationHealthResult,
  runAutomationHealthCheck,
} from "../lib/automation-health.mjs";
import { runDailyContentAuditIfDue } from "../lib/daily-content-audit-runner.mjs";
import { recordTopicPick } from "../lib/topic-diversity.mjs";
import {
  ensureNextPublishAt,
  formatKst,
  getDailyPublishCap,
  getPublishReadyAt,
  isAipickPublishCalendarDay,
  MAX_LEGACY_PUBLISH_PER_DAY,
  MAX_PUBLISH_PER_DAY,
  MIN_PUBLISH_GAP_MINUTES,
  reconcileOverduePublishSlot,
  reconcilePublishSchedule,
  reconcilePublishSlotWithGap,
  reconcileStaleCatchUpSlot,
  resolveEffectiveDailyCap,
  scheduleNextPublishAfterSuccess,
  TARGET_DRAFT_COUNT,
} from "../lib/publish-schedule.mjs";
import {
  kstDateString,
  loadState,
  resetDailyCounters,
  saveState,
} from "./state.mjs";
import { buildPublishedFrontmatter } from "../lib/publish-frontmatter.mjs";
import { isSchedulerPaused } from "../lib/scheduler-control.mjs";
import { ensureGeminiReview, ensureQueuedDraftReviews } from "./gemini-review.mjs";
import {
  affiliateKeyStatus,
  enrichPostWithAffiliateProducts,
} from "../lib/affiliate-products.mjs";

const SITE_URL = process.env.NEXT_PUBLIC_SITE_URL ?? "https://www.aipick.shop";

/**
 * Refresh `state.dailyPublishCap` from today's quota and return the snapshot:
 * 4 new posts/day + 1 legacy draft/day while unpublished `legacyDraft: true`
 * drafts remain (and one is actually queued or already published today).
 */
export function refreshPublishQuota(state, drafts = listDrafts()) {
  const todayKst = kstDateString();
  const legacyRemaining = hasRemainingLegacyDrafts();
  const legacyInQueue = drafts.some((d) => d.legacyDraft);
  const legacyToday = countPublishedLegacyOnKstDate(todayKst);
  const publishedToday = countPublishedOnKstDate(todayKst);
  const newToday = Math.max(0, publishedToday - legacyToday);
  const dailyCap = resolveEffectiveDailyCap({
    legacyRemaining,
    legacyInQueue,
    legacyToday,
  });
  state.dailyPublishCap = dailyCap;
  return {
    todayKst,
    legacyRemaining,
    legacyInQueue,
    legacyToday,
    publishedToday,
    newToday,
    dailyCap,
    newQuotaLeft: Math.max(0, MAX_PUBLISH_PER_DAY - newToday),
    legacyQuotaLeft:
      legacyRemaining && legacyToday < MAX_LEGACY_PUBLISH_PER_DAY
        ? Math.max(0, MAX_LEGACY_PUBLISH_PER_DAY - legacyToday)
        : 0,
  };
}

function canPublishNow(state, force = false) {
  resetDailyCounters(state);
  if (reconcilePublishSchedule(state) || reconcileOverduePublishSlot(state) || reconcileStaleCatchUpSlot(state) || reconcilePublishSlotWithGap(state)) {
    saveState(state);
  }
  ensureNextPublishAt(state);

  if (force) return true;

  if (!isAipickPublishCalendarDay()) {
    console.log("Publish skipped: not a publish day");
    return false;
  }

  const cap = getDailyPublishCap(state);
  const actualToday = countPublishedOnKstDate();
  const legacyToday = countPublishedLegacyOnKstDate();
  const newToday = Math.max(0, actualToday - legacyToday);
  if (actualToday >= cap) {
    state.publishCountToday = actualToday;
    console.log(
      `Daily publish limit reached (${actualToday} live post(s) today KST — new ${newToday}/${MAX_PUBLISH_PER_DAY}, legacy ${legacyToday}/${MAX_LEGACY_PUBLISH_PER_DAY}, cap ${cap})`,
    );
    return false;
  }
  state.publishCountToday = Math.max(state.publishCountToday ?? 0, actualToday);

  if (state.publishCountToday >= cap) {
    console.log(`Daily publish limit reached (${cap}/day KST)`);
    return false;
  }

  const now = Date.now();
  const readyAt = getPublishReadyAt(state).getTime();
  if (now < readyAt) {
    const waitMin = Math.ceil((readyAt - now) / 60_000);
    const gapAt = state.lastPublishAt
      ? new Date(state.lastPublishAt).getTime() +
        MIN_PUBLISH_GAP_MINUTES * 60 * 1000
      : 0;
    const slotPast =
      state.nextPublishAt && new Date(state.nextPublishAt).getTime() <= now;
    const gapWaiting = gapAt > now && slotPast;
    console.log(
      gapWaiting
        ? `Publish skipped: slot due but ${MIN_PUBLISH_GAP_MINUTES}min gap after last publish (~${waitMin}min left, KST ${formatKst(new Date(readyAt).toISOString())})`
        : `Publish skipped: next slot in ${waitMin}min (KST ${formatKst(new Date(readyAt).toISOString())})`,
    );
    return false;
  }

  const nextAt = new Date(state.nextPublishAt).getTime();
  const overdueMin = Math.floor((now - Math.min(nextAt, readyAt)) / 60_000);
  if (overdueMin >= 1) {
    console.log(
      `Catch-up publish: ready ${overdueMin}min after scheduled slot (KST ${formatKst(state.nextPublishAt)}).`,
    );
  }

  return true;
}

function publishSlug(slug) {
  if (isNeverPublishSlug(slug)) {
    throw new Error(
      `Refusing to publish never-publish slug: ${slug} (admin/internal only)`,
    );
  }
  // date = KST calendar day, timestamps = real UTC instants.
  const publishDate = kstDateString();
  const updatedAt = new Date().toISOString();

  for (const locale of ["en", "ko"]) {
    const { data, content } = readPost(slug, locale);
    const next = buildPublishedFrontmatter(data, locale, {
      publishDate,
      updatedAt,
    });
    writePost(slug, locale, next, content);
  }
}

function isCandidateAllowedByQuota(draft, quota) {
  if (draft.legacyDraft) return quota.legacyQuotaLeft > 0;
  return quota.newQuotaLeft > 0;
}

/**
 * Replenish queueing is best-effort: a topic-pool failure here (e.g. no
 * pickable topic in the current roadmap phase) must not abort the publish loop.
 */
async function safeEnsurePublishableDraftBuffer() {
  try {
    return await ensurePublishableDraftBuffer();
  } catch (error) {
    console.warn(
      `Publish buffer check skipped (non-fatal): ${error instanceof Error ? error.message : String(error)}`,
    );
    return false;
  }
}

export async function publishOneDraft(options = {}) {
  const { force = false } = options;
  const state = loadState();
  if (!force && isSchedulerPaused(state)) {
    console.log(
      "Publish skipped: scheduler paused (set schedulerPaused=false in state.json or Selahim resume)",
    );
    return null;
  }
  const stateBefore = JSON.stringify(state);
  const drafts = listDrafts();
  const quota = refreshPublishQuota(state, drafts);

  try {
    const health = runAutomationHealthCheck({ state, drafts });
    logAutomationHealthResult(health);
    if (health.stateChanged) {
      saveState(state);
    }
  } catch (error) {
    console.error(`Automation health check failed (non-fatal): ${error.message}`);
  }

  // Inject verified Coupang Partners / AliExpress product listings BEFORE the
  // Gemini pre-review so its content hash covers the final body. No-op when
  // partner keys are absent or a draft already has affiliate links.
  if (affiliateKeyStatus().any && drafts.length > 0) {
    for (const draft of drafts) {
      try {
        const enriched = await enrichPostWithAffiliateProducts(draft.slug, {
          rootDir: process.cwd(),
        });
        if (enriched.status === "enriched") {
          const counts = Object.entries(enriched.locales ?? {})
            .map(([locale, r]) => `${locale}:${r.count}`)
            .join(", ");
          console.log(`Affiliate products injected: ${draft.slug} (${counts})`);
        }
      } catch (error) {
        console.warn(
          `Affiliate enrichment failed for ${draft.slug} (non-fatal): ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
  }

  // Pre-review every queued draft (real Gemini call, hash-cached) so the
  // publish gate never has to wait on a first-time review at slot time and
  // drafts show a real verdict instead of "Gemini review missing".
  // Fresh caches cost no API calls; failures are non-fatal here.
  if (drafts.length > 0) {
    try {
      const preReview = await ensureQueuedDraftReviews(process.cwd(), { drafts });
      if (preReview.reviewed > 0 || preReview.failed > 0) {
        console.log(
          `Gemini pre-review: ${preReview.total} queued draft(s) — ${preReview.passed} pass, ${preReview.failed} fail (${preReview.reviewed} reviewed, ${preReview.cached} cached)`,
        );
      }
    } catch (error) {
      console.warn(
        `Gemini pre-review skipped (non-fatal): ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  await ensureDraftReplenishQueued(null);
  await safeEnsurePublishableDraftBuffer();

  if (!canPublishNow(state, force)) {
    if (JSON.stringify(state) !== stateBefore) {
      saveState(state);
    }
    runDailyContentAuditIfDue(process.cwd(), { state });
    return null;
  }

  const publishOnly = process.env.AUTOMATION_MODE === "publish-only";

  if (drafts.length === 0) {
    console.log(
      publishOnly
        ? `No drafts to publish (${drafts.length}/${TARGET_DRAFT_COUNT}). Write drafts in Cursor (draft: true) and push to main.`
        : "No drafts to publish — running buffer maintenance",
    );
    if (!publishOnly) {
      await maintainDraftBuffer();
    }
    saveState(state);
    return null;
  }

  const tried = new Set();
  let slug = null;
  let deferredSkipped = 0;
  let integritySkipped = 0;
  let geminiSkipped = 0;
  let diversitySkipped = 0;
  let quotaSkipped = 0;

  while (!slug) {
    const candidates = drafts.filter(
      (d) =>
        !tried.has(d.slug) &&
        !isNeverPublishSlug(d.slug) &&
        isCandidateAllowedByQuota(d, quota),
    );
    if (candidates.length === 0) {
      quotaSkipped = drafts.filter(
        (d) =>
          !tried.has(d.slug) &&
          !isNeverPublishSlug(d.slug) &&
          !isCandidateAllowedByQuota(d, quota),
      ).length;
      if (quotaSkipped > 0) {
        console.log(
          `Publish skipped: today's quota is used up for those drafts (new ${quota.newToday}/${MAX_PUBLISH_PER_DAY}, legacy ${quota.legacyToday}/${MAX_LEGACY_PUBLISH_PER_DAY}).`,
        );
      }
      break;
    }

    const picked = pickDraftForPublish(candidates, state);
    if (!picked) {
      diversitySkipped = candidates.filter((d) => !isDraftDeferred(d.slug)).length;
      console.log(
        `Publish skipped: every queued draft violates topic diversity (max 2 consecutive same topic/category/cluster).`,
      );
      break;
    }

    tried.add(picked.slug);

    if (isDraftDeferred(picked.slug)) {
      const { data } = readPost(picked.slug, "en");
      const deferField = data.publishAfter ?? data.scheduledPublishDate;
      console.log(
        `Publish skipped: ${picked.slug} deferred until ${String(deferField).slice(0, 10)} (publishAfter)`,
      );
      deferredSkipped += 1;
      continue;
    }

    // Pass 1 — auto-repair + policy/integrity/stub gates (Gemini review runs next).
    let issues = validatePostFiles(picked.slug, {
      phase: "publish",
      state,
      applyRepair: true,
      skipGeminiReview: true,
    });

    if (issues.length > 0) {
      integritySkipped += 1;
      console.error(
        `Integrity gate blocked ${picked.slug} — trying next draft (${issues.length} issue(s)):`,
      );
      for (const issue of issues) {
        console.error(`  - ${issue}`);
      }
      continue;
    }

    // Pass 2 — Gemini pre-publish review (hash-cached in data/automation/gemini-review).
    let review;
    try {
      review = await ensureGeminiReview(process.cwd(), picked.slug);
    } catch (error) {
      review = {
        ok: false,
        verdict: "error",
        summary: error instanceof Error ? error.message : String(error),
      };
    }

    if (!review.ok) {
      geminiSkipped += 1;
      console.error(
        `Gemini review gate blocked ${picked.slug} — trying next draft (verdict: ${review.verdict ?? "error"}${review.cached ? ", cached" : ""}):`,
      );
      if (review.summary) console.error(`  summary: ${review.summary}`);
      for (const issue of (review.issues ?? []).slice(0, 6)) {
        console.error(
          `  - [${issue.severity ?? "?"}/${issue.category ?? "?"}/${issue.locale ?? "?"}] ${issue.detail ?? JSON.stringify(issue)}`,
        );
      }
      if (review.error) console.error(`  error: ${review.error}`);
      continue;
    }

    // Pass 3 — final strict verify (no repairs) with the Gemini review gate on.
    issues = validatePostFiles(picked.slug, {
      phase: "publish",
      state,
      applyRepair: false,
    });

    if (issues.length > 0) {
      integritySkipped += 1;
      console.error(
        `Integrity gate blocked ${picked.slug} — trying next draft (${issues.length} issue(s)):`,
      );
      for (const issue of issues) {
        console.error(`  - ${issue}`);
      }
      continue;
    }

    slug = picked.slug;
  }

  if (!slug) {
    const publishable = countPublishableDrafts(drafts);
    const publishEligible = countPublishEligibleDrafts(drafts, state);
    let reason = "integrity-gate";
    let detail =
      `${tried.size} draft(s) failed checks — fix drafts or wait for replenish.`;

    if (diversitySkipped > 0 && integritySkipped === 0 && geminiSkipped === 0) {
      reason = "topic-diversity";
      detail = `${diversitySkipped} draft(s) blocked by topic diversity — product-topic replenish required.`;
      await safeEnsurePublishableDraftBuffer();
    } else if (geminiSkipped > 0 && integritySkipped === 0) {
      reason = "gemini-review";
      detail = `${geminiSkipped} draft(s) blocked by the Gemini review gate (fix issues or check GEMINI_API_KEY / GEMINI_FALLBACK_API_KEY).`;
    } else if (deferredSkipped > 0 && integritySkipped === 0 && geminiSkipped === 0 && deferredSkipped === tried.size) {
      reason = "all-deferred";
      detail = `${deferredSkipped} draft(s) have publishAfter in the future — none eligible today.`;
    } else if (quotaSkipped > 0 && integritySkipped === 0 && geminiSkipped === 0 && deferredSkipped === 0) {
      reason = "daily-quota";
      detail = `${quotaSkipped} draft(s) are outside today's category quota (new ${quota.newToday}/${MAX_PUBLISH_PER_DAY}, legacy ${quota.legacyToday}/${MAX_LEGACY_PUBLISH_PER_DAY}).`;
    } else if (publishEligible === 0 && drafts.length > 0 && deferredSkipped === 0 && geminiSkipped === 0) {
      reason = "no-publish-eligible-drafts";
      detail = `${drafts.length} draft(s) in buffer but none pass publish slot gates.`;
      await safeEnsurePublishableDraftBuffer();
    } else if (integritySkipped > 0) {
      detail = `${integritySkipped} draft(s) failed integrity gate.`;
    } else if (quotaSkipped > 0) {
      reason = "daily-quota";
      detail = `${quotaSkipped} draft(s) are outside today's category quota.`;
    }

    console.log(`Publish skipped: ${detail}`);
    state.lastPublishSkipReason = {
      at: new Date().toISOString(),
      reason,
      triedSlugs: [...tried],
      deferredSkipped,
      integritySkipped,
      geminiSkipped,
      diversitySkipped,
      quotaSkipped,
      publishableCount: publishable,
      publishEligibleCount: publishEligible,
    };
    saveState(state);
    return null;
  }

  const { data: enData } = readPost(slug, "en");
  const topic = inferPostTopic(slug, enData);

  publishSlug(slug);
  console.log(`Published: ${slug}`);

  try {
    await distributePublishedPost(slug);
  } catch (error) {
    console.warn(`Distribution failed for ${slug}: ${error.message}`);
  }

  state.lastPublishAt = new Date().toISOString();
  state.publishCountToday += 1;
  scheduleNextPublishAfterSuccess(state);
  console.log(
    `Next publish scheduled at KST ${formatKst(state.nextPublishAt)} (${state.scheduledGapHours}h gap)`,
  );

  const remainingDrafts = listDrafts().length;
  if (remainingDrafts < TARGET_DRAFT_COUNT) {
    console.log(
      `Draft buffer ${remainingDrafts}/${TARGET_DRAFT_COUNT} — queuing Cursor draft replenish (Plan A).`,
    );
  }

  state.history = [
    ...(state.history ?? []),
    {
      action: "publish",
      slug,
      topic: {
        id: topic.id,
        category: topic.category,
        cluster: topic.cluster,
      },
      at: state.lastPublishAt,
      urls: [
        `${SITE_URL}/en/blog/${slug}`,
        `${SITE_URL}/ko/blog/${slug}`,
      ],
    },
  ].slice(-50);

  recordTopicPick(state, {
    id: topic.id,
    category: topic.category,
    topicCluster: topic.cluster,
  });

  saveState(state);

  await queueCursorDraftReplenish(slug);
  console.log(
    "Hybrid content strategy queued: next draft uses A/B (stable vs Serper benchmark) automatically.",
  );

  runDailyContentAuditIfDue(process.cwd(), { state });

  return slug;
}
