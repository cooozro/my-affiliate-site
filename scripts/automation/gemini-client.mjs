/**
 * Shared Gemini (Generative Language API) client for automation scripts.
 *
 * - Primary key:   GEMINI_API_KEY
 * - Fallback key:  GEMINI_FALLBACK_API_KEY  (used automatically when the primary key
 *   fails or hits 429 quota/rate limits)
 * - Preferred model: gemini-3.5-flash-lite (gemini-2.5-flash is retired)
 * - Fallback order skips retired gemini-2.5-flash-lite (404 on generateContent)
 *   and puts gemini-3.1-flash-lite next (verified live when 3.5 is 503).
 *
 * No paid providers are called here. Free-tier Gemini only.
 */

/** Default preferred model — keep in sync with the live model list. */
export const GEMINI_PREFERRED_MODEL = "gemini-3.5-flash-lite";

/** Secondary models tried only if the preferred model is unavailable for a key. */
const GEMINI_FALLBACK_MODELS = [
  "gemini-3.1-flash-lite",
  "gemini-3.6-flash",
];

export function geminiModelCandidates() {
  const override = process.env.GEMINI_MODEL?.trim();
  const models = [override, GEMINI_PREFERRED_MODEL, ...GEMINI_FALLBACK_MODELS].filter(
    Boolean,
  );
  return [...new Set(models)];
}

/**
 * Ordered API keys. Primary (GEMINI_API_KEY) first, then fallback
 * (GEMINI_FALLBACK_API_KEY). Duplicate key values are collapsed.
 */
export function geminiApiKeys() {
  const candidates = [
    { role: "primary", key: process.env.GEMINI_API_KEY?.trim() },
    { role: "fallback", key: process.env.GEMINI_FALLBACK_API_KEY?.trim() },
  ];
  const seen = new Set();
  const out = [];
  for (const item of candidates) {
    if (!item.key || seen.has(item.key)) continue;
    seen.add(item.key);
    out.push(item);
  }
  return out;
}

export function hasGeminiApiKey() {
  return geminiApiKeys().length > 0;
}

/** Extract first balanced JSON object; ignore trailing prose after it. */
export function extractJsonObject(text) {
  const trimmed = String(text ?? "").trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    /* continue */
  }

  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced?.[1]) {
    try {
      return JSON.parse(fenced[1].trim());
    } catch {
      /* continue */
    }
  }

  const start = trimmed.indexOf("{");
  if (start < 0) {
    throw new Error("Model response was not valid JSON (no object found)");
  }

  let depth = 0;
  let inString = false;
  let escape = false;
  for (let i = start; i < trimmed.length; i += 1) {
    const ch = trimmed[i];
    if (inString) {
      if (escape) {
        escape = false;
      } else if (ch === "\\") {
        escape = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === "{") depth += 1;
    if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        const slice = trimmed.slice(start, i + 1);
        try {
          return JSON.parse(slice);
        } catch (error) {
          const detail =
            error instanceof Error ? error.message : String(error);
          throw new Error(`Model response was not valid JSON (${detail})`);
        }
      }
    }
  }

  throw new Error(
    "Model response was not valid JSON (truncated or unbalanced object)",
  );
}

function isKeyWideFailure(status) {
  // Quota / rate limit / auth problems belong to the key itself — switch keys
  // instead of retrying every model with a key that cannot answer.
  return status === 429 || status === 403 || status === 401;
}

/**
 * Generate text with Gemini, rotating models and keys on failure.
 *
 * @param {{ system?: string, user: string, json?: boolean, temperature?: number,
 *           maxOutputTokens?: number, models?: string[] }} options
 * @returns {Promise<{ text: string, model: string, keyRole: string, finish: string | undefined }>}
 */
export async function geminiGenerate(options) {
  const {
    system = "",
    user,
    json = false,
    temperature = 0.2,
    maxOutputTokens = 8192,
    models = geminiModelCandidates(),
  } = options;

  const keys = geminiApiKeys();
  if (keys.length === 0) {
    throw new Error(
      "GEMINI_API_KEY not set (GEMINI_FALLBACK_API_KEY also unset)",
    );
  }

  let lastError = null;
  for (let keyIndex = 0; keyIndex < keys.length; keyIndex += 1) {
    const { role, key } = keys[keyIndex];
    let keyWideFailure = false;

    for (const model of models) {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(key)}`;
      const generationConfig = { temperature, maxOutputTokens };
      if (json) generationConfig.responseMimeType = "application/json";

      let response;
      try {
        response = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
            contents: [{ role: "user", parts: [{ text: user }] }],
            generationConfig,
          }),
        });
      } catch (error) {
        lastError = new Error(
          `Gemini ${model} [${role}] network error: ${error instanceof Error ? error.message : String(error)}`,
        );
        continue;
      }

      const raw = await response.text();
      if (!response.ok) {
        lastError = new Error(
          `Gemini ${model} [${role}] ${response.status}: ${raw.slice(0, 240)}`,
        );
        if (isKeyWideFailure(response.status)) {
          keyWideFailure = true;
          if (keyIndex < keys.length - 1) {
            console.warn(
              `[gemini] ${role} key failed (${response.status}) — switching to ${keys[keyIndex + 1].role} key`,
            );
          }
          break;
        }
        console.warn(
          `[gemini] ${model} [${role}] failed (${response.status}) — trying next model`,
        );
        continue;
      }

      let data;
      try {
        data = JSON.parse(raw);
      } catch {
        lastError = new Error(`Gemini ${model} [${role}] returned non-JSON envelope`);
        console.warn(`[gemini] ${model} [${role}] returned non-JSON envelope — trying next model`);
        continue;
      }
      const finish = data?.candidates?.[0]?.finishReason;
      const text = (data?.candidates ?? [])
        .flatMap((c) => c?.content?.parts ?? [])
        .map((p) => p?.text ?? "")
        .join("")
        .trim();
      if (!text) {
        lastError = new Error(
          `Gemini ${model} [${role}] empty candidates (finish=${finish ?? "n/a"})`,
        );
        console.warn(
          `[gemini] ${model} [${role}] empty candidates (finish=${finish ?? "n/a"}) — trying next model`,
        );
        continue;
      }
      if (finish === "MAX_TOKENS" && json) {
        lastError = new Error(`Gemini ${model} [${role}] truncated JSON (MAX_TOKENS)`);
        console.warn(`[gemini] ${model} [${role}] truncated JSON (MAX_TOKENS) — trying next model`);
        continue;
      }
      return { text, model, keyRole: role, finish };
    }

    // A key-wide failure breaks the model loop for this key; other key errors
    // simply move on to the next key after the models were tried.
    if (keyWideFailure && keyIndex < keys.length - 1) continue;
  }

  throw lastError ?? new Error("Gemini generation failed");
}
