# Pipeline Guardian Changelog

All changes under `scripts/lib/guardian/` require owner approval before commit.

Record **impact on other modules** when proposing a change.

## 2026-12-28 — Meta pages allowed link-free (몰리 정정 · selahim_platform#780 `issuecomment-8146482089`)

**Approved:** 몰리 정정 2026-12-28 18:57 KST (`selahim_platform#780` `issuecomment-8146482089`, 형님 확인 · `issuecomment-8146630933` 재확인) — 소개·메타 페이지는 제휴 링크 없이 허용, provider 키는 자동 보충용이라 필수 아님. 기존 “형님 결정 전 Draft까지만·머지/배포 금지” 기준은 대체됨.

**Changed:** `scripts/lib/affiliate-products.mjs` (`auditAffiliateMonetization`)

- `isMetaTopicAffiliateSkip()` 대상(`topicId: meta-…` 및 미등록 교차 카테고리 scenario-guide)은 0-link를 draft/publish 어느 단계에서도 막지 않는다(에러·경고 모두 없음). meta 주제는 enrichment가 의도적으로 skip되어 링크 0개가 정상 상태이기 때문이다.
- 링크가 이미 들어 있는 meta 글은 종전대로 D1 B' 검사(상한 2개·상단 대가성 고지·`rel="sponsored"`)를 받는다.
- 비meta 주제의 0-link publish 게이트(키 설정 시 에러, draft 경고)는 변경 없음.

**Impact:** `scripts/lib/guardian/publish-integrity.mjs` → `auditAffiliateMonetization` 경유로 publish-slot(`publish-draft.mjs`)과 `check-integrity.mjs`에 반영. meta 버퍼 초안 5편 중 링크 0개로 막혀 있던 4편이 게이트를 통과함. `scripts/test/affiliate-products.test.mjs` 25d를 새 기준으로 갱신하고 비meta 0-link 대조군 테스트를 추가. `docs/CONTENT_STANDARDS.md` 제휴 항목에 meta 링크 없음 허용·provider 키 선택 사항 명시.

## 2026-12-25 — D1 B' + D2 approval contract gate for aipick (#780 P0-1c)

**Approved:** 형님(구주형 님) 이슈 #780 1단계 P0-1c (2026-12-24 23:42 KST 지시) · 감사 문서 `selahim_v2_issue780_stage1_audit_2026-12-25.md` §2 A-P0-2 / §5 P0-1c. 2026-12-25 검수 승인 조건: 게이트 완화 0줄 — `APPROVAL_BPRIME_PROMO_RE` 오탐 정교화는 별도 P1-1 PR.

**Changed:** `scripts/lib/guardian/publish-integrity.mjs`

- D2 H2 band `5–9` (`AIPICK_D2_H2_MIN/MAX`, `evaluateAipickH2Band`) — blocking for new/publish-target drafts (`isAipickApprovalContractTarget`), non-blocking `advisories` for already-published legacy posts; `--strict-v2` forces blocking on every slug.
- `verifyPostIntegrity` / `runPublishIntegrityGate` accept `strictV2`, return and print `advisories` (never counted in `ok` / `integrityIssuesFlat`).

**Changed:** `scripts/lib/affiliate-products.mjs`

- `auditAffiliateMonetization()` now enforces D1 B' for contract targets: ≤2 affiliate links per article, promo wording block (`AIPICK_D1_BPRIME_PROMO_RE`, identical to selahim `APPROVAL_BPRIME_PROMO_RE`), disclosure above the first affiliate link. Legacy published posts get `advisories` only. Returns `{ errors, warnings, advisories }`.
- Enrichment cap for non-model profiles lowered 3 → 2 (`AIPICK_D1_BPRIME_MAX_AFFILIATE_LINKS`) so injected listings match the D1 B' link cap.

**Changed:** `scripts/check-integrity.mjs` (`--strict-v2`), `scripts/automation/posts-fs.mjs` (`validatePostFiles` passes `strictV2`), `scripts/automation/writer-system-prompt.mjs` (hard-limit numbers 5–9 H2, ≤2 links, blocked promo tokens), `scripts/lib/guardian/index.mjs` (new exports).

**Impact:** publish-slot (`validatePostFiles` → `runPublishIntegrityGate`) and draft/replenish gates now block new drafts that violate D2/B'. No gate is relaxed; legacy published corpus findings are advisory only. The 4 queued 2026-12-24 drafts (H2 12–14, `Buy now`/`지금 구매`) fail the new contract until content is fixed.

## 2026-12-23 — Affiliate monetization gate (owner directive: 에픽 제휴 링크·공식 이미지 누락 원인 조치)

**Approved:** 형님(구주형 님) 이메일 지시 2026-12-23 12:03 KST — 에픽(aipick.shop) 발행글에 쿠팡·알리 제휴 링크/이미지가 붙지 않는 원인 파악·조치 및 글 구조 개선.

**Added:**

- `scripts/lib/affiliate-products.mjs` — official Coupang Partners Open API (KO) / AliExpress affiliate product query API (EN) client, relevance filter, deterministic insertion of a `Where to buy / 구매 정보` section with partner-issued links + official product images + top disclosure, and `auditAffiliateMonetization()`.
- `scripts/automation/publish-draft.mjs` + `scripts/automation/run-cursor-replenish.mjs` — enrich drafts before Gemini pre-review / cover fetch; cover selection now prefers the official partner product photo (after manufacturer press kit) over stock (`scripts/lib/cover-image.mjs`).
- `.env.example` — affiliate key names; GitHub Actions wiring of the six secrets is kept in a follow-up patch (the connected GitHub App / PAT cannot push workflow-file edits).

**Changed:** `scripts/lib/guardian/publish-integrity.mjs` (`verifyPostIntegrity`) now calls `auditAffiliateMonetization()`:

- publish phase with partner keys configured: a candidate with 0 Coupang/AliExpress links, or links without a top disclosure or `rel="sponsored"`, is blocked;
- draft phase: zero links is only a warning (enrichment runs after the writer);
- without partner keys nothing is blocked (fail-open until GitHub Secrets are added).

**Impact:** existing publisher gate behaviour is unchanged for posts that already carry proper partner links (94 existing posts re-checked offline). No gate is relaxed.

## 2026-12-21 — SERP page 1–2 reader-value module (owner directive: 구글 SERP 벤치마크 반영)

**Approved:** 형님(구주형 님) 이메일 지시 2026-12-21 21:36 KST — 셀라힘 v2 수익용·승인용 글쓰기 모듈과 aipick 글쓰기 모듈 고도화.

**Added:**

- `scripts/lib/guardian/serp-insight.mjs` — `SERP_EVIDENCE_GUIDE`, `SERP_EVIDENCE_USER_RULES`, `extractSerpPatterns()`, `auditSerpAlignment()`. Captures the 10 reader-value signals shared by Google page 1–2 editorial results (quick answer, dated table footnote, decision order, situation→pick table, why roundups disagree, weakness/skip-if, common mistakes, worked cost math, dated third-party check, no fake experience).
- `serp-benchmark.mjs` — stores `serpPatterns` in the cache payload/outline; `synthesizeUniqueOutline()` no longer inserts an `Analysis methodology` H2 (that lives on /about) and instead adds `How to choose by use case` and `Common mistakes and who should skip`.

**Impact:** `scripts/automation/writer-system-prompt.mjs`, `scripts/automation/prompts.mjs`, `scripts/lib/guardian/content-strategy.mjs` (prompt text only). No existing gate is relaxed; integrity/publish gates unchanged. No API breaks — existing exports keep their signatures; `guardian/index.mjs` adds new exports.

## 2026-12-20 — Both-locale completion gate + Gemini pre-publish review gate (owner-approved)

**Approved:** 형님 승인 2026-12-20 11:16 KST (aipick 자동발행 파이프라인: 하루 4편 + 옛 초안 1편, 52–180분 랜덤 텀, 제미나이 검수).

**Added (publish phase, drafts only — `data.draft === true`):**

- `auditPostLocaleCompletion` (`scripts/lib/post-completion.mjs`): blocks publish candidates whose `en.md` or `ko.md` is still a stub / "edition in preparation" / has too few sections or too-short body.
- `evaluateGeminiReviewGate` (`scripts/lib/gemini-review-cache.mjs`): requires a passing Gemini review cached at `data/automation/gemini-review/<slug>.json` whose SHA-256 content hash (en+ko title/description/body + prompt version) matches the current files.
- `skipGeminiReview` option on `runPublishIntegrityGate` / `verifyPostIntegrity` lets `publish-draft.mjs` run repairs first, then request the review, then run the final strict verify.

**Impact:** `scripts/automation/publish-draft.mjs` (calls the review before the final gate), `scripts/automation/posts-fs.mjs` (passes `skipGeminiReview`), admin manual publish (`lib/admin-actions.ts` → `runPublishIntegrityGate` publish phase now requires a passing review for drafts). Published posts (`draft: false`) and draft-phase audits (`check-integrity --draft`) are unaffected. No API breaks — existing exports keep their signatures.

## 2026-08-11 — Description trim must write frontmatter

**Root cause:** `repairPostLocale` trimmed long SEO descriptions in memory and logged a repair, but only assigned `data[key]` when a typo fix also changed the string — so length gates still failed.

**Fixed:** Persist any change from trim and/or typo repair back to frontmatter.

**Impact:** Draft/publish integrity repair for `description` (and other string keys in the same loop).

**Root cause:** `repairPost` only rewrote Related guides when `postIndex.has(slug)`, but the published index never contains brand-new draft slugs — so LLM drafts kept fake `/blog/...` links and failed integrity.

**Fixed:** Always run `repairRelatedGuidesInBody` for non-exempt posts (draft or published).

**Impact:** `publish-integrity.mjs` repair path; DeepSeek/OpenAI replenish drafts. No API breaks.

## 2026-07-06 — Topic inference fix (laptop duplicate draft)

**Root cause:** Published `2026-laptops-buying-guide` lacked `topicId`, so coverage treated slug as topic id — `laptops` looked uncovered and a second draft was allowed.

**Fixed:** `infer-post-topic.mjs` slug segment matching + laptop/usb-c/webcam rules; `topicId: laptops` on buying guide; draft gate calls `validateReplenishTopicUnique`; removed duplicate `2026-laptops-head-to-head` draft.

**Impact:** `topic-coverage`, `pickTopic`, replenish validation, publish-integrity. No API breaks.

## 2026-07-06 — Korean Hanja forbidden + typo repair

**Added:** `CJK_HANJA_RE`, `HANJA_AUTO_FIXES` in `content-policy.mjs` — Korean posts must use Hangul only; known Hanja auto-repaired on publish/draft save; `독찴적` → `독창적` typo fix.

**Impact:** `content-quality.mjs` (validate-post Hanja gate), `automation/prompts.mjs`, `publish-integrity.mjs` (existing `repairContentPolicyText` path). No breaking API changes.

## 2026-07-03 — Phase 1: Pipeline Guardian

**Approved:** 1-B, 2-B, 3-C, 5-C, 6-A (deferred render), 11-B

**Moved into guardian:**

| Module | Role |
| --- | --- |
| `editorial-standards.mjs` | Methodology blocks, misleading-source patterns, title rules |
| `content-policy.mjs` | Google/AdSense forbidden phrases, typo repair |
| `automation-guard.mjs` | No overwrite published slugs, replenish validation |
| `publish-integrity.mjs` | Draft/publish integrity gate + auto-repair |

**Backward compatibility:** `scripts/lib/*.mjs` shims re-export from `guardian/`.

**Impact:**

- `content-quality.mjs` — imports editorial-standards + content-policy via guardian paths
- `posts-fs.mjs`, `check-integrity.mjs`, `daily-content-audit-runner.mjs` — unchanged import paths (shims)
- `run-cursor-replenish.mjs` — unchanged import paths (shims)
- `lib/admin-actions.ts` — unchanged dynamic import path (shim)

**Not yet in guardian (Phase 2 render):**

- Blog post metadata builder (`lib/guardian/meta.ts`)
- JSON-LD public API wrap
- Article chrome (share bar, publication tagline placement)

## 2026-07-04 — SEO hybrid content strategy (pipeline)

**Added:**

| Module | Role |
| --- | --- |
| `content-strategy.mjs` | A/B writing mode (stable vs benchmark), 50:50 sliding window, tone rotation, strategy log |
| `serp-providers.mjs` | Pluggable SERP backends (default: Serper.dev) |
| `serp-benchmark.mjs` | Serper-backed search, SERP cache, outline synthesis, originality gates |

**Impact:**

- `cursor-draft-request.mjs` — async queue with `prepareDraftStrategy`, benchmark outline in request JSON
- `run-cursor-replenish.mjs` — benchmark outline in Cursor prompt; records strategy on success
- `publish-draft.mjs` — awaits async replenish queue
- `prompts.mjs` / `generate-draft.mjs` — OpenAI fallback supports benchmark outline
- GHA workflows — `SERPER_API_KEY` secret (replaces Google Custom Search keys)
- `data/automation/serp-cache/`, `content-strategy-log.json` — runtime artifacts

**Env:** `.env` — `SERPER_API_KEY`, optional `SERP_PROVIDER=serper`

## 2026-07-04 — Serper.dev migration (SERP provider)

**Changed:** `serp-benchmark.mjs` now uses `serp-providers.mjs` (default `serper`) instead of Google Custom Search JSON API (closed to new GCP projects).

**Env:** `SERPER_API_KEY` replaces `AIPICK_SEARCH_API_KEY` + `GOOGLE_CX`.

## 2026-07-10 — GFM tilde repair (dollar approx + ranges)

**Changed:** `markdown-gfm-tilde.mjs` — also fixes `~$100` / `$90~$120` pairs that caused accidental `<del>` strikethrough; shields `~{{` liveData placeholders; locale-aware `about` / `약` prefix.

**Impact:** `repairPostLocale` + `scan-gfm-tilde.mjs --repair`; publish draft enforces `MIN_PUBLISH_GAP_HOURS` between same-day posts.

## 2026-07-05 — GFM tilde range repair

**Added:** `markdown-gfm-safe.mjs` — auto-replace `4~6` style ranges with en-dash in `repairPostLocale` to prevent accidental GFM strikethrough (`<del>`).

## 2026-07-04 — SERP editorial filter + keyword suffix

**Added:** `serp-filters.mjs` — shopping-mall domain exclusion, blog/editorial priority, B-type keyword suffix (`후기`, `장단점`, etc.).

**Impact:** `serp-benchmark.mjs` filters Coupang/Himart/etc.; cache stores `filterStats` + `domains`.
