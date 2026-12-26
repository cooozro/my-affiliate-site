/**
 * Builds the per-post search text served by /api/search-index/[locale] and
 * used as the FS fallback by lib/posts.ts. Shared by the live (GitHub) and
 * bundle post readers so both paths return the exact same index.
 *
 * Why the text is a keyword bag instead of the raw body (2026-12-26):
 * - Vercel Functions cap a response body at 4.5 MB. With both locales' full
 *   bodies inlined the ko index was 3.53 MB for 102 posts (~35 KB/post,
 *   ~78% of the cap) and would exceed it at ~130 posts.
 * - Each post now carries both locales' metadata (title, description, tags)
 *   plus its OWN body as a de-duplicated keyword bag: every distinct word
 *   once, and words that are a substring of another word dropped (substring
 *   search still finds them inside the longer word). Every body keyword
 *   stays searchable at ~9 KB/post in JSON.
 * - The sibling locale body is no longer indexed; the sibling title,
 *   description and tags stay so product names still cross locales.
 * - The homepage search matches whitespace-separated query terms with AND
 *   (components/home-post-list.tsx), so multi-word queries keep working on
 *   the bag. Single-word queries behave exactly as before.
 */

export type SearchTextSource = {
  slug: string;
  title: string;
  description: string;
  tags?: string[];
  content: string;
};

/**
 * Safety ceiling on one entry's search text (chars, after joining).
 * The longest entry today is ~6.4k chars; D2 caps a KO body at 14,000 chars.
 */
export const MAX_SEARCH_TEXT_CHARS = 12000;

/** Markdown/HTML/template noise that must not reach the search index. */
function stripMarkdownForSearch(markdown: string): string {
  return markdown
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`[^`]*`/g, " ")
    // HTML comments and real tags only (tag name starts with a letter), so
    // angle-bracket game titles such as <헤일로: 캠페인 이볼브드> stay searchable.
    .replace(/<!--[\s\S]*?-->|<\/?[a-zA-Z][^>]*>/g, " ")
    .replace(/!\[[^\]]*]\([^)]*\)/g, " ")
    .replace(/\[([^\]]*)]\([^)]*\)/g, "$1")
    .replace(/\{\{[^}]*\}\}/g, " ")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/[*_~>|]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Body text -> distinct lowercased words in first-seen order, with leading/
 * trailing punctuation trimmed and markdown/HTML noise stripped.
 */
export function bodySearchTokens(markdown: string): string[] {
  const text = stripMarkdownForSearch(markdown).toLowerCase();
  const seen = new Set<string>();
  const tokens: string[] = [];
  for (const raw of text.split(" ")) {
    const token = raw
      .replace(/^[^a-z0-9가-힣]+/, "")
      .replace(/[^a-z0-9가-힣]+$/, "");
    if (!token || seen.has(token)) continue;
    seen.add(token);
    tokens.push(token);
  }
  return tokens;
}

/**
 * Body text -> lowercased keyword bag: unique words in first-seen order, with
 * any word that is a substring of another word dropped (e.g. "청소기" when
 * "로봇청소기" is present — a search for "청소기" still matches inside
 * "로봇청소기").
 */
export function bodyKeywordBag(markdown: string): string {
  const tokens = bodySearchTokens(markdown);

  // Longest first so a dropped token is always a substring of a kept one.
  const byLength = [...tokens].sort((a, b) => b.length - a.length);
  const kept: string[] = [];
  const keptSet = new Set<string>();
  for (const token of byLength) {
    if (kept.some((word) => word.includes(token))) continue;
    kept.push(token);
    keptSet.add(token);
  }
  return tokens.filter((token) => keptSet.has(token)).join(" ");
}

export function buildSearchText(
  post: SearchTextSource,
  sibling?: SearchTextSource,
): string {
  const chunks: string[] = [
    post.title,
    post.description,
    ...(post.tags ?? []),
    bodyKeywordBag(post.content),
    post.slug.replace(/-/g, " "),
  ];
  if (sibling) {
    // Metadata only — the sibling body is left out on purpose (see header).
    chunks.push(sibling.title, sibling.description, ...(sibling.tags ?? []));
  }
  let text = chunks.filter(Boolean).join(" ").toLowerCase();
  if (text.length > MAX_SEARCH_TEXT_CHARS) {
    const cut = text.lastIndexOf(" ", MAX_SEARCH_TEXT_CHARS);
    text = text.slice(0, cut > 0 ? cut : MAX_SEARCH_TEXT_CHARS);
  }
  return text;
}
