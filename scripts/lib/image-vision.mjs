/**
 * Optional OpenAI vision scoring — OFF unless IMAGE_VISION=1.
 * Cover selection uses Pexels / Pixabay / Unsplash alt+tags, not this module.
 */

const OPENAI_CHAT = "https://api.openai.com/v1/chat/completions";
const VISION_MODEL = process.env.OPENAI_VISION_MODEL ?? "gpt-4o-mini";
const VISION_MIN_SCORE = Number(process.env.IMAGE_VISION_MIN_SCORE ?? 8);
const VISION_CANDIDATE_LIMIT = Number(process.env.IMAGE_VISION_CANDIDATE_LIMIT ?? 12);

const REASON_REJECT_PATTERN =
  /\b(vacuum|robot vacuum|clock|watch|wristwatch|airplane|aircraft|tablet|laptop|bedroom|wrong|unrelated|snow|snowy|winter|blizzard|ice|ski|cold weather|musician|busker|guitar|concert|street performer|crowd|headphones|earbuds|earphone)\b/i;

/** Words too generic to prove a stock photo is about the post's product. */
const TOPIC_GENERIC_TOKENS = new Set([
  "review",
  "reviews",
  "guide",
  "guides",
  "best",
  "top",
  "buying",
  "checklist",
  "explainer",
  "scenario",
  "scenarios",
  "head",
  "comparison",
  "compare",
  "photo",
  "photos",
  "image",
  "stock",
  "product",
  "products",
  "home",
  "tech",
  "appliance",
  "appliances",
  "budget",
  "cheap",
  "affordable",
  "summer",
  "winter",
  "spring",
  "fall",
  "new",
  "the",
  "and",
  "for",
  "with",
  "from",
  "this",
  "that",
  "your",
  "vs",
  "how",
  "what",
  "why",
]);

function escapeTopicRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function topicTermHit(blob, term) {
  const t = String(term ?? "").toLowerCase().trim();
  if (!t) return false;
  if (t.length <= 3) {
    return new RegExp(`(?:^|[^a-z0-9])${escapeTopicRegExp(t)}(?:$|[^a-z0-9])`).test(blob);
  }
  if (blob.includes(t)) return true;
  if (t.endsWith("s") && blob.includes(t.slice(0, -1))) return true;
  return blob.includes(`${t}s`);
}

function productKeywordTokens(ctx = {}) {
  const tokens = new Set();
  const add = (source) => {
    for (const raw of String(source ?? "").toLowerCase().split(/[^a-z0-9]+/)) {
      if (raw.length < 2) continue;
      if (TOPIC_GENERIC_TOKENS.has(raw)) continue;
      if (/^20\d{2}$/.test(raw)) continue;
      tokens.add(raw);
    }
  };
  for (const keyword of ctx.productKeywords ?? []) add(keyword);
  // Korean-only keyword lists (e.g. raw tags) produce no Latin tokens — fall
  // back to the English slug so the gate still checks the product subject.
  if (tokens.size === 0 && ctx.slug) add(ctx.slug);
  return [...tokens];
}

/**
 * Deterministic topic-match gate that always runs (no API key needed).
 * A candidate passes only when its provider alt/tags avoid negative/forbidden
 * subjects AND mention at least one required product anchor (when the post has
 * anchors) as well as at least one concrete product keyword token (when known).
 * This is what stops off-topic stock photos (e.g. a camera for a keyboard post)
 * from being selected even when OpenAI vision is off.
 *
 * @param {string} metadata — provider alt/tags (never the search query)
 * @param {{ productKeywords?: string[], requiredAnchors?: string[], negativeTags?: string[], forbiddenSubjects?: string[] }} ctx
 * @returns {{ ok: boolean, matchedAnchors: string[], matchedTokens: string[], reason: string }}
 */
export function evaluateTopicMatch(metadata, ctx = {}) {
  const blob = String(metadata ?? "").toLowerCase().trim();
  if (!blob) {
    return { ok: false, matchedAnchors: [], matchedTokens: [], reason: "empty metadata" };
  }

  const negatives = [...(ctx.negativeTags ?? []), ...(ctx.forbiddenSubjects ?? [])];
  for (const term of negatives) {
    const t = String(term ?? "").toLowerCase().trim();
    if (t.length < 3) continue;
    if (topicTermHit(blob, t)) {
      return { ok: false, matchedAnchors: [], matchedTokens: [], reason: `forbidden:${t}` };
    }
  }

  const anchors = [...new Set((ctx.requiredAnchors ?? []).map((a) => String(a ?? "").toLowerCase().trim()).filter(Boolean))];
  const matchedAnchors = anchors.filter((a) => topicTermHit(blob, a));
  if (anchors.length > 0 && matchedAnchors.length === 0) {
    return {
      ok: false,
      matchedAnchors,
      matchedTokens: [],
      reason: `no product anchor (${anchors.slice(0, 4).join(", ")}) in alt/tags`,
    };
  }

  const tokens = productKeywordTokens(ctx);
  const matchedTokens = tokens.filter((t) => topicTermHit(blob, t));
  if (tokens.length > 0 && matchedTokens.length === 0) {
    return {
      ok: false,
      matchedAnchors,
      matchedTokens,
      reason: `no product keyword (${tokens.slice(0, 4).join(", ")}) in alt/tags`,
    };
  }

  return { ok: true, matchedAnchors, matchedTokens, reason: "topic-match" };
}

export function passesTopicMatch(metadata, ctx = {}) {
  return evaluateTopicMatch(metadata, ctx).ok;
}

export function visionSelectionEnabled() {
  const optedIn = /^(1|true|yes)$/i.test(String(process.env.IMAGE_VISION ?? "").trim());
  return optedIn && Boolean(process.env.OPENAI_API_KEY?.trim());
}

export function visionMinScore() {
  return VISION_MIN_SCORE;
}

export function visionReasonRejected(reason) {
  if (!reason) return false;
  return REASON_REJECT_PATTERN.test(reason);
}

/**
 * @param {string} imageUrl - thumbnail, full image URL, or data: URI
 * @param {{ title?: string, productLabel: string, negativeTags: string[], forbiddenSubjects?: string[], detail?: 'low' | 'high' }} ctx
 * @returns {Promise<{ score: number, reason: string }>}
 */
export async function scoreImageRelevanceWithVision(imageUrl, ctx) {
  const apiKey = process.env.OPENAI_API_KEY?.trim();
  if (!apiKey) {
    return { score: -1, reason: "vision disabled" };
  }

  const negatives = (ctx.negativeTags ?? []).slice(0, 20).join(", ");
  const forbidden = (ctx.forbiddenSubjects ?? []).slice(0, 12).join(", ");
  const seasonReject = (ctx.seasonContext?.sceneReject ?? []).slice(0, 10).join(", ");
  const seasonLabel = ctx.seasonContext?.season ?? "none";
  const detail = ctx.detail ?? "low";
  const prompt = `You are a strict stock-photo reviewer for a product review blog cover.

Article title: ${ctx.title ?? "n/a"}
Editorial season: ${seasonLabel}
REQUIRED visible subject: ${ctx.productLabel}
FORBIDDEN subjects (score 0-2 if any are the main focus): ${forbidden || negatives || "wrong product, unrelated objects"}
Also reject: ${negatives}
${seasonReject ? `Season mismatch — score 0-3 if scene shows: ${seasonReject}` : ""}

Rules:
- Score 9-10 ONLY if the REQUIRED product itself is clearly the main focus (product cut / close-up / lifestyle with product dominant) AND the scene matches the editorial season.
- Score 0-2 if people/musicians/buskers/guitarists/concert crowds are the main subject and the product is only a prop or background (e.g. street musician with a speaker).
- Score 0-2 if you see the wrong vacuum type: a round autonomous robot vacuum when REQUIRED is a cordless stick/handheld vacuum, or an upright stick vacuum when REQUIRED is a robot vacuum.
- Score 0-2 if you see clock, wristwatch, airplane, bedroom without the product, snow/winter scene on a summer article, headphones/earbuds when REQUIRED is a portable speaker, or any forbidden/wrong device.
- A cordless stick vacuum is NOT a robot vacuum (round puck on floor). A robot vacuum is NOT a stick/upright handheld unit.
- For portable/bluetooth speakers: the speaker body must be the clear hero — reject lifestyle scenes where instruments or performers dominate.

Reply ONLY JSON: {"score": number, "reason": "max 12 words"}`;

  const response = await fetch(OPENAI_CHAT, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: VISION_MODEL,
      temperature: 0,
      max_tokens: 80,
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: prompt },
            { type: "image_url", image_url: { url: imageUrl, detail } },
          ],
        },
      ],
    }),
  });

  if (!response.ok) {
    const body = await response.text();
    throw new Error(`OpenAI vision ${response.status}: ${body.slice(0, 200)}`);
  }

  const data = await response.json();
  const raw = data.choices?.[0]?.message?.content ?? "";
  const match = raw.match(/\{[\s\S]*\}/);
  if (!match) return { score: 0, reason: "parse failed" };

  try {
    const parsed = JSON.parse(match[0]);
    const score = Number(parsed.score);
    return {
      score: Number.isFinite(score) ? Math.max(0, Math.min(10, score)) : 0,
      reason: String(parsed.reason ?? "").slice(0, 120),
    };
  } catch {
    return { score: 0, reason: "invalid json" };
  }
}

/**
 * @param {Buffer} buffer
 * @param {{ title?: string, productKeywords: string[], negativeTags: string[], forbiddenSubjects?: string[] }} ctx
 */
export async function verifyDownloadedImage(buffer, ctx) {
  const base64 = buffer.toString("base64");
  const dataUrl = `data:image/jpeg;base64,${base64}`;
  const productLabel = ctx.productKeywords.slice(0, 3).join(" / ");
  return scoreImageRelevanceWithVision(dataUrl, {
    title: ctx.title,
    productLabel,
    negativeTags: ctx.negativeTags,
    forbiddenSubjects: ctx.forbiddenSubjects,
    seasonContext: ctx.seasonContext,
    detail: "high",
  });
}

/**
 * Rank candidates with vision; preserves textScore on each item.
 * @param {Array<{ imageUrl: string, thumbUrl?: string, textScore?: number, provider: string, assetId: string | number }>} candidates
 * @param {{ title?: string, productKeywords: string[], negativeTags: string[], forbiddenSubjects?: string[] }} ctx
 */
export async function rankCandidatesWithVision(candidates, ctx) {
  if (!visionSelectionEnabled() || candidates.length === 0) {
    return candidates.map((c) => ({ ...c, visionScore: null, visionReason: null }));
  }

  const productLabel = ctx.productKeywords.slice(0, 3).join(" / ");
  const pool = candidates.slice(0, VISION_CANDIDATE_LIMIT);
  const ranked = [];

  for (const candidate of pool) {
    const thumb = candidate.thumbUrl || candidate.imageUrl;
    try {
      const { score, reason } = await scoreImageRelevanceWithVision(thumb, {
        title: ctx.title,
        productLabel,
        negativeTags: ctx.negativeTags,
        forbiddenSubjects: ctx.forbiddenSubjects,
        seasonContext: ctx.seasonContext,
        detail: "low",
      });
      ranked.push({
        ...candidate,
        visionScore: score,
        visionReason: reason,
      });
      console.log(
        `  vision ${candidate.provider}:${candidate.assetId} → ${score}/10 (${reason})`,
      );
    } catch (error) {
      console.warn(
        `  vision failed ${candidate.provider}:${candidate.assetId}: ${error.message}`,
      );
      ranked.push({
        ...candidate,
        visionScore: 0,
        visionReason: error.message,
      });
    }
  }

  return ranked.sort((a, b) => {
    const va = a.visionScore ?? -1;
    const vb = b.visionScore ?? -1;
    if (vb !== va) return vb - va;
    return (b.textScore ?? 0) - (a.textScore ?? 0);
  });
}

export function pickVisionWinner(ranked) {
  const withVision = ranked.filter((c) => typeof c.visionScore === "number" && c.visionScore >= 0);
  if (withVision.length === 0) return null;

  const passing = withVision.filter(
    (c) =>
      c.visionScore >= VISION_MIN_SCORE && !visionReasonRejected(c.visionReason),
  );
  if (passing.length > 0) return passing[0];

  return null;
}
