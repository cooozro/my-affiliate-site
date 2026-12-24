#!/usr/bin/env node
/**
 * Draft replenish on GitHub Actions (Plan A).
 * Providers: DeepSeek (preferred when key set) → Cursor SDK → OpenAI fallback.
 */

import fs from "fs";
import path from "path";
import { fileURLToPath } from "node:url";
import {
  AIPICK_D2_BAND_LINE,
  AIPICK_D2_CHECKLIST,
  AIPICK_D2_H2_BUDGET,
  buildD2HintFromIssues,
  ensureBandInstructions,
  formatPreviousFailureBlock,
} from "../lib/aipick-band-prompt.mjs";
import { fetchCoverImage } from "./fetch-image.mjs";
import { enrichPostWithAffiliateProducts } from "../lib/affiliate-products.mjs";

/** Lazy-load so a missing SDK never crashes the process before lastError is recorded. */
async function loadCursorSdk() {
  try {
    return await import("@cursor/sdk");
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(
      `@cursor/sdk not available (${detail}). GHA must run: npm install @cursor/sdk@1.0.22 --no-save`,
    );
  }
}
import { resolveImageContext, buildCoverAlts } from "../lib/image-query.mjs";
import {
  coverFileExists as draftCoverFileExists,
} from "../lib/draft-image-integrity.mjs";
import {
  completeCursorDraftRequest,
  readCursorDraftRequest,
  recordReplenishAttempt,
  recordReplenishFailure,
  requeueCursorDraftReplenish,
  saveCursorDraftRequest,
  uniquifyPendingRequestSlug,
} from "./cursor-draft-request.mjs";
import { generateDraftFromRequest } from "./generate-draft.mjs";
import { pickTopic } from "./topics.mjs";
import { loadState, saveState } from "./state.mjs";
import {
  countDrafts,
  ensureDraftCreatedAt,
  listDrafts,
  listSlugDirs,
  readPost,
  validatePostFiles,
  validateDraftPublishReady,
  writePost,
} from "./posts-fs.mjs";
import { TARGET_DRAFT_COUNT } from "../lib/publish-schedule.mjs";
import { loadEnvFile } from "../lib/load-env.mjs";
import {
  formatOutlineForPrompt,
  recordContentStrategy,
} from "../lib/guardian/content-strategy.mjs";
import { pickContentProfile, getTemplatePath } from "../lib/content-profiles.mjs";
import { isMetaTopicId } from "../lib/content-angles.mjs";
import { listPublishedSlugs } from "../lib/content-quality.mjs";
import {
  isRequestTopicStale,
  removeReplenishSlugArtifacts,
  reservedSlugListForPrompt,
  revertPostSlugFromGit,
  validateReplenishTopicUnique,
  validateReplenishWrittenSlug,
} from "../lib/automation-guard.mjs";

import {
  describeRoadmapPhase,
  getRoadmapPhase,
} from "../lib/content-roadmap.mjs";
import { getTopicFormatCoverage } from "../lib/topic-coverage.mjs";
import { loadPerformancePromptSection } from "../lib/post-performance.mjs";

function buildCursorPrompt(request) {
  const topic = request.topic ?? {};
  const contentProfile = request.contentProfile ?? "buying-guide";
  const writingMode = request.writingMode ?? "stable";
  const templatePath = request.templatePath ?? getTemplatePath(contentProfile);
  const publishedSlugs = [...listPublishedSlugs(process.cwd())].sort().join(", ");
  const reservedSlugs = reservedSlugListForPrompt().join(", ");
  const coverage = getTopicFormatCoverage();
  const roadmapPhase = getRoadmapPhase(coverage);
  const roadmapNote = describeRoadmapPhase(roadmapPhase, coverage);
  const performanceSection = loadPerformancePromptSection(process.cwd());

  const benchmarkBlock =
    writingMode === "benchmark" && request.benchmarkOutline
      ? `\n\n${formatOutlineForPrompt(request.benchmarkOutline)}\n`
      : "";

  const modeNote =
    writingMode === "benchmark"
      ? `BENCHMARK mode: follow the outline below. Paraphrase every section; zero copied sentences from SERP sources. Tone: ${request.toneVariant ?? "editorial"}.\n`
      : `STABLE mode: follow ${templatePath} section structure exactly.\n`;
  const previousFailureBlock = formatPreviousFailureBlock(request.lastFailure);

  return `Replenish the blog draft buffer for AI Pick (Plan A — Cursor writes).

Editorial DNA (site identity — every article): an independent tech editorial desk delivering thorough reviews and data-driven buying guides for phones, tech devices, gadgets, and home appliances (휴대폰·테크 디바이스·가젯·홈 가전 철저한 리뷰와 데이터 기반 구매 가이드). Real models, specs with units, dated prices, stated evidence basis, who should buy/skip.

Read first:
- docs/CONTENT_STANDARDS.md
- ${templatePath}
- scripts/lib/editorial-standards.mjs
- data/automation/cursor-draft-request.json

${modeNote}
${AIPICK_D2_BAND_LINE}

${AIPICK_D2_H2_BUDGET}

${previousFailureBlock ? `\n${previousFailureBlock}\n` : ""}
Write exactly ONE bilingual draft:
- Files: content/posts/{slug}/en.md and ko.md
- Frontmatter: draft:true, contentProfile:${contentProfile}, writingMode:${writingMode}
${request.contentPlan === "meta" ? `- CROSS-CATEGORY META ANGLE: ${request.contentAngle ?? "see request"} — cover anchor categories: ${(topic.anchorTopicIds ?? []).join(", ")}. NOT a single-product article.\n` : ""}
${benchmarkBlock}
- Topic id: ${topic.id ?? "see request file"} (assigned by content plan — do not swap to another product unless this IS the assigned plan)
- Content plan: ${request.contentPlan ?? "product"}${request.slugHint ? `; suggested slug: ${request.slugHint}` : ""}
- Content roadmap phase: ${roadmapPhase} — ${roadmapNote}
- Category: ${topic.category ?? ""}
- Angle: ${topic.angle ?? ""}
- Season priority: ${request.season ?? "current KST season"}${request.seasonalEvents?.length ? ` (${request.seasonalEvents.join(", ")})` : ""}
- Slug MUST be brand-new: pick a slug that does NOT already exist under content/posts/
- FORBIDDEN slugs (never write to these paths): ${reservedSlugs}
- Suggested pattern: 2026-${topic.id ?? "topic"}-${contentProfile} (add suffix if taken)
- liveData: ${topic.liveData ? "true — use {{today_ko}} (KO) / {{today_locale}} (EN), {{usd_krw_rate}}, {{krw:29.99}} — avoid bare {{today}}" : "false"}

Follow ${templatePath} for section structure.
${performanceSection ? `\n${performanceSection}\nUse the performance feedback to sharpen the comparison table, FAQ and CTA context (never quote traffic numbers in the article).\n` : ""}

Content requirements (each locale):
- Meet the D2 length band for ${contentProfile}: KO 4,500–14,000 characters; EN 1,800–4,500 words
- **H2 count 5–9 (\`##\` headings, FAQ included; target 7–8)** — the D2 gate rejects 10 or more and 4 or fewer
- Meta description **50–160 characters** (frontmatter \`description\`)
- **FAQ section** (\`## FAQ\` EN / \`## 자주 묻는 질문\` KO) with ≥3 \`###\` Q&A pairs — required for publish gate
- Spec + open-review cross-check only (methodology lives on /about; no seller API claims)
- At least 3 internal links to other published posts (/en/blog/ or /ko/blog/) — **only** these published slugs: ${publishedSlugs} (under natural headings/anchors; a fixed "Related guides" heading is optional)
- Unique H2 stack: write every H2 for this article's own models/angle. Do not reuse another post's heading list and do not stamp "Editorial Overview / 편집부 개요", "Related guides / 관련 가이드", "Final Verdict / 최종 평가" on every post. Include a closing verdict/decision section under a natural heading, and state who should buy / who should skip in the prose (use the phrases "Who should buy / 이런 분께 추천" and "Who should skip / 이런 분은 패스").
- Do not write a topic, model pair, or shortlist already covered by an existing post on this site.
- Varied title (avoid formulaic "2026 가성비 X TOP 5")

Affiliate links & official product images (DO NOT INVENT):
- Never write Coupang Partners / AliExpress URLs, tracking tags, or official product image URLs yourself.
- The pipeline injections run right after you finish: verified Coupang Partners (KO) / AliExpress (EN) listings with official partner-API product images, sponsored links and a top affiliate disclosure.
- You may keep one top disclosure blockquote; the pipeline replaces it with the partner-specific wording when listings are added.
- Write honest buying context (who should buy, what to check) but no fake "sponsored" blocks and no invented prices from sellers' private APIs.

After writing posts:
0. Count the \`## \` headings in en.md and ko.md (frontmatter excluded) — both must be 5–9. If over 9, merge the weakest sections (demote extra headings to \`###\`) and recount; if under 5, split the longest section. Then fill in the self-check below.
1. Run \`node scripts/check-integrity.mjs {slug} --draft --repair\` — must pass with zero errors before marking complete
2. Set data/automation/cursor-draft-request.json to status "complete" with writtenSlug and completedAt
3. Keep draft:true — do not publish
4. Do not git commit (CI commits)

${AIPICK_D2_CHECKLIST}

Never overwrite or edit an existing post directory. Minimize scope. Only the one NEW draft.`;
}

export { buildCursorPrompt };

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function formatCursorRunFailure(result) {
  const parts = [`run ${result.id ?? "unknown"}`];
  if (typeof result.durationMs === "number") {
    parts.push(`${Math.round(result.durationMs / 1000)}s`);
  }
  if (result.error?.code) {
    parts.push(`code=${result.error.code}`);
  }
  if (result.error?.message) {
    parts.push(result.error.message);
  }
  if (result.status) {
    parts.push(`status=${result.status}`);
  }
  return parts.join(" — ");
}

function failReplenish(message, extra = {}) {
  recordReplenishFailure(message, extra);
  console.error(`REPLENISH_FAILED: ${message}`);
  process.exitCode = 1;
}

function cursorRetryDelaysMs() {
  // User accepts slow replenish; on GHA wait longer between attempts in one job.
  if (process.env.GITHUB_ACTIONS) return [120_000, 300_000, 600_000];
  return [30_000, 90_000];
}

function isRetryableCursorError(error) {
  return Boolean(error?.isRetryable);
}

function isRetryableCursorRunResult(result) {
  const msg = `${result.error?.message ?? ""} ${result.error?.code ?? ""}`.toLowerCase();
  return /rate|limit|usage|busy|timeout|unavailable|429|503|throttl/.test(msg);
}

async function runCursorAgentOnce(request) {
  const apiKey = process.env.CURSOR_API_KEY?.trim();
  if (!apiKey) return null;

  const { Agent } = await loadCursorSdk();
  const prompt = buildCursorPrompt(request);
  const model = { id: "composer-2.5" };
  const agentOptions = {
    apiKey,
    model,
    local: { cwd: process.cwd(), settingSources: [] },
  };

  // Avoid `await using` — some Node 22 builds reject Explicit Resource Management syntax.
  const agent = await Agent.create(agentOptions);
  try {
    const run = await agent.send(prompt);

    for await (const event of run.stream()) {
      if (event.type === "assistant") {
        for (const block of event.message.content) {
          if (block.type === "text") {
            const line = block.text.trim();
            if (line) console.log(`[cursor] ${line.slice(0, 200)}`);
          }
        }
      } else if (event.type === "tool_call") {
        console.log(`[cursor tool] ${event.name}: ${event.status}`);
      } else if (event.type === "status") {
        console.log(`[cursor status] ${event.status}`);
      }
    }

    return await run.wait();
  } finally {
    if (typeof agent?.[Symbol.asyncDispose] === "function") {
      await agent[Symbol.asyncDispose]();
    } else if (typeof agent?.close === "function") {
      await agent.close();
    } else if (typeof agent?.dispose === "function") {
      await agent.dispose();
    }
  }
}

function rejectReplenishOverwrite(slug, reason) {
  removeReplenishSlugArtifacts(slug);
  revertPostSlugFromGit(slug);
  recordReplenishFailure(reason);
  console.error(reason);
}

/** Prefer DeepSeek when key/forced; else Cursor; else OpenAI. Forced = preferred, not exclusive. */
function pickReplenishProviders({ cursorKey, openaiKey, deepseekKey }) {
  const forced = (process.env.REPLENISH_PROVIDER ?? "").trim().toLowerCase();
  const providers = [];

  const pushUnique = (id) => {
    if (!providers.includes(id)) providers.push(id);
  };

  if (forced === "deepseek" && deepseekKey) pushUnique("deepseek");
  if (forced === "cursor" && cursorKey) pushUnique("cursor");
  if (forced === "openai" && openaiKey) pushUnique("openai");

  // Always keep fallbacks so a truncated DeepSeek JSON does not stall the buffer.
  if (deepseekKey) pushUnique("deepseek");
  if (cursorKey) pushUnique("cursor");
  if (openaiKey) pushUnique("openai");
  return providers;
}

async function runReplenishProviders(request, draftsBefore, keys) {
  const providers = pickReplenishProviders(keys);
  const errors = [];

  for (const provider of providers) {
    try {
      if (provider === "deepseek" || provider === "openai") {
        const slugs = await replenishWithLlm(request, provider);
        if (slugs.length > 0) return slugs;
        errors.push(`${provider} replenish returned no draft`);
        continue;
      }

      const slug = await replenishWithCursor(request, draftsBefore);
      if (slug) return [slug];
      errors.push("Cursor replenish returned no draft");
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : String(error);
      errors.push(`${provider}: ${message}`);
      console.error(`${provider} replenish failed: ${message}`);
    }
  }

  if (errors.length === 0) {
    throw new Error(
      "No replenish provider available. Set DEEPSEEK_API_KEY (preferred), CURSOR_API_KEY, or OPENAI_API_KEY.",
    );
  }

  throw new Error(errors.join(" | "));
}

function refreshStaleRequestTopic(request) {
  if (!isRequestTopicStale(request)) return request;

  // Meta requests go stale when slugHint already exists — uniquify, keep the angle.
  if (request.contentPlan === "meta" || isMetaTopicId(request.topic?.id)) {
    const slugFix = uniquifyPendingRequestSlug(request);
    if (slugFix.changed) {
      console.log(
        `Replenish meta slug rotated: ${slugFix.from} already exists → ${slugFix.to}`,
      );
      return { ...slugFix.request, lastError: null };
    }
  }

  const assignedId = request.topic?.id;
  const state = loadState();
  const contentProfile =
    request.contentProfile ?? pickContentProfile(state);
  const topic = pickTopic(state, { contentProfile });
  saveState(state);

  console.log(
    `Replenish topic rotated: ${assignedId} already has a post → ${topic.id} (${contentProfile})`,
  );

  return {
    ...request,
    contentProfile,
    topic: {
      id: topic.id,
      category: topic.category,
      angle: topic.angle,
      imageQuery: topic.imageQuery,
      liveData: topic.liveData,
      seasons: topic.seasons,
    },
    templatePath: getTemplatePath(contentProfile),
    lastError: null,
  };
}

function coverFileExists(slug) {
  const enPath = path.join(process.cwd(), "content", "posts", slug, "en.md");
  if (!fs.existsSync(enPath)) return false;
  const { data } = readPost(slug, "en");
  return draftCoverFileExists(process.cwd(), slug, data);
}

async function ensureCoverImage(slug, topic) {
  if (coverFileExists(slug)) return true;

  const { data } = readPost(slug, "en");
  const imageContext = resolveImageContext(slug, {
    title: data.title,
    tags: data.tags,
    imageSearchKeywords: data.imageSearchKeywords ?? topic?.imageSearchKeywords,
    imageQuery: topic?.imageQuery,
    topicCluster: topic?.topicCluster ?? data.topicCluster,
    topic,
  });

  let meta = await fetchCoverImage(slug, imageContext);
  if (!meta?.coverImage) return false;

  const alts = buildCoverAlts(imageContext);

  for (const locale of ["en", "ko"]) {
    const postPath = path.join(process.cwd(), "content", "posts", slug, `${locale}.md`);
    if (!fs.existsSync(postPath)) continue;
    const { data: postData, content } = readPost(slug, locale);
    writePost(
      slug,
      locale,
      {
        ...postData,
        ...meta,
        coverImageAlt: locale === "ko" ? alts.ko : alts.en,
        coverImageAltKo: alts.ko,
        ...(meta.coverImageAssetId != null
          ? { coverImageAssetId: meta.coverImageAssetId }
          : {}),
        ...(meta.coverImageSourceUrl
          ? { coverImageSourceUrl: meta.coverImageSourceUrl }
          : {}),
      },
      content,
    );
  }
  return coverFileExists(slug);
}

function requestForNextLlmDraft(request, index) {
  if (index === 0) return request;

  const state = loadState();
  const topic = pickTopic(state, { contentProfile: request.contentProfile });
  saveState(state);

  return {
    ...request,
    topic: {
      id: topic.id,
      category: topic.category,
      angle: topic.angle,
      imageQuery: topic.imageQuery,
      liveData: topic.liveData,
      seasons: topic.seasons,
    },
  };
}

async function replenishWithLlm(request, provider) {
  const envKey =
    provider === "deepseek" ? "DEEPSEEK_API_KEY" : "OPENAI_API_KEY";
  if (!process.env[envKey]?.trim()) return [];

  const created = [];
  const maxCreates = Math.min(
    typeof request.needed === "number" ? request.needed : TARGET_DRAFT_COUNT,
    TARGET_DRAFT_COUNT - countDrafts(),
  );

  for (let i = 0; i < maxCreates && countDrafts() < TARGET_DRAFT_COUNT; i += 1) {
    const activeRequest = requestForNextLlmDraft(request, i);
    console.log(
      `${provider} replenish ${i + 1}/${maxCreates}: topic=${activeRequest.topic?.id}`,
    );
    const slug = await generateDraftFromRequest(activeRequest, {
      bypassWriteCap: true,
      provider,
    });
    if (!slug) break;
    created.push(slug);
  }

  return created;
}

async function replenishWithCursor(request, draftsBefore) {
  const apiKey = process.env.CURSOR_API_KEY?.trim();
  if (!apiKey) return null;

  console.log(
    `Cursor replenish starting: topic=${request.topic?.id ?? "unknown"}, mode=${request.writingMode ?? "stable"}, needed=${request.needed}`,
  );
  console.log(`Node ${process.version} (Cursor local agent needs >= 22.13 for node:sqlite)`);

  const delays = cursorRetryDelaysMs();
  let lastMessage = "unknown error";

  for (let attempt = 0; attempt <= delays.length; attempt += 1) {
    try {
      const result = await runCursorAgentOnce(request);

      if (result.status === "error") {
        lastMessage = `Cursor agent run failed: ${formatCursorRunFailure(result)}`;
        const instantFail =
          typeof result.durationMs === "number" && result.durationMs < 15_000;
        if (instantFail) {
          console.warn(
            "Cursor agent ended in <15s — often usage cap or API rejection (not a slow queue). IDE chat can still work on a separate meter.",
          );
        }
        if (!isRetryableCursorRunResult(result) || attempt >= delays.length) {
          throw new Error(lastMessage);
        }
        const waitMs = delays[attempt];
        console.warn(
          `Cursor replenish retry ${attempt + 1}/${delays.length} in ${Math.round(waitMs / 1000)}s: ${lastMessage}`,
        );
        await sleep(waitMs);
        continue;
      }

      console.log(
        `Cursor agent finished ${result.status} (id=${result.id ?? "n/a"}, ${Math.round((result.durationMs ?? 0) / 1000)}s)`,
      );

      const updated = readCursorDraftRequest();
      let writtenSlug =
        typeof updated?.writtenSlug === "string" ? updated.writtenSlug : null;

      if (!writtenSlug) {
        const newDrafts = listDrafts().filter((d) => !draftsBefore.has(d.slug));
        writtenSlug = newDrafts[0]?.slug ?? null;
      }

      return writtenSlug;
    } catch (error) {
      lastMessage =
        error instanceof Error
          ? `Cursor agent: ${error.message}`
          : String(error);

      const retryable = isRetryableCursorError(error);
      const hasMoreAttempts = attempt < delays.length;

      if (!retryable || !hasMoreAttempts) {
        throw error instanceof Error ? error : new Error(lastMessage);
      }

      const waitMs = delays[attempt];
      console.warn(
        `Cursor replenish retry ${attempt + 1}/${delays.length} in ${Math.round(waitMs / 1000)}s: ${lastMessage}`,
      );
      await sleep(waitMs);
    }
  }

  throw new Error(lastMessage);
}

const REPLENISH_LOCK_MS = 45 * 60 * 1000;

function tryAcquireReplenishLock() {
  const state = loadState();
  const lockedAt = state.replenishLockAt
    ? new Date(state.replenishLockAt).getTime()
    : null;
  if (lockedAt != null && Date.now() - lockedAt < REPLENISH_LOCK_MS) {
    const ageMin = Math.floor((Date.now() - lockedAt) / 60_000);
    console.log(
      `Replenish lock active (${ageMin}min) — another run is likely in progress, skip`,
    );
    return false;
  }
  state.replenishLockAt = new Date().toISOString();
  saveState(state);
  return true;
}

function releaseReplenishLock() {
  const state = loadState();
  delete state.replenishLockAt;
  saveState(state);
}

async function main() {
  loadEnvFile();

  let request = readCursorDraftRequest();
  if (!request || request.status !== "pending") {
    console.log("No pending cursor draft request — skip");
    return;
  }

  if (!tryAcquireReplenishLock()) {
    return;
  }

  try {
    request = refreshStaleRequestTopic(request);
    const slugFix = uniquifyPendingRequestSlug(request);
    if (slugFix.changed) {
      console.log(`Slug hint uniquified before write: ${slugFix.from} → ${slugFix.to}`);
      request = slugFix.request;
    }
    // Legacy pending requests queued before #780 carry instructions without the D2
    // band — refresh so the Cursor agent reads the same hard rule as the prompt.
    request = {
      ...request,
      instructions: ensureBandInstructions(request.instructions),
    };
    saveCursorDraftRequest({ ...request, status: "pending" });

    if (countDrafts() >= TARGET_DRAFT_COUNT) {
      completeCursorDraftRequest(null);
      console.log(`Draft buffer already full (${countDrafts()}/${TARGET_DRAFT_COUNT})`);
      return;
    }

    const openaiKey = process.env.OPENAI_API_KEY?.trim();
    const cursorKey = process.env.CURSOR_API_KEY?.trim();
    const deepseekKey = process.env.DEEPSEEK_API_KEY?.trim();
    if (!cursorKey && !openaiKey && !deepseekKey) {
      const message =
        "No writer API key. Set DEEPSEEK_API_KEY (preferred), CURSOR_API_KEY, or OPENAI_API_KEY " +
        "in .env / GitHub Secrets (Settings → Secrets → Actions).";
      failReplenish(message, { reason: "missing-api-key" });
      return;
    }

    recordReplenishAttempt();
    const draftsBefore = new Set(listDrafts().map((d) => d.slug));
    const slugsBefore = new Set(listSlugDirs());
    let createdSlugs = [];

    try {
      createdSlugs = await runReplenishProviders(request, draftsBefore, {
        cursorKey,
        openaiKey,
        deepseekKey,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      failReplenish(message, {
        reason: "provider-error",
        provider: deepseekKey
          ? "deepseek"
          : cursorKey
            ? "cursor"
            : "openai",
      });
      return;
    }

    if (createdSlugs.length === 0) {
      failReplenish("Replenish finished but no new draft was created.", {
        reason: "no-draft-output",
      });
      return;
    }

    for (const slug of createdSlugs) {
    const slugCheck = validateReplenishWrittenSlug(slug, slugsBefore);
    if (!slugCheck.ok) {
      rejectReplenishOverwrite(slug, slugCheck.reason);
      return;
    }

    const topicCheck = validateReplenishTopicUnique(slug);
    if (!topicCheck.ok) {
      rejectReplenishOverwrite(slug, topicCheck.reason);
      return;
    }

    const affiliate = await enrichPostWithAffiliateProducts(slug, { rootDir: process.cwd() });
    if (affiliate.status === "enriched") {
      console.log(
        `Affiliate products injected: ${slug} — ${Object.entries(affiliate.locales ?? {})
          .map(([locale, r]) => `${locale}:${r.count}`)
          .join(", ")}`,
      );
    } else {
      console.log(`Affiliate enrichment: ${slug} — ${affiliate.status}${affiliate.errors?.length ? ` (${affiliate.errors.join(", ")})` : ""}`);
    }

    const coverOk = await ensureCoverImage(slug, request.topic);
    const issues = validateDraftPublishReady(slug);
    if (!coverOk || issues.some((issue) => /missing cover image|broken in-body image/i.test(issue))) {
      removeReplenishSlugArtifacts(slug);
      const detail = issues.slice(0, 5).join(" | ") || "cover file missing on disk";
      failReplenish(`Cover/image integrity failed for ${slug}: ${detail}`, {
        reason: "cover-integrity",
        slug,
        issues: issues.slice(0, 8),
      });
      return;
    }
    if (issues.length > 0) {
      removeReplenishSlugArtifacts(slug);
      const detail = issues.slice(0, 5).join(" | ");
      const hint = buildD2HintFromIssues(issues);
      failReplenish(
        `Integrity gate failed for ${slug}: ${detail}${hint ? ` | ${hint}` : ""}`,
        {
          reason: "integrity-gate",
          slug,
          issues: issues.slice(0, 8),
        },
      );
      return;
    }

    ensureDraftCreatedAt(slug, new Date().toISOString());

    const state = loadState();
    recordContentStrategy(state, {
      writingMode: request.writingMode ?? "stable",
      contentProfile: request.contentProfile,
      topicId: request.topic?.id,
      toneVariant: request.toneVariant,
      slug,
      keyword: request.serpKeyword,
      fallbackFrom: request.fallbackFrom,
      fallbackReason: request.fallbackReason,
    });
    saveState(state);

    console.log(
      `Content strategy recorded: mode=${request.writingMode ?? "stable"}, slug=${slug}`,
    );
  }

  const lastSlug = createdSlugs[createdSlugs.length - 1];
  const remaining = TARGET_DRAFT_COUNT - countDrafts();

  if (remaining <= 0) {
    completeCursorDraftRequest(lastSlug);
    console.log(
      `Replenish OK: buffer full ${countDrafts()}/${TARGET_DRAFT_COUNT} (wrote ${createdSlugs.join(", ")})`,
    );
    return;
  }

  await requeueCursorDraftReplenish(request.publishedSlug);
  console.log(
    `Partial replenish OK: ${createdSlugs.join(", ")} — buffer ${countDrafts()}/${TARGET_DRAFT_COUNT}, ${remaining} still queued`,
  );
  } finally {
    releaseReplenishLock();
  }
  if (process.exitCode) {
    process.exit(process.exitCode);
  }
}

const isDirectRun =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectRun) {
  main().catch((error) => {
    recordReplenishFailure(error.message);
    console.error(error.message);
    process.exit(1);
  });
}
