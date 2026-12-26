/** Site-wide content width — aligns header, hero copy, articles, and home list. */
export const CONTENT_SHELL =
  "mx-auto w-full max-w-5xl px-6 sm:px-8 lg:px-10";

export const ARTICLE_SHELL = `${CONTENT_SHELL} py-12`;
/** Same box as ARTICLE_SHELL without the centering wrapper (used inside a relative
 *  container that also carries the #780 side affiliate banner rails). */
export const ARTICLE_INNER = "px-6 sm:px-8 lg:px-10 py-12";
