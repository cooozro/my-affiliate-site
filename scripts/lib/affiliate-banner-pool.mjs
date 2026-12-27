/**
 * #780 좌·우 세로 어필리에이트 배너 — 키워드 → 상품 링크 풀 (순수 함수, Node/브라우저 공용).
 *
 * 목적
 * ----
 * 글 페이지 좌·우 여백(≥1440px)에 독자가 검색해 들어온 키워드(유입 검색어 `?q=` 또는
 * 글 핵심 키워드=태그·topicId)와 연관된 제휴 상품을 보여준다. 본문의 기존 제휴 링크는
 * 건드리지 않는다.
 *
 * 링크 풀의 두 원천
 * -----------------
 * 1) `buildBannerPoolFromPosts()` — 이미 발행된 글 본문에 들어 있는 공식 제휴 카드
 *    (쿠팡 파트너스·알리익스프레스 링크 + 공식 상품 이미지)를 그대로 뽑아 키워드와 함께
 *    `public/data/affiliate-banner-pool.json` 에 저장한다. 새 API 호출·키 불필요.
 * 2) `data/affiliate/banner-manual.json` — 사람이/어드민이 직접 넣은 수동 링크 풀.
 *    토스쉐어링크(`toss.im/_m/...`)처럼 발급 API 로 받아 온 shortUrl 이나 큐레이션 링크를
 *    `{ keywords, provider, name, url, image?, priceText?, disclosure? }` 로 넣는다.
 *    (토스쉐어링크 Open API 연동 시: OAuth2 토큰 + POST /openapi/links 로 받은
 *     `shortUrl`/`originUrl` 을 이 파일에 저장해 재사용 — 매번 발급 호출 금지.)
 *
 * 규칙
 * ----
 * - 키워드가 하나도 맞지 않는 상품은 절대 노출하지 않는다(fail-closed, 무관 상품 0).
 * - 쿠팡/알리 링크·이미지는 공식 호스트만 허용한다.
 * - 결과는 호출부에서 `<a rel="sponsored nofollow noopener">` + 대가성 고지와 함께 렌더한다.
 */

export const BANNER_POOL_SCHEMA = "aipick.banner_pool/1";
export const BANNER_MANUAL_SCHEMA = "aipick.banner_manual/1";

export const PROVIDER_LABELS = {
  coupang: { ko: "쿠팡", en: "Coupang" },
  aliexpress: { ko: "알리익스프레스", en: "AliExpress" },
  toss: { ko: "토스쇼핑", en: "Toss Shopping" },
};

/** Locale 별 provider 우선순위 — 쿠팡은 KO, 알리는 EN 에서 먼저. 토스는 국내(KO) 우선. */
export const PROVIDER_ORDER = {
  ko: ["coupang", "toss", "aliexpress"],
  en: ["aliexpress", "coupang", "toss"],
};

const COUPANG_LINK_RE =
  /https?:\/\/(?:link\.coupang\.com|partners\.coupang\.com)\/[^\s)"'<>]+/i;
const ALIEXPRESS_LINK_RE = /https?:\/\/s\.click\.aliexpress\.com\/[^\s)"'<>]+/i;
const TOSS_LINK_RE = /https?:\/\/(?:toss\.im\/_m\/[A-Za-z0-9_-]+|sharelink\.toss\.im\/[^\s)"'<>]+)/i;
// 하나의 줄에 여러 링크가 있을 수 있어 전역 매칭을 따로 둔다.
const ANY_AFFILIATE_LINK_RE =
  /https?:\/\/(?:link\.coupang\.com|partners\.coupang\.com|s\.click\.aliexpress\.com)\/[^\s)"'<>]+|https?:\/\/(?:toss\.im\/_m\/[A-Za-z0-9_-]+|sharelink\.toss\.im\/[^\s)"'<>]+)/gi;

function normalizeAffiliateUrl(raw) {
  return String(raw ?? "")
    .trim()
    .replace(/&amp;/gi, "&")
    .replace(/&#0*38;/g, "&")
    .replace(/[.,;]+$/, "");
}

const OFFICIAL_IMAGE_HOSTS = [
  "ads-partners.coupang.com",
  "coupangcdn.com",
  "ae-pic-a1.aliexpress-media.com",
  "ae01.alicdn.com",
  "ae02.alicdn.com",
  "ae03.alicdn.com",
  "alicdn.com",
  "aliexpress-media.com",
];

export function providerOfUrl(url) {
  const raw = normalizeAffiliateUrl(url);
  if (!raw) return null;
  let host = "";
  try {
    host = new URL(raw).hostname.toLowerCase();
  } catch {
    return null;
  }
  if (host === "link.coupang.com" || host === "partners.coupang.com" || host.endsWith(".coupang.com")) {
    return "coupang";
  }
  if (host === "s.click.aliexpress.com" || host.endsWith(".aliexpress.com") || host.endsWith(".aliexpress.us")) {
    return "aliexpress";
  }
  if (host === "toss.im" && /^\/_m\/[A-Za-z0-9_-]+/.test(new URL(raw).pathname)) return "toss";
  if (host === "sharelink.toss.im") return "toss";
  return null;
}

export function isAffiliateBannerUrl(url) {
  return providerOfUrl(url) !== null;
}

/** 본문 마크다운에 이미 들어 있는 제휴 링크 URL 목록(배너 중복 노출 방지용). */
export function extractAffiliateUrlsFromMarkdown(markdown) {
  const out = [];
  const re = new RegExp(ANY_AFFILIATE_LINK_RE.source, "gi");
  for (const m of String(markdown ?? "").matchAll(re)) {
    const url = normalizeAffiliateUrl(m[0]);
    if (isAffiliateBannerUrl(url) && !out.includes(url)) out.push(url);
  }
  return out;
}

export function isOfficialProductImage(url) {
  let host = "";
  try {
    host = new URL(String(url ?? "")).hostname.toLowerCase();
  } catch {
    return false;
  }
  return OFFICIAL_IMAGE_HOSTS.some((h) => host === h || host.endsWith(`.${h}`));
}

export function normalizeTerm(value) {
  return String(value ?? "")
    .toLowerCase()
    .replace(/[\u2018\u2019\u201c\u201d"'`]/g, " ")
    .replace(/[^\p{L}\p{N}\s]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const STOPWORDS = new Set([
  "the", "and", "for", "with", "from", "that", "this", "into", "over", "under",
  "best", "top", "guide", "review", "reviews", "model", "deep", "dive", "dives",
  "comparison", "compare", "cross", "category", "head", "home", "tech", "winter",
  "summer", "spring", "fall", "product", "products", "photo", "photos", "official",
  "image", "images", "price", "prices", "edition", "updated", "check", "checked",
  "new", "vs", "pro", "plus", "how", "what", "why", "is", "are", "was", "a", "an",
  "of", "in", "on", "to", "by", "ko", "en",
  "가이드", "리뷰", "비교", "추천", "최고", "최신", "정리", "안내", "모델", "제품",
]);

/** Free-text (제목·검색어) → 검색 토큰 목록(2자 이상, 불용어 제외). */
export function queryTokens(text) {
  const norm = normalizeTerm(text);
  if (!norm) return [];
  const tokens = norm.split(" ").filter((t) => t.length >= 2 && !STOPWORDS.has(t));
  return [...new Set(tokens)];
}

/** 프론트매터 tags·topicId·title 에서 글의 핵심 키워드를 만든다. */
export function postKeywords({ tags, topicId, title } = {}) {
  const out = [];
  const push = (value) => {
    const norm = normalizeTerm(value);
    if (!norm) return;
    if (!out.includes(norm)) out.push(norm);
  };
  if (Array.isArray(tags)) for (const tag of tags) push(tag);
  if (topicId) push(topicId);
  for (const token of queryTokens(title)) push(token);
  return out.slice(0, 16);
}

function stripOfficialAltSuffix(alt) {
  let text = String(alt ?? "").trim();
  // "(쿠팡 파트너스 API 공식 이미지)", "(Coupang Partners API official image)" 등 괄호 꼬리표 제거
  text = text.replace(/\s*[（(][^)）]*(?:쿠팡|Coupang|알리|AliExpress|공식\s*이미지|official\s*(?:product\s*)?image|API)[^)）]*[)）]\s*$/i, "");
  // " — official AliExpress listing image from ..." 꼬리 제거
  text = text.split(/\s+[—–]\s+(?:official|쿠팡|알리|Coupang|AliExpress)/i)[0];
  return text.trim();
}

function cleanHeadingName(heading) {
  let text = String(heading ?? "").trim();
  text = text.replace(/^\d+\.\s*/, "");
  // "상품명 — 430,590원" / "상품명 – $105.69" / "상품명 - 12,000원"
  const parts = text.split(/\s+(?:—|–|\s-\s)\s+/);
  let name = parts[0].trim();
  let priceText = null;
  if (parts.length > 1) {
    const tail = parts.slice(1).join(" ").trim();
    if (/[₩$]|\d[\d,.]*\s*(?:원|USD)/.test(tail)) priceText = tail.slice(0, 40);
  }
  name = stripOfficialAltSuffix(name);
  return { name, priceText };
}

const PRICE_RE = /(?:₩\s?[\d,.]+|(?:\d[\d,.]*\s?원)|(?:\$\s?\d[\d,.]*(?:\s?USD)?)|(?:USD\s?[\d,.]+)|(?:KRW\s?[\d,.]+))/;

function cleanPrice(text) {
  const m = String(text ?? "").match(PRICE_RE);
  return m ? m[0].trim().slice(0, 32) : null;
}

/**
 * 한 글(로케일 1개)의 마크다운에서 공식 제휴 카드를 뽑는다.
 * 카드 = 제휴 링크 1개 + 가까운 상품명(### 제목 → 이미지 alt → 굵은 문장) + 공식 상품 이미지.
 */
export function extractAffiliateCards(markdown, { locale = "ko", keywords = [], sourceSlug = "" } = {}) {
  const lines = String(markdown ?? "").split(/\r?\n/);
  const cards = [];
  const seen = new Set();
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!ANY_AFFILIATE_LINK_RE.test(line)) {
      ANY_AFFILIATE_LINK_RE.lastIndex = 0;
      continue;
    }
    ANY_AFFILIATE_LINK_RE.lastIndex = 0;
    const urls = [...line.matchAll(ANY_AFFILIATE_LINK_RE)].map((m) => normalizeAffiliateUrl(m[0]));
    if (urls.length === 0) continue;

    let headingName = null;
    let headingPrice = null;
    let altName = null;
    let image = null;
    let boldText = null;
    const windowStart = Math.max(0, i - 30);
    for (let j = i; j >= windowStart; j -= 1) {
      const l = lines[j].trim();
      if (!headingName && /^#{3,4}\s+\S/.test(l)) {
        const cleaned = cleanHeadingName(l.replace(/^#{3,4}\s+/, ""));
        if (cleaned.name) {
          headingName = cleaned.name;
          headingPrice = cleaned.priceText;
        }
      }
      if (!altName) {
        const im = l.match(/!\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)/);
        if (im) {
          if (im[1] && !altName) altName = stripOfficialAltSuffix(im[1]);
          if (!image && isOfficialProductImage(im[2])) image = im[2];
        }
      }
      if (!boldText && /^\*\*[^*\n]{4,}\*\*/.test(l) && j < i) {
        boldText = l.replace(/^\*\*([^*\n]+)\*\*.*$/, "$1").trim();
      }
      if (headingName && altName && image) break;
    }
    let name = headingName || altName || boldText || "";
    name = String(name).replace(/\*\*/g, "").trim().slice(0, 120);
    const priceText = headingPrice || cleanPrice(lines.slice(windowStart, i + 1).join("\n"));

    for (const rawUrl of urls) {
      const provider = providerOfUrl(rawUrl);
      if (!provider) continue;
      const key = `${provider}|${rawUrl}`;
      if (seen.has(key)) continue;
      seen.add(key);
      cards.push({
        provider,
        name: name || PROVIDER_LABELS[provider]?.[locale] || "추천 상품",
        url: rawUrl,
        image: image || null,
        priceText: priceText || null,
        locale,
        keywords,
        sourceSlug,
      });
    }
  }
  return cards;
}

/**
 * 발행 글 전체에서 배너 풀을 만든다 (순수 함수 — fs 는 호출부에서 읽어 넘긴다).
 * @param {{slug: string, locale: string, markdown: string, frontmatter: object}[]} docs
 */
export function buildBannerPool(docs, { generatedAt = new Date().toISOString() } = {}) {
  const byKey = new Map();
  for (const doc of docs) {
    const fm = doc.frontmatter ?? {};
    if (fm.draft === true) continue;
    if (fm.noindex === true) continue;
    const keywords = postKeywords({ tags: fm.tags, topicId: fm.topicId, title: fm.title });
    const cards = extractAffiliateCards(doc.markdown, {
      locale: doc.locale,
      keywords,
      sourceSlug: doc.slug,
    });
    for (const card of cards) {
      const key = `${card.locale}|${card.provider}|${card.url}`;
      const prev = byKey.get(key);
      if (prev) {
        prev.keywords = [...new Set([...prev.keywords, ...card.keywords])].slice(0, 24);
        if (!prev.sourceSlugs.includes(card.sourceSlug)) prev.sourceSlugs.push(card.sourceSlug);
        if (!prev.image && card.image) prev.image = card.image;
        if (!prev.priceText && card.priceText) prev.priceText = card.priceText;
        continue;
      }
      byKey.set(key, {
        id: `${card.locale}-${card.provider}-${shortHash(card.url)}`,
        locale: card.locale,
        provider: card.provider,
        name: card.name,
        url: card.url,
        image: card.image,
        priceText: card.priceText,
        keywords: [...new Set(card.keywords)].slice(0, 24),
        sourceSlug: card.sourceSlug,
        sourceSlugs: [card.sourceSlug],
      });
    }
  }
  return {
    schema: BANNER_POOL_SCHEMA,
    generatedAt,
    generatedFrom: "content/posts (published, official affiliate cards already in body)",
    entries: [...byKey.values()],
  };
}

function shortHash(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

/** 수동 링크 풀 항목을 풀 엔트리 모양으로 정규화한다. */
export function normalizeManualEntries(manual, { locale = "ko" } = {}) {
  const raw = Array.isArray(manual?.entries) ? manual.entries : [];
  const out = [];
  for (const e of raw) {
    if (!e || typeof e !== "object") continue;
    const url = String(e.url ?? "").trim();
    const provider = String(e.provider ?? providerOfUrl(url) ?? "").trim().toLowerCase() || providerOfUrl(url);
    if (!url || !provider || !PROVIDER_LABELS[provider]) continue;
    const keywords = [...new Set((Array.isArray(e.keywords) ? e.keywords : []).map(normalizeTerm).filter(Boolean))];
    if (keywords.length === 0) continue;
    out.push({
      id: `manual-${provider}-${shortHash(url)}`,
      locale: String(e.locale ?? locale).toLowerCase() === "en" ? "en" : "ko",
      provider,
      name: String(e.name ?? "").trim() || PROVIDER_LABELS[provider].ko,
      url,
      image: e.image ? String(e.image).trim() : null,
      priceText: e.priceText ? String(e.priceText).trim().slice(0, 32) : null,
      keywords,
      sourceSlug: "manual",
      sourceSlugs: ["manual"],
      disclosure: e.disclosure ? String(e.disclosure) : undefined,
    });
  }
  return out;
}

export function mergeBannerPools(generated, manual) {
  const entries = [...(generated?.entries ?? []), ...(manual?.entries ?? [])];
  const seen = new Set();
  const deduped = [];
  for (const e of entries) {
    const key = `${e.locale}|${e.provider}|${e.url}`;
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(e);
  }
  return {
    schema: BANNER_POOL_SCHEMA,
    generatedAt: generated?.generatedAt ?? new Date().toISOString(),
    generatedFrom: generated?.generatedFrom ?? "",
    entries: deduped,
  };
}

function entryScore(entry, query) {
  const terms = query.terms;
  const qNorm = query.normalized;
  let score = 0;
  const kw = entry.keywords ?? [];
  for (const k of kw) {
    if (!k) continue;
    if (qNorm && (k === qNorm || k.includes(qNorm) || qNorm.includes(k))) {
      score += 2;
      continue;
    }
    for (const t of terms) {
      if (k.includes(t) || t.includes(k)) {
        score += 2;
        break;
      }
    }
  }
  const nameNorm = normalizeTerm(entry.name);
  if (nameNorm) {
    for (const t of terms) {
      if (nameNorm.includes(t)) score += 1;
    }
  }
  return score;
}

/**
 * 키워드에 맞는 배너 상품을 고른다. 점수 0(무관)은 제외(fail-closed).
 * `excludeUrls`(본문에 이미 있는 링크)는 1순위에서 빼고, 부족할 때만 채운다.
 */
export function pickBannerProducts(pool, options = {}) {
  const locale = String(options.locale ?? "ko").toLowerCase() === "en" ? "en" : "ko";
  const limit = Math.max(1, Math.min(Number(options.limit ?? 4) || 4, 8));
  const keywords = (Array.isArray(options.keywords) ? options.keywords : [options.keywords])
    .map(normalizeTerm)
    .filter(Boolean);
  const terms = [...new Set(keywords.flatMap((k) => k.split(" ")).filter((t) => t.length >= 2 && !STOPWORDS.has(t)))];
  if (terms.length === 0) return [];
  const query = { terms, normalized: keywords.join(" ") };

  const exclude = new Set((options.excludeUrls ?? []).map((u) => String(u).trim()));
  const order = PROVIDER_ORDER[locale] ?? PROVIDER_ORDER.ko;
  const entries = (pool?.entries ?? []).filter((e) => e && e.locale === locale && e.url && PROVIDER_LABELS[e.provider]);

  const scored = entries
    .map((entry) => ({ entry, score: entryScore(entry, query) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      const pa = order.indexOf(a.entry.provider);
      const pb = order.indexOf(b.entry.provider);
      if (pa !== pb) return (pa < 0 ? 99 : pa) - (pb < 0 ? 99 : pb);
      return String(a.entry.name).localeCompare(String(b.entry.name));
    })
    .map((x) => x.entry);

  const picked = [];
  const used = new Set();
  for (const pass of [0, 1]) {
    for (const entry of scored) {
      if (picked.length >= limit) break;
      if (used.has(entry.url)) continue;
      if (pass === 0 && exclude.has(entry.url)) continue;
      used.add(entry.url);
      picked.push(entry);
    }
    if (picked.length >= limit) break;
  }
  return picked.slice(0, limit);
}

/** 배너에 넣을 최소 필드만 남긴다(클라이언트 props·HTML 크기 최소화). */
export function compactBannerProduct(entry) {
  return {
    id: entry.id,
    provider: entry.provider,
    name: entry.name,
    url: entry.url,
    image: entry.image ?? null,
    priceText: entry.priceText ?? null,
    disclosure: entry.disclosure ?? null,
  };
}

/** 대가성 고지 문구 — 쿠팡·알리는 공통 고지, 토스쉐어링크는 공식 문구를 함께 적는다. */
export function bannerDisclosureText(locale, providers = []) {
  const ko = locale !== "en";
  const lines = [];
  if (providers.includes("toss")) {
    lines.push(
      ko
        ? "이 콘텐츠는 토스쇼핑 쉐어링크 활동의 일환으로, 링크를 통한 구매가 발생하면 일정 수수료를 지급받습니다."
        : "This content is part of the Toss Shopping Sharelink program; we may receive a commission on purchases via these links.",
    );
  }
  lines.push(
    ko
      ? "제휴 링크 고지: 이 영역의 링크를 통한 구매 시 수수료를 받을 수 있습니다."
      : "Affiliate disclosure: we may earn a commission from purchases through these links.",
  );
  return lines.join(" ");
}
