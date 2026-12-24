/**
 * Pipeline Guardian — public API (Phase 1).
 *
 * Import automation integrity, policy, and editorial standards only from here
 * or from deprecated shims at scripts/lib/{publish-integrity,content-policy,...}.mjs.
 *
 * Before changing any file in this folder: update GUARDIAN_CHANGELOG.md and get owner approval.
 */

export {
  MISLEADING_SOURCE_PATTERNS,
  FORMULAIC_TITLE_PATTERNS,
  TITLE_STYLE_GUIDE,
  REVIEW_FORMAT_GUIDE,
  METHODOLOGY_BLOCK_KO,
  METHODOLOGY_BLOCK_EN,
} from "./editorial-standards.mjs";

export {
  FORBIDDEN_AD_PATTERNS,
  FORBIDDEN_PHRASES,
  EN_TYPO_FIXES,
  KO_TYPO_FIXES,
  HANGUL_LATIN_TYPO_RE,
  CJK_HANJA_RE,
  HANJA_AUTO_FIXES,
  repairContentPolicyText,
  auditContentPolicyText,
  auditContentPolicyTitle,
  sitePostUrls,
} from "./content-policy.mjs";

export {
  listAllPostSlugs,
  listPublishedPostSlugs,
  isPublishedSlug,
  validateReplenishWrittenSlug,
  validateReplenishTopicUnique,
  removeReplenishSlugArtifacts,
  isRequestTopicStale,
  revertPostSlugFromGit,
  reservedSlugListForPrompt,
  isCoverOnlyAutomationPath,
} from "./automation-guard.mjs";

export {
  INTEGRITY_PHASES,
  AIPICK_D2_H2_MIN,
  AIPICK_D2_H2_MAX,
  evaluateAipickH2Band,
  repairPostLocale,
  repairPost,
  verifyPostIntegrity,
  runPublishIntegrityGate,
  formatIntegrityReport,
  integrityIssuesFlat,
} from "./publish-integrity.mjs";

export {
  WRITING_MODES,
  STRATEGY_WINDOW,
  TARGET_BENCHMARK_RATIO,
  TONE_VARIANTS,
  pickWritingMode,
  pickToneVariant,
  prepareDraftStrategy,
  recordContentStrategy,
  formatOutlineForPrompt,
  getContentStrategyHistory,
  logContentStrategyEvent,
} from "./content-strategy.mjs";

export {
  SERP_DAILY_QUOTA,
  MAX_SERP_PAGES,
  H2_SIMILARITY_MAX,
  SHINGLE_OVERLAP_MAX,
  keywordFromTopic,
  fetchSerpResults,
  fetchSerpPage,
  getSerpData,
  prepareBenchmarkOutline,
  validateOutlineOriginality,
  h2SequenceSimilarity,
  shingleOverlapRatio,
  getSerpQuotaRemaining,
  getSerpProviderName,
  isSerpConfigured,
  enhanceBenchmarkKeyword,
  filterAndRankSerpItems,
} from "./serp-benchmark.mjs";

export { getSerpProvider, listSerpProviders } from "./serp-providers.mjs";

export {
  SERP_INSIGHT_VERSION,
  SERP_ALIGNMENT_MIN_SIGNALS,
  SERP_EVIDENCE_GUIDE,
  SERP_EVIDENCE_USER_RULES,
  extractSerpPatterns,
  auditSerpAlignment,
} from "./serp-insight.mjs";
