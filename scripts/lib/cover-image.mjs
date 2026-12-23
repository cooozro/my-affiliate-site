import fs from "fs";
import path from "path";
import crypto from "crypto";
import {
  buildCoverAlts,
  buildCoverFilename,
  buildBodyFilename,
  BLOCKED_ASSET_IDS,
  CURATED_SLUG_ASSETS,
  resolveImageContext,
  scoreImageRelevance,
  passesVacuumTypeAltGate,
  isRobotVacuumAsset,
  vacuumTopicMode,
  isPortableSpeakerTopic,
  VACUUM_TEXT_MIN_SCORE,
  DEFAULT_TEXT_MIN_SCORE,
  SPEAKER_TEXT_MIN_SCORE,
} from "./image-query.mjs";
import {
  evaluateTopicMatch,
  passesTopicMatch,
  pickVisionWinner,
  rankCandidatesWithVision,
  verifyDownloadedImage,
  visionMinScore,
  visionReasonRejected,
  visionSelectionEnabled,
} from "./image-vision.mjs";
import {
  assetKey,
  hashBuffer,
  hashImageContent,
  isImageUsed,
  loadImageRegistry,
  registerUsedImage,
  saveImageRegistry,
  syncImageRegistryFromPosts,
} from "./used-images.mjs";
import {
  fetchPressKitImages,
  parseModelsFromTitle,
} from "./press-kit-images.mjs";
import { passesModelDeepDiveCandidate } from "./model-image-gate.mjs";

const PEXELS_SEARCH = "https://api.pexels.com/v1/search";
const PIXABAY_SEARCH = "https://pixabay.com/api/";
const UNSPLASH_SEARCH = "https://api.unsplash.com/search/photos";

const PEXELS_PHOTO = "https://api.pexels.com/v1/photos";

function unsplashAccessKey() {
  return (
    process.env.UNSPLASH_ACCESS_KEY?.trim() ||
    process.env.UNSPLASH_API_KEY?.trim() ||
    ""
  );
}

const TEXT_MIN_SCORE = DEFAULT_TEXT_MIN_SCORE;

function isBlockedAsset(candidate, ctx) {
  const key = `${candidate.provider}:${candidate.assetId}`;
  if (BLOCKED_ASSET_IDS.has(key)) return true;
  if (vacuumTopicMode(ctx?.topicId, ctx?.slug) === "cordless" && isRobotVacuumAsset(candidate.provider, candidate.assetId)) {
    return true;
  }
  return false;
}

function filterBlocked(candidates, ctx) {
  return candidates.filter((c) => !isBlockedAsset(c, ctx));
}

/** Stable numeric hash from slug (provider pick + result offset). */
export function hashSlug(slug, salt = "") {
  const hex = crypto.createHash("sha256").update(`${slug}:${salt}`).digest("hex");
  return parseInt(hex.slice(0, 8), 16);
}

/** Circular fallback order when a provider fails or returns no matching photo. */
export const IMAGE_PROVIDER_FALLBACK_ORDER = ["unsplash", "pexels", "pixabay"];

export function availableImageProviders() {
  const hasKey = {
    unsplash: Boolean(unsplashAccessKey()),
    pexels: Boolean(process.env.PEXELS_API_KEY?.trim()),
    pixabay: Boolean(process.env.PIXABAY_API_KEY?.trim()),
  };
  return IMAGE_PROVIDER_FALLBACK_ORDER.filter((provider) => hasKey[provider]);
}

export function pickImageProvider(slug) {
  const providers = availableImageProviders();
  if (providers.length === 0) return null;
  if (providers.length === 1) return providers[0];
  const idx = hashSlug(slug, "provider") % providers.length;
  return providers[idx];
}

function allProviders(forced) {
  const available = availableImageProviders();
  if (forced && available.includes(forced)) {
    return [forced, ...available.filter((p) => p !== forced)];
  }
  return available;
}

function searchPage(slug, queryIndex, pageOffset = 0) {
  return (hashSlug(slug, `page:${queryIndex}:${pageOffset}`) % 4) + 1 + pageOffset;
}

async function downloadToSlug(slug, imageUrl, filename, rootDir = process.cwd()) {
  const imageResponse = await fetch(imageUrl);
  if (!imageResponse.ok) {
    throw new Error(`Image download failed: ${imageResponse.status}`);
  }

  const buffer = Buffer.from(await imageResponse.arrayBuffer());
  const relativePath = `/images/posts/${slug}/${filename}`;
  const destPath = path.join(rootDir, "public", "images", "posts", slug, filename);
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  fs.writeFileSync(destPath, buffer);

  return { relativePath, buffer, hash: hashBuffer(buffer) };
}

function candidateIsUsed(registry, candidate) {
  return isImageUsed(registry, {
    url: candidate.imageUrl,
    assetKey: candidate.assetKey,
  });
}

function candidateAltText(candidate) {
  return (
    String(candidate?.providerAlt ?? candidate?.relevanceText ?? "").trim() ||
    String(candidate?.searchQuery ?? "")
  );
}

function focusModelFromCtx(ctx) {
  const primary = ctx?.modelPick?.primary;
  if (primary?.brand && primary?.name) return primary;
  if (ctx?.modelPickBrand && ctx?.modelPickName) {
    return {
      brand: ctx.modelPickBrand,
      name: ctx.modelPickName,
      id: ctx.modelPickId,
    };
  }
  return null;
}

function rankText(candidates, ctx) {
  const anchors = ctx.requiredAnchors ?? [];
  const focusModel = focusModelFromCtx(ctx);
  const role = ctx.modelImageRole === "body" ? "body" : "cover";
  return candidates
    .filter((candidate) => {
      const altText =
        String(candidate.providerAlt ?? candidate.relevanceText ?? "").trim() ||
        String(candidate.searchQuery ?? "");
      // Deterministic topic-match gate (always on, no vision key required):
      // the provider's own alt/tags must name the post's product, not just match
      // the search query text.
      if (
        !(
          passesTopicMatch(altText, ctx) &&
          passesVacuumTypeAltGate(altText, ctx.topicId, ctx.slug)
        )
      ) {
        return false;
      }
      if (focusModel && ctx.contentProfile === "model-deep-dive") {
        const gate = passesModelDeepDiveCandidate(candidate, focusModel, { role });
        if (!gate.ok) return false;
      }
      return true;
    })
    .map((candidate) => {
      const altBlob = (
        String(candidate.providerAlt ?? candidate.relevanceText ?? "").trim() ||
        String(candidate.searchQuery ?? "")
      ).toLowerCase();
      let textScore = scoreImageRelevance(
        String(candidate.providerAlt ?? candidate.relevanceText ?? "").trim() ||
          String(candidate.searchQuery ?? ""),
        ctx.productKeywords,
        ctx.negativeTags,
        ctx.seasonContext,
        ctx.topicId,
        ctx.slug,
      );
      for (const anchor of anchors) {
        const a = anchor.toLowerCase();
        if (a.length >= 4 && altBlob.includes(a)) {
          textScore += 5;
          break;
        }
      }
      if (focusModel) {
        const brand = String(focusModel.brand || "").toLowerCase();
        const name = String(focusModel.name || "").toLowerCase();
        if (brand && altBlob.includes(brand)) textScore += 8;
        if (name && altBlob.includes(name)) textScore += 12;
      }
      return {
        ...candidate,
        textScore,
      };
    })
    .filter((c) => {
      // Long keyword phrases rarely appear verbatim in Pexels alts.
      // Token-hit scoring often lands at 4; keep those when no alt-anchors.
      const minScore = anchors.length > 0 ? TEXT_MIN_SCORE : Math.min(TEXT_MIN_SCORE, 4);
      return c.textScore >= minScore;
    })
    .sort((a, b) => b.textScore - a.textScore);
}

async function fetchPexelsCandidates(query, apiKey, slug, queryIndex, ctx, pageOffset) {
  const url = new URL(PEXELS_SEARCH);
  url.searchParams.set("query", query);
  url.searchParams.set("per_page", "30");
  url.searchParams.set("page", String(searchPage(slug, queryIndex, pageOffset)));
  url.searchParams.set("orientation", "landscape");

  const response = await fetch(url, {
    headers: { Authorization: apiKey },
  });
  if (!response.ok) throw new Error(`Pexels API ${response.status}`);

  const data = await response.json();
  return (data.photos ?? [])
    .map((photo) => {
      const imageUrl = photo.src?.large2x || photo.src?.large;
      if (!imageUrl) return null;
      return {
        imageUrl,
        thumbUrl: photo.src?.medium || photo.src?.small || imageUrl,
        assetKey: assetKey("pexels", photo.id),
        providerAlt: photo.alt ?? "",
        relevanceText: photo.alt ?? "",
        credit: `Photo by ${photo.photographer ?? "Pexels"} / Pexels`,
        provider: "pexels",
        assetId: photo.id,
        searchQuery: query,
      };
    })
    .filter(Boolean);
}

async function fetchPexelsPhotoById(photoId, apiKey, query = "curated") {
  const response = await fetch(`${PEXELS_PHOTO}/${photoId}`, {
    headers: { Authorization: apiKey },
  });
  if (!response.ok) throw new Error(`Pexels photo ${photoId}: ${response.status}`);

  const photo = await response.json();
  const imageUrl = photo.src?.large2x || photo.src?.large;
  if (!imageUrl) throw new Error(`Pexels photo ${photoId}: no image URL`);

  return {
    imageUrl,
    thumbUrl: photo.src?.medium || photo.src?.small || imageUrl,
    assetKey: assetKey("pexels", photo.id),
    providerAlt: photo.alt ?? "",
    relevanceText: photo.alt ?? "",
    credit: `Photo by ${photo.photographer ?? "Pexels"} / Pexels`,
    provider: "pexels",
    assetId: photo.id,
    searchQuery: query,
  };
}

async function fetchCuratedCandidates(slug) {
  const curated = CURATED_SLUG_ASSETS[slug] ?? [];
  if (curated.length === 0) return [];

  const apiKey = process.env.PEXELS_API_KEY?.trim();
  if (!apiKey) return [];

  const out = [];
  for (const entry of curated) {
    if (entry.provider !== "pexels") continue;
    try {
      const candidate = await fetchPexelsPhotoById(entry.assetId, apiKey, entry.query ?? "curated");
      if (!isBlockedAsset(candidate, { topicId: slug.includes("cordless-vacuum") ? "cordless-vacuums" : undefined, slug })) out.push(candidate);
    } catch (error) {
      console.warn(`Curated pexels:${entry.assetId} failed: ${error.message}`);
    }
  }
  return out;
}

async function fetchPixabayCandidates(query, apiKey, slug, queryIndex, ctx, pageOffset) {
  const url = new URL(PIXABAY_SEARCH);
  url.searchParams.set("key", apiKey);
  url.searchParams.set("q", query);
  url.searchParams.set("image_type", "photo");
  url.searchParams.set("orientation", "horizontal");
  url.searchParams.set("per_page", "30");
  url.searchParams.set("page", String(searchPage(slug, queryIndex, pageOffset)));
  url.searchParams.set("safesearch", "true");

  const response = await fetch(url);
  if (!response.ok) throw new Error(`Pixabay API ${response.status}`);

  const data = await response.json();
  return (data.hits ?? [])
    .map((hit) => {
      const imageUrl = hit.largeImageURL || hit.webformatURL;
      if (!imageUrl) return null;
      return {
        imageUrl,
        thumbUrl: hit.previewURL || imageUrl,
        assetKey: assetKey("pixabay", hit.id),
        providerAlt: hit.tags ?? "",
        relevanceText: hit.tags ?? "",
        credit: `Photo by ${hit.user ?? "Pixabay"} / Pixabay`,
        provider: "pixabay",
        assetId: hit.id,
        searchQuery: query,
      };
    })
    .filter(Boolean);
}

async function fetchUnsplashCandidates(query, apiKey, slug, queryIndex, ctx, pageOffset) {
  const url = new URL(UNSPLASH_SEARCH);
  url.searchParams.set("query", query);
  url.searchParams.set("per_page", "30");
  url.searchParams.set("page", String(searchPage(slug, queryIndex, pageOffset)));
  url.searchParams.set("orientation", "landscape");
  url.searchParams.set("content_filter", "high");

  const response = await fetch(url, {
    headers: {
      Authorization: `Client-ID ${apiKey}`,
      "Accept-Version": "v1",
    },
  });
  if (!response.ok) throw new Error(`Unsplash API ${response.status}`);

  const data = await response.json();
  return (data.results ?? [])
    .map((photo) => {
      const imageUrl = photo.urls?.regular || photo.urls?.full || photo.urls?.small;
      if (!imageUrl) return null;
      const tagBlob = (photo.tags ?? [])
        .map((t) => t?.title)
        .filter(Boolean)
        .join(", ");
      const alt = [photo.alt_description, photo.description, tagBlob]
        .filter(Boolean)
        .join(" | ");
      const photographer = photo.user?.name ?? "Unsplash";
      return {
        imageUrl,
        thumbUrl: photo.urls?.small || imageUrl,
        assetKey: assetKey("unsplash", photo.id),
        providerAlt: alt,
        relevanceText: alt,
        credit: `Photo by ${photographer} / Unsplash`,
        provider: "unsplash",
        assetId: photo.id,
        searchQuery: query,
        downloadLocation: photo.links?.download_location ?? null,
      };
    })
    .filter(Boolean);
}

function pingUnsplashDownload(downloadLocation, apiKey) {
  if (!downloadLocation || !apiKey) return;
  fetch(downloadLocation, {
    headers: { Authorization: `Client-ID ${apiKey}` },
  }).catch(() => {});
}

function dedupeCandidates(candidates) {
  const seen = new Set();
  const out = [];
  for (const c of candidates) {
    if (seen.has(c.assetKey)) continue;
    seen.add(c.assetKey);
    out.push(c);
  }
  return out;
}

/**
 * Search both providers across queries; return text-ranked unused pool.
 */
async function collectCandidatePool(slug, ctx, registry, options) {
  const available = allProviders(options.provider);
  const providers = options.onlyProvider
    ? available.filter((provider) => provider === options.onlyProvider)
    : available;
  const pageOffsets = options.forceRefresh
    ? [0, 1, 2, 3, 4, 5, 6, 7, 8]
    : [0, 1, 2, 3];

  const raw = [];

  if (!options.skipCurated && (!options.onlyProvider || options.onlyProvider === "pexels")) {
    raw.push(...(await fetchCuratedCandidates(slug)));
  }

  let lastError = null;

  for (let queryIndex = 0; queryIndex < ctx.searchQueries.length; queryIndex++) {
    const query = ctx.searchQueries[queryIndex];
    for (const pageOffset of pageOffsets) {
      for (const provider of providers) {
        try {
          let batch = [];
          if (provider === "pexels" && process.env.PEXELS_API_KEY?.trim()) {
            batch = await fetchPexelsCandidates(
              query,
              process.env.PEXELS_API_KEY.trim(),
              slug,
              queryIndex,
              ctx,
              pageOffset,
            );
          } else if (provider === "pixabay" && process.env.PIXABAY_API_KEY?.trim()) {
            batch = await fetchPixabayCandidates(
              query,
              process.env.PIXABAY_API_KEY.trim(),
              slug,
              queryIndex,
              ctx,
              pageOffset,
            );
          } else if (provider === "unsplash" && unsplashAccessKey()) {
            batch = await fetchUnsplashCandidates(
              query,
              unsplashAccessKey(),
              slug,
              queryIndex,
              ctx,
              pageOffset,
            );
          }
          raw.push(...batch);
        } catch (error) {
          lastError = error;
          console.warn(`${provider} search failed for "${query}": ${error.message}`);
        }
      }
    }
  }

  const deduped = dedupeCandidates(raw);
  const sample = deduped.slice(0, 5).map((c) => `${c.provider}:${String(c.providerAlt ?? "").slice(0, 80)}`);
  console.log(`  sample alts: ${sample.join(" || ")}`);
  const ranked = rankText(deduped, ctx);
  const unused = filterBlocked(ranked, ctx).filter((c) => !candidateIsUsed(registry, c));
  console.log(
    `  pool sizes: raw=${raw.length} ranked=${ranked.length} unused=${unused.length}`,
  );

  return { pool: unused, lastError };
}

async function pickWinnerFromPool(pool, ctx, registry, slug, options) {
  if (pool.length === 0) return null;

  // Topic-match gate runs even when OpenAI vision is off: drop any candidate
  // whose own alt/tags do not name the post's product.
  const topicPool = pool.filter((candidate) => {
    const result = evaluateTopicMatch(candidateAltText(candidate), ctx);
    if (!result.ok) {
      console.warn(
        `  topic-mismatch rejected ${candidate.provider}:${candidate.assetId} (${result.reason})`,
      );
      return false;
    }
    return true;
  });
  if (topicPool.length === 0) {
    console.warn(`  stock APIs: no candidate passed topic-match gate for ${slug}`);
    return null;
  }

  // OpenAI vision is opt-in (IMAGE_VISION=1); text topic-match always applies.
  if (visionSelectionEnabled()) {
    const visionRanked = await rankCandidatesWithVision(topicPool, ctx);
    let winner = pickVisionWinner(visionRanked);

    if (!winner) {
      console.warn(`Vision rejected pool for ${slug} — expanding search`);
      const { pool: widerPool } = await collectCandidatePool(slug, ctx, registry, {
        ...options,
        forceRefresh: false,
        provider: undefined,
        skipCurated: true,
      });
      const extra = widerPool.filter(
        (c) =>
          !topicPool.some((p) => p.assetKey === c.assetKey) &&
          passesTopicMatch(candidateAltText(c), ctx),
      );
      if (extra.length > 0) {
        const extraRanked = await rankCandidatesWithVision(
          [...topicPool.slice(0, 6), ...extra].slice(0, 14),
          ctx,
        );
        winner = pickVisionWinner(extraRanked);
      }
    }
    return winner;
  }

  const vacuumMode = vacuumTopicMode(ctx.topicId, ctx.slug);
  const speakerMode = isPortableSpeakerTopic(ctx.topicId, ctx.slug);
  const minText = vacuumMode
    ? VACUUM_TEXT_MIN_SCORE
    : speakerMode
      ? SPEAKER_TEXT_MIN_SCORE
      : Math.min(DEFAULT_TEXT_MIN_SCORE, 4);
  const strongText = topicPool.filter((c) => c.textScore >= minText);
  const winner = strongText[0] ?? null;
  if (winner) {
    console.log(
      `  stock pick: ${winner.provider}:${winner.assetId} (score ${winner.textScore})`,
    );
  } else {
    console.warn(
      `  stock APIs: no candidate met min score ${minText} for ${slug} — refusing weak/off-topic pick`,
    );
  }
  return winner;
}

export function clearSlugCoverAssets(slug, coverImage, options = {}) {
  const rootDir = options.rootDir ?? process.cwd();

  if (coverImage?.startsWith("/images/posts/")) {
    const filePath = path.join(rootDir, "public", coverImage.replace(/^\//, ""));
    if (fs.existsSync(filePath)) {
      try {
        fs.unlinkSync(filePath);
      } catch {
        /* ignore */
      }
    }
  }

  const dir = path.join(rootDir, "public", "images", "posts", slug);
  if (fs.existsSync(dir)) {
    for (const name of fs.readdirSync(dir)) {
      if (/\.(jpe?g|webp|png)$/i.test(name)) {
        try {
          fs.unlinkSync(path.join(dir, name));
        } catch {
          /* ignore */
        }
      }
    }
  }

  const registry = loadImageRegistry();
  registry.entries = registry.entries.filter((e) => e.slug !== slug);
  saveImageRegistry(registry);
}

function workRoot(options) {
  return options.rootDir ?? process.cwd();
}

/**
 * Prefer manufacturer press-kit / newsroom product cuts when brand+model
 * can be resolved from title or explicit model. Falls back to null so
 * callers continue with Pexels/Pixabay stock.
 */
export async function tryOfficialCoverFirst(slug, queryOrContext, options = {}) {
  const meta =
    typeof queryOrContext === "string" ? { imageQuery: queryOrContext } : (queryOrContext ?? {});
  const title = String(meta.title ?? "");
  const models = [
    ...(meta.modelPick?.primary
      ? [
          {
            id: meta.modelPick.primary.id,
            brand: meta.modelPick.primary.brand,
            name: meta.modelPick.primary.name,
            nameKo: meta.modelPick.primary.nameKo,
          },
        ]
      : []),
    ...parseModelsFromTitle(title),
  ];

  // Deduplicate by id
  const seen = new Set();
  const unique = [];
  for (const m of models) {
    if (!m?.brand || !m?.name) continue;
    const key = (m.id || `${m.brand}-${m.name}`).toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(m);
  }

  for (const model of unique.slice(0, 3)) {
    try {
      const press = await fetchPressKitImages(slug, model, {
        count: 1,
        preferRoles: ["cover", "lifestyle", "detail"],
        rootDir: options.rootDir,
      });
      const cover = press.images?.[0];
      if (!cover?.path) continue;

      console.log(`Cover from official press kit: ${cover.path} (${model.brand} ${model.name})`);
      return {
        coverImage: cover.path,
        coverImageAlt: cover.altEn,
        coverImageAltKo: cover.altKo,
        coverImageCredit: cover.credit,
        coverImageProvider: "press-kit",
        coverImageAssetId: cover.assetId,
        coverImageSourceUrl: cover.sourceUrl,
        imageSearchKeywords: meta.imageSearchKeywords,
      };
    } catch (err) {
      console.warn(`Official cover try failed (${model.brand} ${model.name}): ${err.message}`);
    }
  }
  return null;
}

const AFFILIATE_IMAGE_PROVIDERS = [
  {
    hostSuffix: "ads-partners.coupang.com",
    provider: "coupang-partners",
    credit: "쿠팡 파트너스 공식 상품 이미지",
  },
  {
    hostSuffix: "aliexpress-media.com",
    provider: "aliexpress-affiliate",
    credit: "알리익스프레스 공식 상품 이미지",
  },
];

function affiliateProviderForUrl(url) {
  let host;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
  return (
    AFFILIATE_IMAGE_PROVIDERS.find(
      (entry) => host === entry.hostSuffix || host.endsWith(`.${entry.hostSuffix}`),
    ) ?? null
  );
}

/**
 * Extract official Coupang / AliExpress product image URLs from markdown or HTML body.
 * These are the affiliate API product shots already embedded in a post body.
 */
export function extractAffiliateProductImages(markdown) {
  const text = String(markdown ?? "");
  const out = [];
  const seen = new Set();
  const push = (alt, url) => {
    const cleanUrl = String(url ?? "").trim();
    if (!cleanUrl || seen.has(cleanUrl)) return;
    const meta = affiliateProviderForUrl(cleanUrl);
    if (!meta) return;
    seen.add(cleanUrl);
    out.push({
      url: cleanUrl,
      alt: String(alt ?? "").trim(),
      provider: meta.provider,
      credit: meta.credit,
    });
  };
  for (const m of text.matchAll(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
    push(m[1], m[2]);
  }
  for (const m of text.matchAll(/<img\b[^>]*>/gi)) {
    const tag = m[0];
    const src = tag.match(/\bsrc\s*=\s*["']([^"']+)["']/i)?.[1];
    const alt = tag.match(/\balt\s*=\s*["']([^"']*)["']/i)?.[1];
    if (src) push(alt, src);
  }
  return out;
}

/** Read official affiliate product images from a post's ko/en markdown body. */
export function readAffiliateProductImagesForSlug(slug, rootDir = process.cwd()) {
  const out = [];
  const seen = new Set();
  for (const locale of ["ko", "en"]) {
    const filePath = path.join(rootDir, "content", "posts", slug, `${locale}.md`);
    if (!fs.existsSync(filePath)) continue;
    const raw = fs.readFileSync(filePath, "utf8");
    const body = raw.startsWith("---")
      ? raw.replace(/^---[\s\S]*?\n---\s*/, "")
      : raw;
    for (const item of extractAffiliateProductImages(body)) {
      if (seen.has(item.url)) continue;
      seen.add(item.url);
      out.push(item);
    }
  }
  return out;
}

/**
 * Last-resort cover fallback: when all stock providers fail or return only
 * off-topic photos, download the first official Coupang / AliExpress product
 * image already present in the post body.
 *
 * @param {string} slug
 * @param {ReturnType<typeof resolveImageContext> | Record<string, unknown>} queryOrContext
 * @param {{ rootDir?: string, affiliateImageUrl?: string }} [options]
 */
export async function fetchAffiliateBodyCover(slug, queryOrContext, options = {}) {
  const ctx = resolveImageContext(slug, queryOrContext);
  const rootDir = workRoot(options);
  const candidates = [];
  if (options.affiliateImageUrl) {
    const meta = affiliateProviderForUrl(options.affiliateImageUrl);
    if (meta) {
      candidates.push({
        url: options.affiliateImageUrl,
        alt: "",
        provider: meta.provider,
        credit: meta.credit,
      });
    }
  }
  candidates.push(...readAffiliateProductImagesForSlug(slug, rootDir));
  if (candidates.length === 0) return null;

  const filename = buildCoverFilename(ctx.productKeywords, slug);
  const alts = buildCoverAlts(ctx);
  let registry = syncImageRegistryFromPosts();

  for (const candidate of candidates) {
    try {
      const downloaded = await downloadToSlug(slug, candidate.url, filename, rootDir);
      if (
        isImageUsed(registry, {
          hash: downloaded.hash,
          contentHash: hashImageContent(downloaded.buffer),
        })
      ) {
        fs.unlinkSync(
          path.join(rootDir, "public", downloaded.relativePath.replace(/^\//, "")),
        );
        continue;
      }
      const assetId = downloaded.hash.slice(0, 12);
      registerUsedImage(registry, {
        slug,
        url: candidate.url,
        assetKey: assetKey(candidate.provider, assetId),
        hash: downloaded.hash,
        contentHash: hashImageContent(downloaded.buffer),
        provider: candidate.provider,
      });
      saveImageRegistry(registry);
      registry = loadImageRegistry();

      const altKo =
        /[\uAC00-\uD7A3]/.test(candidate.alt) && candidate.alt.replace(/\s+/g, "").length >= 8
          ? candidate.alt.slice(0, 180)
          : alts.ko;

      console.log(
        `Cover image fallback (affiliate product shot): ${slug} via ${candidate.provider}`,
      );
      return {
        coverImage: downloaded.relativePath,
        coverImageAlt: alts.en,
        coverImageAltKo: altKo,
        coverImageCredit: candidate.credit,
        coverImageProvider: candidate.provider,
        coverImageAssetId: assetId,
        coverImageSourceUrl: candidate.url,
        imageSearchKeywords: Array.isArray(ctx.imageSearchKeywords) ? ctx.imageSearchKeywords : [],
      };
    } catch (error) {
      console.warn(`Affiliate cover fallback failed for ${slug}: ${error.message}`);
    }
  }
  return null;
}

/**
 * Fetch a cover image: official press-kit first, then the post body's official
 * Coupang / AliExpress product image (the owner's 2026-12-21 rule: official
 * partner product photos before stock), then stock providers in circular
 * fallback order (Unsplash → Pexels → Pixabay).
 * Ranking uses each provider's alt/tags + the deterministic topic-match gate.
 */
export async function fetchCoverImage(slug, queryOrContext, options = {}) {
  if (!options.skipOfficial) {
    const official = await tryOfficialCoverFirst(slug, queryOrContext, options);
    if (official) return official;
  }

  if (!options.skipAffiliateBody) {
    const affiliate = await fetchAffiliateBodyCover(slug, queryOrContext, options);
    if (affiliate) return affiliate;
  }

  const ctx = resolveImageContext(slug, queryOrContext);
  const rootDir = workRoot(options);
  let registry = syncImageRegistryFromPosts();

  const providers = allProviders(options.provider);
  if (providers.length === 0) {
    console.warn(
      "No image API keys set — trying affiliate product image fallback from the post body",
    );
  }

  if (options.forceRefresh) {
    const meta =
      typeof queryOrContext === "object" && queryOrContext?.coverImage
        ? queryOrContext.coverImage
        : null;
    clearSlugCoverAssets(slug, meta, options);
    registry = syncImageRegistryFromPosts();
  }

  const filename = buildCoverFilename(ctx.productKeywords, slug);
  const alts = buildCoverAlts(ctx);
  const coverImageAlt = alts.en;
  const coverImageAltKo = alts.ko;

  console.log(`Image search: ${slug}`);
  console.log(`  keywords: ${ctx.productKeywords.join(" | ")}`);
  console.log(`  alt anchors required: ${(ctx.requiredAnchors ?? []).join(", ") || "none"}`);
  console.log(`  queries: ${ctx.searchQueries.slice(0, 4).join(" | ")}`);
  if (ctx.seasonContext?.season) {
    console.log(`  season: ${ctx.seasonContext.season} (scene rejects: ${ctx.seasonContext.sceneReject.slice(0, 4).join(", ")})`);
  }
  console.log(`  stock APIs: ${providers.join(", ")}`);

  // Circular provider fallback: Unsplash → Pexels → Pixabay. Move to the next
  // provider when one errors, returns nothing, or only offers off-topic photos.
  let winner = null;
  let lastError = null;
  for (const provider of providers) {
    const { pool, lastError: providerError } = await collectCandidatePool(
      slug,
      ctx,
      registry,
      { ...options, onlyProvider: provider },
    );
    if (providerError) lastError = providerError;
    if (pool.length === 0) {
      console.warn(`Provider ${provider}: no viable candidates for ${slug} — trying next provider`);
      continue;
    }
    console.log(`  text-ranked pool (${provider}): ${pool.length} unused candidate(s)`);
    winner = await pickWinnerFromPool(pool, ctx, registry, slug, options);
    if (winner) break;
    console.warn(
      `Provider ${provider}: no topic-matched image for ${slug} — trying next provider`,
    );
  }

  if (!winner) {
    console.warn(`No stock API image met the relevance bar for ${slug}`);
    if (lastError) console.warn(lastError.message);
    return null;
  }

  const winnerAlt = winner.providerAlt ?? winner.relevanceText ?? "";
  if (!passesVacuumTypeAltGate(winnerAlt, ctx.topicId, ctx.slug)) {
    console.warn(
      `Winner failed vacuum-type alt gate (${winner.provider}:${winner.assetId}) — aborting ${slug}`,
    );
    return null;
  }

  if (winner.visionScore != null) {
    console.log(
      `  vision pick: ${winner.provider}:${winner.assetId} vision=${winner.visionScore}/10 text=${winner.textScore}`,
    );
  }

  try {
    const downloaded = await downloadToSlug(slug, winner.imageUrl, filename, rootDir);
    if (winner.provider === "unsplash") {
      pingUnsplashDownload(winner.downloadLocation, unsplashAccessKey());
    }

    if (visionSelectionEnabled()) {
      const verify = await verifyDownloadedImage(downloaded.buffer, ctx);
      console.log(
        `  post-download verify: ${verify.score}/10 (${verify.reason})`,
      );
      if (
        verify.score < visionMinScore() ||
        visionReasonRejected(verify.reason)
      ) {
        console.warn(`Post-download vision rejected ${slug} — discarding file`);
        fs.unlinkSync(
          path.join(rootDir, "public", downloaded.relativePath.replace(/^\//, "")),
        );
        return null;
      }
    }

    if (
      isImageUsed(registry, {
        hash: downloaded.hash,
        contentHash: hashImageContent(downloaded.buffer),
      })
    ) {
      console.warn(`Downloaded image already used (file or visual content) — aborting ${slug}`);
      fs.unlinkSync(
        path.join(rootDir, "public", downloaded.relativePath.replace(/^\//, "")),
      );
      return null;
    }

    registerUsedImage(registry, {
      slug,
      url: winner.imageUrl,
      assetKey: winner.assetKey,
      hash: downloaded.hash,
      contentHash: hashImageContent(downloaded.buffer),
      provider: winner.provider,
    });
    saveImageRegistry(registry);

    console.log(
      `Cover image: ${slug} via ${winner.provider} id=${winner.assetId} query="${winner.searchQuery}"`,
    );

    return {
      coverImage: downloaded.relativePath,
      coverImageAlt,
      coverImageAltKo,
      coverImageCredit: winner.credit,
      coverImageProvider: winner.provider,
      coverImageAssetId: winner.assetId,
      coverImageSourceUrl: winner.imageUrl,
      imageSearchKeywords: ctx.imageSearchKeywords,
    };
  } catch (error) {
    console.warn(`Download failed for ${slug}: ${error.message}`);
    return null;
  }
}

/**
 * Fetch additional in-body stock images (same Pexels/Pixabay pipeline).
 * Used by model-deep-dive for 1–2 product-cut / lifestyle figures.
 *
 * @param {string} slug
 * @param {string | Record<string, unknown>} queryOrContext
 * @param {{ count?: number, filenamePrefix?: string, rootDir?: string, provider?: string, skipCurated?: boolean }} [options]
 * @returns {Promise<Array<{ path: string, credit: string, provider: string, assetId: string|number, sourceUrl: string, searchQuery: string }>>}
 */
export async function fetchAdditionalImages(slug, queryOrContext, options = {}) {
  const count = Math.max(1, Math.min(3, options.count ?? 2));
  const prefix = options.filenamePrefix ?? "body";
  const ctx = resolveImageContext(slug, queryOrContext);
  const rootDir = workRoot(options);
  const localeAlts = buildCoverAlts(ctx);
  let registry = syncImageRegistryFromPosts();

  const providers = allProviders(options.provider);
  if (providers.length === 0) {
    console.warn("No image API keys — skip additional body images");
    return [];
  }

  let pool = [];
  for (const provider of providers) {
    const { pool: providerPool } = await collectCandidatePool(slug, ctx, registry, {
      ...options,
      skipCurated: options.skipCurated ?? true,
      onlyProvider: provider,
    });
    pool = providerPool;
    if (pool.length > 0) break;
  }

  if (pool.length === 0) {
    console.warn(`No body-image candidates for ${slug} — trying affiliate product shots`);
    const affiliateImages = readAffiliateProductImagesForSlug(slug, rootDir);
    const fallbackResults = [];
    for (const candidate of affiliateImages.slice(0, count)) {
      try {
        const filename = buildBodyFilename(ctx, fallbackResults.length + 1);
        const downloaded = await downloadToSlug(slug, candidate.url, filename, rootDir);
        const assetId = downloaded.hash.slice(0, 12);
        registerUsedImage(registry, {
          slug,
          url: candidate.url,
          assetKey: assetKey(candidate.provider, assetId),
          hash: downloaded.hash,
          contentHash: hashImageContent(downloaded.buffer),
          provider: candidate.provider,
        });
        saveImageRegistry(registry);
        const altKo =
          /[\uAC00-\uD7A3]/.test(candidate.alt) && candidate.alt.replace(/\s+/g, "").length >= 8
            ? candidate.alt.slice(0, 180)
            : localeAlts.ko;
        fallbackResults.push({
          path: downloaded.relativePath,
          credit: candidate.credit,
          provider: candidate.provider,
          assetId,
          sourceUrl: candidate.url,
          searchQuery: "affiliate-body-fallback",
          providerAlt: candidate.alt,
          relevanceText: candidate.alt,
          altEn: localeAlts.en,
          altKo,
          alt: { en: localeAlts.en, ko: altKo },
        });
      } catch (error) {
        console.warn(`Affiliate body image fallback failed for ${slug}: ${error.message}`);
      }
    }
    return fallbackResults;
  }

  const results = [];
  const usedKeys = new Set();

  for (let i = 0; i < count; i++) {
    const remaining = pool.filter((c) => !usedKeys.has(c.assetKey));
    if (remaining.length === 0) break;

    const winner = await pickWinnerFromPool(remaining, ctx, registry, `${slug}-body-${i}`, {
      ...options,
      skipCurated: true,
    });
    if (!winner) break;
    usedKeys.add(winner.assetKey);

    // Keyword-based filename (no hash): body-{keyword}-N.jpg
    const builtBodyName = buildBodyFilename(ctx, i + 1);
    const filename =
      prefix && prefix !== "body"
        ? builtBodyName.replace(/^body-/, `${prefix}-`)
        : builtBodyName;
    try {
      const downloaded = await downloadToSlug(slug, winner.imageUrl, filename, rootDir);
      if (
        isImageUsed(registry, {
          hash: downloaded.hash,
          contentHash: hashImageContent(downloaded.buffer),
        })
      ) {
        fs.unlinkSync(
          path.join(rootDir, "public", downloaded.relativePath.replace(/^\//, "")),
        );
        continue;
      }

      registerUsedImage(registry, {
        slug,
        url: winner.imageUrl,
        assetKey: winner.assetKey,
        hash: downloaded.hash,
        contentHash: hashImageContent(downloaded.buffer),
        provider: winner.provider,
      });
      saveImageRegistry(registry);
      registry = loadImageRegistry();

      console.log(
        `Body image ${i + 1}: ${slug} via ${winner.provider} id=${winner.assetId}`,
      );

      // Locale-specific alt text: EN uses the provider's English description when
      // usable, KO never copies raw English — it is built from the Korean subject.
      const providerAlt = String(winner.providerAlt ?? winner.relevanceText ?? "").trim();
      const altEn =
        providerAlt && !/[\uAC00-\uD7A3]/.test(providerAlt) && providerAlt.split(/\s+/).length >= 3
          ? providerAlt.slice(0, 180)
          : localeAlts.en;
      const altKo = `${localeAlts.ko} 상세 컷`.slice(0, 180);

      results.push({
        path: downloaded.relativePath,
        credit: winner.credit,
        provider: winner.provider,
        assetId: winner.assetId,
        sourceUrl: winner.imageUrl,
        searchQuery: winner.searchQuery,
        providerAlt,
        relevanceText: winner.relevanceText ?? winner.providerAlt ?? "",
        altEn,
        altKo,
        alt: { en: altEn, ko: altKo },
      });
    } catch (error) {
      console.warn(`Body image download failed: ${error.message}`);
    }
  }

  return results;
}
