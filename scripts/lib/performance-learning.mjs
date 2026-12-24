/**
 * Performance learning engine (read-only analysis of the performance snapshot).
 *
 * Turns data/automation/post-performance.json (GA4 + GSC + cohorts) into
 * data/automation/performance-learning.json: signals, improvement candidates
 * and the learning mode (COLLECTING / ACTIVE).
 *
 * Safety rails:
 *  - thresholds mirror Selahim V2 writer_performance_feedback.py (one place here)
 *  - signals below minimum sample are INSUFFICIENT_SAMPLE and excluded
 *  - candidates with gateRelaxation === true are dropped (BLOCKED_GATE_RELAXATION)
 *  - nothing is auto-applied here: proposals only, gates are never lowered
 */

export const PERFORMANCE_LEARNING_PATH = "data/automation/performance-learning.json";
export const LEARNING_SCHEMA = "aipick.performance-learning/1";
export const CANDIDATE_SCHEMA = "aipick.improvement-candidate/1";

/** Thresholds shared with Selahim V2 (writer_performance_feedback.py). */
export const THRESHOLDS = Object.freeze({
  MIN_IMPRESSIONS_IMPROVE: 100,
  LOW_CTR: 0.02,
  STRIKING_POSITION_MIN: 4.0,
  STRIKING_POSITION_MAX: 20.0,
  NEW_TOPIC_MIN_IMPRESSIONS: 30,
  NEW_TOPIC_POSITION: 20.0,
  HIGH_PERFORMING_MIN_IMPRESSIONS: 100,
  HIGH_PERFORMING_CTR: 0.05,
  HIGH_PERFORMING_POSITION: 3.0,
  HIGH_PERFORMING_POSITION_CTR: 0.03,
  HIGH_VIEWS_NO_CLICK_VIEWS7D: 10,
  ZERO_VIEW_MIN_AGE_DAYS: 14,
  NOT_INDEXED_MIN_AGE_DAYS: 7,
  COLLECTING_MIN_VIEWS28D: 100,
  GSC_LAG_DAYS: 3,
  EVAL_WINDOW_DAYS: 14,
  COHORT_OUTCOME_MIN_IMPRESSIONS: 50,
});

export const SAMPLE_STATUS = Object.freeze({
  SUFFICIENT: "SUFFICIENT",
  INSUFFICIENT: "INSUFFICIENT_SAMPLE",
});

export const MODES = Object.freeze({
  COLLECTING: "COLLECTING",
  ACTIVE: "ACTIVE",
});

export const TARGET_MODULES = Object.freeze({
  WRITER_SYSTEM_PROMPT: "aipick:scripts/automation/writer-system-prompt.mjs",
  ADSENSE_QUALITY_SCORE: "aipick:scripts/adsense-quality-score.mjs",
  TOPICS: "aipick:scripts/automation/topics.mjs",
  SELAHIM_ADSENSE_APPROVAL: "selahim:blogger_automation/v2/adsense_approval.py",
});

const RISK_CLASSES = new Set([
  "PROMPT_ONLY",
  "HEURISTIC_WEIGHT",
  "GATE_STRENGTHEN",
  "NEEDS_OWNER_DECISION",
]);

function num(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function round(value, digits) {
  if (value == null || !Number.isFinite(Number(value))) return null;
  const factor = 10 ** digits;
  return Math.round(Number(value) * factor) / factor;
}

function ctrOf(clicks, impressions, fallback) {
  if (fallback != null && Number.isFinite(Number(fallback))) return Number(fallback);
  if (num(impressions) > 0) return num(clicks) / num(impressions);
  return null;
}

function positionOf(post) {
  const p = post?.position28d;
  if (p == null) return null;
  const n = Number(p);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** ACTIVE only when the site has enough 28d views AND GSC impressions exist. */
export function determineLearningMode(snapshot) {
  const views28d = num(snapshot?.totals?.views28d);
  const gscConnected = Boolean(snapshot?.gsc?.connected);
  const impressions28d = num(snapshot?.totals?.impressions28d);
  if (views28d >= THRESHOLDS.COLLECTING_MIN_VIEWS28D && gscConnected && impressions28d > 0) {
    return MODES.ACTIVE;
  }
  return MODES.COLLECTING;
}

function postList(snapshot) {
  return Object.values(snapshot?.posts ?? {})
    .filter((p) => p && p.slug)
    .sort((a, b) => String(a.slug).localeCompare(String(b.slug)));
}

function isCountedPost(post) {
  if (post.indexable === false) return false;
  if (post.cohort === "noindex_hold") return false;
  return true;
}

/** Priority score (mirrors Selahim writer_performance_feedback). */
export function improvementScore({ impressions, ctr, position }) {
  const imp = num(impressions);
  const c = Math.min(num(ctr), THRESHOLDS.LOW_CTR);
  const boost = position != null && position <= THRESHOLDS.STRIKING_POSITION_MAX ? 1 : 0;
  return round(imp * (THRESHOLDS.LOW_CTR - c + 0.001) * (1 + boost), 2) ?? 0;
}

/**
 * Evaluate the snapshot into signals. Post-level signals only include
 * indexable posts; impression-based signals require impressions28d >= 100.
 */
export function deriveSignals(snapshot) {
  const signals = {
    highPerforming: [],
    lowCtrHighImpression: [],
    strikingDistance: [],
    notIndexed: [],
    zeroViewReview: [],
    highViewsNoClick: [],
    newTopicDemand: [],
    sampleSummary: {
      minImpressions28d: THRESHOLDS.MIN_IMPRESSIONS_IMPROVE,
      minAgeDaysZeroViewReview: THRESHOLDS.ZERO_VIEW_MIN_AGE_DAYS,
      evaluatedPosts: 0,
      sufficientImpressionsPosts: 0,
      insufficientSamplePosts: 0,
      status: SAMPLE_STATUS.INSUFFICIENT,
    },
  };

  const indexingBySlug = snapshot?.indexing?.bySlug ?? {};
  const indexingConnected = Boolean(snapshot?.indexing?.connected);

  for (const post of postList(snapshot)) {
    if (!isCountedPost(post)) continue;
    const slug = post.slug;
    const imp = num(post.impressions28d);
    const clicks = num(post.clicks28d);
    const ctr = ctrOf(clicks, imp, post.ctr28d);
    const position = positionOf(post);
    const views28d = num(post.views28d);
    const views7d = num(post.views7d);
    const ageDays = post.ageDays == null ? null : num(post.ageDays);
    const topQueries = Array.isArray(post.topQueries) ? post.topQueries.slice(0, 5) : [];

    signals.sampleSummary.evaluatedPosts += 1;
    const sufficient = imp >= THRESHOLDS.MIN_IMPRESSIONS_IMPROVE;
    if (sufficient) signals.sampleSummary.sufficientImpressionsPosts += 1;
    else signals.sampleSummary.insufficientSamplePosts += 1;

    const base = {
      slug,
      cohort: post.cohort ?? null,
      contentProfile: post.contentProfile ?? null,
      sampleStatus: sufficient ? SAMPLE_STATUS.SUFFICIENT : SAMPLE_STATUS.INSUFFICIENT,
    };

    if (sufficient && ctr != null) {
      const highCtr = ctr >= THRESHOLDS.HIGH_PERFORMING_CTR;
      const strongPosition =
        position != null &&
        position <= THRESHOLDS.HIGH_PERFORMING_POSITION &&
        ctr >= THRESHOLDS.HIGH_PERFORMING_POSITION_CTR;
      if (highCtr || strongPosition) {
        signals.highPerforming.push({
          ...base,
          evidence: {
            views28d,
            impressions28d: imp,
            clicks28d: clicks,
            ctr28d: round(ctr, 4),
            position28d: round(position, 1),
          },
          topQueries,
          patternHints: [],
        });
      }
      if (ctr < THRESHOLDS.LOW_CTR) {
        signals.lowCtrHighImpression.push({
          ...base,
          evidence: {
            impressions28d: imp,
            clicks28d: clicks,
            ctr28d: round(ctr, 4),
            position28d: round(position, 1),
            views28d,
          },
          topQueries,
          scope: "TITLE_AND_META_ONLY",
          score: improvementScore({ impressions: imp, ctr, position }),
        });
      }
    }

    if (
      sufficient &&
      position != null &&
      position >= THRESHOLDS.STRIKING_POSITION_MIN &&
      position <= THRESHOLDS.STRIKING_POSITION_MAX
    ) {
      signals.strikingDistance.push({
        ...base,
        evidence: {
          impressions28d: imp,
          clicks28d: clicks,
          ctr28d: round(ctr, 4),
          position28d: round(position, 1),
          views28d,
        },
        topQueries,
        scope: "INTENT_AND_SECTION_PATCH",
        score: improvementScore({ impressions: imp, ctr: Math.min(num(ctr), THRESHOLDS.LOW_CTR), position }),
      });
    }

    if (views7d >= THRESHOLDS.HIGH_VIEWS_NO_CLICK_VIEWS7D && num(post.affiliateClicks7d) === 0) {
      signals.highViewsNoClick.push({
        ...base,
        views7d,
        views28d,
        affiliateClicks7d: 0,
      });
    }

    if (
      ageDays != null &&
      ageDays >= THRESHOLDS.ZERO_VIEW_MIN_AGE_DAYS &&
      views28d === 0 &&
      post.indexable !== false
    ) {
      signals.zeroViewReview.push({
        slug,
        views28d: 0,
        ageDays,
        cohort: post.cohort ?? null,
        contentProfile: post.contentProfile ?? null,
      });
    }

    if (indexingConnected) {
      const idx = indexingBySlug[slug];
      if (
        idx?.verdict === "NOT_INDEXED" &&
        ageDays != null &&
        ageDays >= THRESHOLDS.NOT_INDEXED_MIN_AGE_DAYS
      ) {
        signals.notIndexed.push({
          slug,
          verdict: "NOT_INDEXED",
          coverageState: idx.coverageState ?? null,
          ageDays,
          cohort: post.cohort ?? null,
        });
      }
    }
  }

  const byQuery = Array.isArray(snapshot?.gsc?.byQuery) ? snapshot.gsc.byQuery : [];
  for (const q of byQuery) {
    if (!q || !q.query) continue;
    const imp = num(q.impressions28d);
    const pos = q.position28d == null ? null : Number(q.position28d);
    if (imp < THRESHOLDS.NEW_TOPIC_MIN_IMPRESSIONS) continue;
    const outOfReach = pos == null || !Number.isFinite(pos) || pos > THRESHOLDS.NEW_TOPIC_POSITION;
    if (!outOfReach) continue;
    signals.newTopicDemand.push({
      query: String(q.query),
      impressions28d: imp,
      position28d: pos == null || !Number.isFinite(pos) ? null : round(pos, 1),
      bestPage: q.bestPage ?? null,
    });
  }
  signals.newTopicDemand.sort(
    (a, b) => b.impressions28d - a.impressions28d || a.query.localeCompare(b.query),
  );
  signals.newTopicDemand = signals.newTopicDemand.slice(0, 20);

  // Order lists by priority for stable output.
  signals.lowCtrHighImpression.sort((a, b) => b.score - a.score || a.slug.localeCompare(b.slug));
  signals.strikingDistance.sort((a, b) => b.score - a.score || a.slug.localeCompare(b.slug));
  signals.highPerforming.sort(
    (a, b) =>
      b.evidence.ctr28d - a.evidence.ctr28d ||
      b.evidence.impressions28d - a.evidence.impressions28d ||
      a.slug.localeCompare(b.slug),
  );
  signals.highViewsNoClick.sort((a, b) => b.views7d - a.views7d || a.slug.localeCompare(b.slug));
  signals.zeroViewReview.sort((a, b) => b.ageDays - a.ageDays || a.slug.localeCompare(b.slug));

  signals.sampleSummary.status =
    signals.sampleSummary.evaluatedPosts > 0 &&
    signals.sampleSummary.sufficientImpressionsPosts > 0
      ? SAMPLE_STATUS.SUFFICIENT
      : SAMPLE_STATUS.INSUFFICIENT;

  return signals;
}

function yyyymmdd(iso) {
  return String(iso).slice(0, 10).replace(/-/g, "");
}

function majorityCohort(items) {
  const counts = new Map();
  for (const item of items) {
    const c = item?.cohort ?? null;
    if (!c) continue;
    counts.set(c, (counts.get(c) ?? 0) + 1);
  }
  if (counts.size === 0) return null;
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0][0];
}

function selectorSummary(items) {
  const slugs = [...items]
    .sort(
      (a, b) =>
        (b.score ?? b.views7d ?? b.ageDays ?? 0) - (a.score ?? a.views7d ?? a.ageDays ?? 0) ||
        String(a.slug).localeCompare(String(b.slug)),
    )
    .map((i) => i.slug);
  const queries = [];
  const seen = new Set();
  for (const item of items) {
    for (const q of item.topQueries ?? []) {
      if (seen.has(q)) continue;
      seen.add(q);
      queries.push(q);
      if (queries.length >= 8) break;
    }
    if (queries.length >= 8) break;
  }
  return { slugs: slugs.slice(0, 20), queries };
}

function candidateRecord({
  index,
  createdAt,
  snapshot,
  snapshotSha256,
  signal,
  targetModule,
  riskClass,
  proposal,
  evidence,
  gateRelaxation = false,
}) {
  const id = `aipick-${yyyymmdd(createdAt)}-${String(index).padStart(3, "0")}`;
  return {
    schema: CANDIDATE_SCHEMA,
    id,
    createdAt,
    siteKey: "aipick",
    source: {
      snapshot: "data/automation/post-performance.json",
      generatedAt: snapshot?.generatedAt ?? null,
      snapshotSha256: snapshotSha256 ?? null,
      window: "28d",
      cohort: evidence?.cohort ?? null,
    },
    signal,
    evidence,
    targetModule,
    proposal,
    riskClass,
    gateRelaxation,
    status: "PROPOSED",
    links: { pr: null, appliedAt: null, rolledBackAt: null },
  };
}

/**
 * Build improvement candidate records from signals (proposals only — no code,
 * no automatic merge, gates are never lowered).
 */
export function buildImprovementCandidates({ signals, snapshot, snapshotSha256, createdAt }) {
  const list = [];
  const created = createdAt ?? new Date().toISOString();
  const push = (input) => list.push(candidateRecord({ index: list.length + 1, createdAt: created, snapshot, snapshotSha256, ...input }));

  const lowCtr = signals?.lowCtrHighImpression ?? [];
  const striking = signals?.strikingDistance ?? [];
  const high = signals?.highPerforming ?? [];
  const viewsNoClick = signals?.highViewsNoClick ?? [];
  const zeroView = signals?.zeroViewReview ?? [];
  const notIndexed = signals?.notIndexed ?? [];

  if (lowCtr.length > 0) {
    const { slugs, queries } = selectorSummary(lowCtr);
    push({
      signal: "LOW_CTR",
      targetModule: TARGET_MODULES.WRITER_SYSTEM_PROMPT,
      riskClass: "PROMPT_ONLY",
      proposal:
        "PERFORMANCE FEEDBACK 절에 LOW_CTR 교훈 한 줄 추가 제안: 노출은 있으나 클릭이 낮았던 검색어를 다음 글 제목·첫 문단 앞쪽에 두고, 무엇을 알 수 있는지 구체 범위·이득을 담는다(자극 표현·보장 금지). 합격 임계·게이트는 변경 없음.",
      evidence: {
        cohort: majorityCohort(lowCtr),
        slugs,
        queries,
        metrics: {
          posts: lowCtr.length,
          maxImpressions28d: Math.max(...lowCtr.map((i) => num(i.evidence?.impressions28d))),
          minCtr28d: Math.min(...lowCtr.map((i) => num(i.evidence?.ctr28d))),
        },
      },
    });
  }

  if (striking.length > 0) {
    const { slugs, queries } = selectorSummary(striking);
    push({
      signal: "STRIKING_DISTANCE",
      targetModule: TARGET_MODULES.WRITER_SYSTEM_PROMPT,
      riskClass: "PROMPT_ONLY",
      proposal:
        "PERFORMANCE FEEDBACK 절에 STRIKING_DISTANCE 교훈 한 줄 추가 제안: 4~20위 질의의 의도를 제목만이 아니라 H2 섹션에서 직접 답·비교 기준·예외로 보강한다. 합격 임계·게이트는 변경 없음.",
      evidence: {
        cohort: majorityCohort(striking),
        slugs,
        queries,
        metrics: {
          posts: striking.length,
          maxImpressions28d: Math.max(...striking.map((i) => num(i.evidence?.impressions28d))),
          avgPosition28d: round(
            striking.reduce((acc, i) => acc + num(i.evidence?.position28d), 0) / striking.length,
            1,
          ),
        },
      },
    });
  }

  if (high.length > 0) {
    const { slugs, queries } = selectorSummary(high);
    push({
      signal: "HIGH_PERFORMING_PATTERN",
      targetModule: TARGET_MODULES.ADSENSE_QUALITY_SCORE,
      riskClass: "HEURISTIC_WEIGHT",
      proposal:
        "고성과 패턴 신호(검색 질의 직답 리드·수치 비교 기준)를 점수표에 가산하는 안을 제안. 합격 임계 75는 유지하며 게이트 완화는 없음 — 표본 확대 후 PR 검토.",
      evidence: {
        cohort: majorityCohort(high),
        slugs,
        queries,
        metrics: {
          posts: high.length,
          maxCtr28d: Math.max(...high.map((i) => num(i.evidence?.ctr28d))),
          maxImpressions28d: Math.max(...high.map((i) => num(i.evidence?.impressions28d))),
        },
      },
    });
  }

  if (viewsNoClick.length > 0) {
    const { slugs } = selectorSummary(viewsNoClick);
    push({
      signal: "HIGH_VIEWS_NO_CLICK",
      targetModule: TARGET_MODULES.WRITER_SYSTEM_PROMPT,
      riskClass: "PROMPT_ONLY",
      proposal:
        "조회는 있으나 제휴 클릭이 없는 글 용 CTA 맥락 교훈(가격 기준일·비교표·who-should-buy 박스·CTA 맥락, 하드셀 0·D1 B' 유지)을 PERFORMANCE FEEDBACK 절에 보강 제안. 게이트 완화 없음.",
      evidence: {
        cohort: majorityCohort(viewsNoClick),
        slugs,
        queries: [],
        metrics: {
          posts: viewsNoClick.length,
          maxViews7d: Math.max(...viewsNoClick.map((i) => num(i.views7d))),
          affiliateClicks7d: 0,
        },
      },
    });
  }

  if (zeroView.length >= 3) {
    const slugs = zeroView.map((i) => i.slug).sort().slice(0, 20);
    push({
      signal: "ZERO_VIEW",
      targetModule: TARGET_MODULES.ADSENSE_QUALITY_SCORE,
      riskClass: "HEURISTIC_WEIGHT",
      proposal:
        "무유입(zero-view) 글 누적 관측 — 길이 가점(6,500자+ 25점)과 실적의 상관을 재검토하는 가중 조정 안을 제안. 합격 임계 75는 유지하며 게이트 완화는 없음.",
      evidence: {
        cohort: majorityCohort(zeroView),
        slugs,
        queries: [],
        metrics: {
          posts: zeroView.length,
          maxAgeDays: Math.max(...zeroView.map((i) => num(i.ageDays))),
        },
      },
    });
  }

  if (lowCtr.length > 0 || striking.length > 0 || notIndexed.length > 0) {
    const items = [...lowCtr, ...striking];
    const { slugs, queries } = selectorSummary(items);
    push({
      signal: lowCtr.length > 0 ? "LOW_CTR" : striking.length > 0 ? "STRIKING_DISTANCE" : "NOT_INDEXED",
      targetModule: TARGET_MODULES.SELAHIM_ADSENSE_APPROVAL,
      riskClass: "GATE_STRENGTHEN",
      proposal:
        "aipick watchout·approval_plan_prompt_lines에 '검색 질의를 H2에서 직답' 문구를 가산 제안. D2 밴드·D1 B' 제휴 상한·_PROMO는 변경 대상 아님(오너 결정 사항). 게이트 완화 없음.",
      evidence: {
        cohort: majorityCohort(items),
        slugs: [...new Set([...slugs, ...notIndexed.map((i) => i.slug)])].slice(0, 20),
        queries,
        metrics: {
          lowCtrPosts: lowCtr.length,
          strikingDistancePosts: striking.length,
          notIndexedPosts: notIndexed.length,
        },
      },
    });
  }

  return list;
}

/**
 * Drop any candidate that tries to relax a gate. Blocked records are kept
 * in the audit list only (never in improvementCandidates).
 */
export function sanitizeCandidates(candidates) {
  const accepted = [];
  const blocked = [];
  for (const candidate of candidates ?? []) {
    if (!candidate || typeof candidate !== "object") continue;
    if (candidate.gateRelaxation === true) {
      blocked.push({
        id: candidate.id ?? null,
        signal: candidate.signal ?? null,
        targetModule: candidate.targetModule ?? null,
        gateRelaxation: true,
        reason: "BLOCKED_GATE_RELAXATION",
      });
      continue;
    }
    if (!RISK_CLASSES.has(candidate.riskClass)) {
      accepted.push({ ...candidate, riskClass: "NEEDS_OWNER_DECISION" });
      continue;
    }
    accepted.push(candidate);
  }
  return { accepted, blocked };
}

/**
 * Build data/automation/performance-learning.json.
 *
 * @param {{
 *   snapshot: Record<string, any>,
 *   snapshotSha256?: string | null,
 *   now?: Date,
 * }} input
 */
export function buildPerformanceLearning(input) {
  const snapshot = input.snapshot ?? {};
  const now = input.now ?? new Date();
  const generatedAt = now.toISOString();
  const mode = determineLearningMode(snapshot);
  const signals = deriveSignals(snapshot);
  const rawCandidates = buildImprovementCandidates({
    signals,
    snapshot,
    snapshotSha256: input.snapshotSha256 ?? null,
    createdAt: generatedAt,
  });
  const { accepted, blocked } = sanitizeCandidates(rawCandidates);

  return {
    schema: LEARNING_SCHEMA,
    generatedAt,
    snapshotGeneratedAt: snapshot.generatedAt ?? null,
    snapshotSha256: input.snapshotSha256 ?? null,
    mode,
    cohorts: snapshot.cohorts ?? {},
    thresholds: { ...THRESHOLDS },
    policy: {
      autoApply: false,
      topicWeightApplied: false,
      gateRelaxation: false,
      modeNote:
        mode === MODES.COLLECTING
          ? "COLLECTING: signals are recorded, but topic weights, lessons and candidate auto-application stay at 0 until minimum sample is met."
          : "ACTIVE: signals meet minimum sample; proposals still require PR review.",
      candidateRule: "gateRelaxation=true candidates are dropped as BLOCKED_GATE_RELAXATION.",
    },
    signals,
    improvementCandidates: accepted,
    blockedCandidates: blocked,
    cohortOutcomes: [],
    cohortOutcomesNote:
      "Empty until a cohort's post-rewrite window is complete (rewrittenAt + GSC lag 3d + 14d window). Empty is not 'no effect'.",
    claims: {
      performanceInferred: false,
      causalClaim: false,
      revenueAllocatedToPosts: false,
      observedDeltaNotCausal: true,
    },
  };
}
