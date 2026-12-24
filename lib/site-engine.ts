/**
 * AIPICK Next.js copy of the locked Selahim site-engine.
 * Keep in sync with core/site-engine/ — do not fork behavior.
 */
export type SiteEngineLocale = "en" | "ko";

export const TRANSPARENCY_NOTICE_EN =
  "This report is a cross-checked guide based on manufacturer-published specs and open user-review data. It is not a hands-on review of a physical unit we tested in-house.";

export const TRANSPARENCY_NOTICE_KO =
  "이 리포트는 제조사 공개 스펙 및 오픈된 사용자 리뷰 데이터를 기반으로 교차 분석한 가이드이며, 직접 실물 기기를 테스트한 리뷰가 아닙니다.";

export function transparencyNoticeText(locale: SiteEngineLocale): string {
  return locale === "ko" ? TRANSPARENCY_NOTICE_KO : TRANSPARENCY_NOTICE_EN;
}

export function transparencyNoticeMarkdown(locale: SiteEngineLocale): string {
  const text = transparencyNoticeText(locale);
  const label = locale === "ko" ? "투명성 고지" : "Transparency";
  return `> **${label}:** ${text}`;
}

export function ensureTransparencyMarkdown(
  body: string,
  locale: SiteEngineLocale,
): string {
  const marker =
    locale === "ko"
      ? "직접 실물 기기를 테스트한 리뷰가 아닙니다"
      : "not a hands-on review";
  if (String(body || "").includes(marker)) return body;
  return `${transparencyNoticeMarkdown(locale)}\n\n${String(body || "").trimStart()}`;
}

export const PRICE_FALLBACK_EN =
  "Confirm live prices and promotions on the official retailer or manufacturer storefront. This page does not invent or hard-code a current street price.";

export const PRICE_FALLBACK_KO =
  "정확한 실시간 가격 및 프로모션은 공식 판매처에서 확인하세요. 이 페이지는 시세를 임의로 적어 두지 않습니다.";

export function priceFallbackText(locale: SiteEngineLocale): string {
  return locale === "ko" ? PRICE_FALLBACK_KO : PRICE_FALLBACK_EN;
}

const UNRESOLVED_PLACEHOLDER_RE =
  /\{\{\s*(?:usd_krw_rate|today|today_ko|today_locale|krw:[^}]+)\s*\}\}/gi;
// `0{3,}원` must stay a standalone zero placeholder: the lookbehind keeps it
// from matching the tail of a valid thousands-grouped KO price
// (e.g. `232,000원` / `1,250,000원` / `10,000원`) or a plain number
// (`50000원`, `232000원`), which used to be rewritten into the fallback notice.
const FAKE_PRICE_RE =
  /\$\s*XX\b|\$\s*\?\?|₩\s*\?+|가격\s*(미정|확인중|TBD)|TBD\s*price|(?<![,\d])0{3,}원|lorem\s*price/gi;

export function applyPriceFallback(
  content: string,
  locale: SiteEngineLocale,
  options?: { marketOk?: boolean },
): string {
  let out = content || "";
  const fallback = priceFallbackText(locale);
  if (options?.marketOk === false) {
    UNRESOLVED_PLACEHOLDER_RE.lastIndex = 0;
    out = out.replace(UNRESOLVED_PLACEHOLDER_RE, fallback);
  }
  FAKE_PRICE_RE.lastIndex = 0;
  out = out.replace(FAKE_PRICE_RE, fallback);
  return out;
}

function formatToday(locale: SiteEngineLocale, now: Date): string {
  return new Intl.DateTimeFormat(locale === "ko" ? "ko-KR" : "en-US", {
    year: "numeric",
    month: "long",
    day: "numeric",
  }).format(now);
}

export function formatKrwAmount(amount: number, locale: SiteEngineLocale): string {
  const formatted = new Intl.NumberFormat(
    locale === "ko" ? "ko-KR" : "en-US",
  ).format(amount);
  return locale === "ko" ? `${formatted}원` : `₩${formatted}`;
}

export function resolveLivePlaceholders(
  content: string,
  locale: SiteEngineLocale,
  options?: { now?: Date; usdKrwRate?: number },
): string {
  const now = options?.now ?? new Date();
  let result = String(content || "");
  result = result.replace(/\{\{\s*today\s*\}\}/gi, formatToday(locale, now));
  result = result.replace(/\{\{\s*today_ko\s*\}\}/gi, formatToday("ko", now));
  result = result.replace(/\{\{\s*today_locale\s*\}\}/gi, formatToday(locale, now));

  const rate = options?.usdKrwRate;
  const rateOk = Number.isFinite(rate) && (rate as number) > 0;
  if (rateOk) {
    const rateFmt = new Intl.NumberFormat(
      locale === "ko" ? "ko-KR" : "en-US",
    ).format(rate as number);
    result = result.replace(/\{\{\s*usd_krw_rate\s*\}\}/gi, rateFmt);
    result = result.replace(/\{\{\s*krw:([\d.]+)\s*\}\}/gi, (_, usdRaw: string) => {
      const usd = Number.parseFloat(usdRaw);
      if (!Number.isFinite(usd)) return priceFallbackText(locale);
      return formatKrwAmount(Math.round(usd * (rate as number)), locale);
    });
  }

  return applyPriceFallback(result, locale, { marketOk: false });
}

export const STOCK_CAPTION_EN =
  "Staged category example image (not a photo of the actual product).";
export const STOCK_CAPTION_KO =
  "연출된 카테고리 예시 이미지 (실제 제품 실물 사진이 아님)";

const STOCK_PROVIDERS = new Set(["pexels", "pixabay", "unsplash", "stock"]);

export function isStockImageProvider(provider?: string | null): boolean {
  const key = String(provider || "").trim().toLowerCase();
  if (!key) return false;
  if (key === "press-kit" || key === "press" || key === "manufacturer") return false;
  return STOCK_PROVIDERS.has(key) || key.includes("stock");
}

export function formatStockCaption(
  locale: SiteEngineLocale,
  credit?: string | null,
): string {
  const honesty = locale === "ko" ? STOCK_CAPTION_KO : STOCK_CAPTION_EN;
  const raw = String(credit || "").trim();
  if (!raw) return honesty;
  if (
    raw.includes(honesty) ||
    /실물 사진이 아님|not a photo of the actual product/i.test(raw)
  ) {
    return raw;
  }
  return `${honesty} ${raw}`;
}

export function inferStockFromCredit(credit?: string | null): boolean {
  return /pexels|pixabay|unsplash|stock/i.test(String(credit || ""));
}

export function stripMethodologySections(body: string): string {
  let text = String(body || "").replace(
    /<h[23][^>]*>\s*(Analysis methodology|분석 방법론)[\s\S]*?(?=<h[123]|$)/gi,
    "",
  );
  const lines = text.split("\n");
  const out: string[] = [];
  let skipping = false;
  for (const line of lines) {
    if (/^#{2,3}\s*(Analysis methodology|분석 방법론)/i.test(line)) {
      skipping = true;
      continue;
    }
    if (skipping && /^#{1,3}\s+\S/.test(line)) skipping = false;
    if (!skipping) out.push(line);
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trimStart();
}

const HTML_COMMENT_RE = /<!--[\s\S]*?-->/g;
const ESCAPED_HTML_COMMENT_RE = /&lt;!--[\s\S]*?--&gt;/gi;
const SHORTLIST_ANCHOR_RE =
  /^#{2,3}\s*(?:\d+\.\s*)?(숏리스트\s*판단\s*앵커|Shortlist\s+decision\s+anchors?)\s*$/i;

function collapseBlankLines(text: string): string {
  return text.replace(/\n{3,}/g, "\n\n").trimStart();
}

export function stripPipelineHtmlComments(body: string): string {
  return collapseBlankLines(
    String(body || "")
      .replace(HTML_COMMENT_RE, "")
      .replace(ESCAPED_HTML_COMMENT_RE, ""),
  );
}

export function stripOrphanShortlistAnchors(body: string): string {
  const lines = String(body || "").split("\n");
  const out: string[] = [];
  let skipping = false;
  for (const line of lines) {
    if (SHORTLIST_ANCHOR_RE.test(line.trim())) {
      skipping = true;
      continue;
    }
    if (skipping && /^#{1,3}\s+\S/.test(line)) skipping = false;
    if (!skipping) out.push(line);
  }
  return collapseBlankLines(out.join("\n"));
}

function splitTableRow(line: string): string[] {
  let s = line.trim();
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|")) s = s.slice(0, -1);
  return s.split("|").map((cell) => cell.trim());
}

function isSeparatorRow(line: string): boolean {
  const cells = splitTableRow(line);
  return cells.length > 0 && cells.every((cell) => /^:?-{3,}:?$/.test(cell));
}

function joinTableRow(cells: string[]): string {
  return `| ${cells.join(" | ")} |`;
}

function dropIndexes<T>(arr: T[], drop: Set<number>): T[] {
  return arr.filter((_, i) => !drop.has(i));
}

export function dropIdenticalShortlistColumns(body: string): string {
  const lines = String(body || "").split("\n");
  const out: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    const next = lines[i + 1];
    if (line.trim().startsWith("|") && next && isSeparatorRow(next)) {
      const block: string[] = [line, next];
      i += 2;
      while (i < lines.length && lines[i]!.trim().startsWith("|")) {
        block.push(lines[i]!);
        i += 1;
      }
      out.push(...rewriteClonedTableBlock(block));
      continue;
    }
    out.push(line);
    i += 1;
  }
  return collapseBlankLines(out.join("\n"));
}

function rewriteClonedTableBlock(block: string[]): string[] {
  if (block.length < 3) return block;
  const headers = splitTableRow(block[0]!);
  const dataRows = block.slice(2).map(splitTableRow);
  if (dataRows.length < 2) return block;
  const colCount = headers.length;
  if (dataRows.some((row) => row.length !== colCount)) return block;
  const drop = new Set<number>();
  headers.forEach((name, idx) => {
    if (!/^(근거|evidence|basis|메모|노트|note|memo|notes)$/i.test(name)) return;
    const values = dataRows.map((row) => row[idx] ?? "");
    const first = values[0] ?? "";
    if (!first) return;
    if (values.every((v) => v === first)) drop.add(idx);
  });
  if (drop.size === 0) return block;
  const nextHeaders = dropIndexes(headers, drop);
  if (nextHeaders.length < 2) return block;
  const sep = splitTableRow(block[1]!);
  return [
    joinTableRow(nextHeaders),
    joinTableRow(dropIndexes(sep, drop)),
    ...dataRows.map((row) => joinTableRow(dropIndexes(row, drop))),
  ];
}

export function sanitizePipelineArtifacts(body: string): string {
  let next = stripPipelineHtmlComments(body);
  next = stripOrphanShortlistAnchors(next);
  next = dropIdenticalShortlistColumns(next);
  return next;
}

export function prepareArticleBody(
  body: string,
  locale: SiteEngineLocale,
  options?: { marketOk?: boolean },
): string {
  let next = stripMethodologySections(body);
  next = sanitizePipelineArtifacts(next);
  next = ensureTransparencyMarkdown(next, locale);
  next = applyPriceFallback(next, locale, options);
  return next;
}

export function stripTransparencyMarkdown(body: string): string {
  return String(body || "")
    .replace(/^>\s*\*\*(투명성 고지|Transparency):\*\*[^\n]*(\n+)?/i, "")
    .replace(
      /<aside[^>]*data-site-engine="transparency"[\s\S]*?<\/aside>\s*/i,
      "",
    );
}

export function coverCaption(
  locale: SiteEngineLocale,
  credit?: string | null,
  provider?: string | null,
): string | undefined {
  if (isStockImageProvider(provider) || (!provider && inferStockFromCredit(credit))) {
    return formatStockCaption(locale, credit);
  }
  return credit || undefined;
}
