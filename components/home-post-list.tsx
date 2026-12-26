"use client";

import {
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { usePathname } from "next/navigation";
import type { Locale } from "@/lib/i18n/config";
import type { PostMeta } from "@/lib/posts";
import type { Dictionary } from "@/messages/en";
import { PostCard } from "@/components/post-card";
import { PostThumbnail } from "@/components/post-thumbnail";

type HomePostListProps = {
  posts: PostMeta[];
  locale: Locale;
  labels: Dictionary["home"];
};

const URL_SYNC_DELAY_MS = 350;

type SearchIndexStatus = "idle" | "loading" | "ready" | "error";

function normalizeQuery(value: string) {
  return value.trim().toLowerCase();
}

function readQueryFromLocation() {
  if (typeof window === "undefined") return "";
  return new URLSearchParams(window.location.search).get("q") ?? "";
}

/** Title/description/tags fallback used until (or if) the full-text index loads. */
function fallbackSearchText(post: PostMeta) {
  return [post.title, post.description, ...(post.tags ?? []), post.slug.replace(/-/g, " ")]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
}

function textForPost(post: PostMeta, searchIndex: Map<string, string> | null) {
  if (searchIndex) return searchIndex.get(post.slug) ?? "";
  return fallbackSearchText(post);
}

function HomePostListContent({ posts, locale, labels }: HomePostListProps) {
  const pathname = usePathname();
  const [query, setQuery] = useState("");
  const [urlReady, setUrlReady] = useState(false);
  const [searchIndex, setSearchIndex] = useState<Map<string, string> | null>(null);
  const [indexStatus, setIndexStatus] = useState<SearchIndexStatus>("idle");
  const isComposingRef = useRef(false);
  const indexRequestedRef = useRef(false);

  // The keyword index (body keywords + metadata for all posts) is served from
  // its own ISR endpoint and fetched only when the visitor uses the search box,
  // so the homepage HTML stays small.
  const ensureSearchIndex = useCallback(() => {
    if (indexRequestedRef.current) return;
    indexRequestedRef.current = true;
    setIndexStatus("loading");
    fetch(`/api/search-index/${locale}`)
      .then((response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.json() as Promise<[string, string][]>;
      })
      .then((rows) => {
        setSearchIndex(new Map(Array.isArray(rows) ? rows : []));
        setIndexStatus("ready");
      })
      .catch(() => {
        // Fallback: keep filtering on title/description/tags only.
        setIndexStatus("error");
      });
  }, [locale]);

  // Read ?q= on load and on back/forward. Done from window.location instead of
  // next/navigation's useSearchParams: that hook opts the whole list out of
  // static prerendering, which would leave the homepage HTML without articles.
  useEffect(() => {
    // Syncing from the URL (external browser state) on mount / back-forward.
    const initial = readQueryFromLocation();
    if (initial) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setQuery(initial);
      ensureSearchIndex();
    }
    setUrlReady(true);
    const onPopState = () => setQuery(readQueryFromLocation());
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [ensureSearchIndex]);

  const pushQueryToUrl = useCallback(
    (value: string) => {
      const trimmed = value.trim();
      const params = new URLSearchParams(window.location.search);
      const current = params.get("q") ?? "";
      if (trimmed === current) return;

      if (trimmed) {
        params.set("q", trimmed);
      } else {
        params.delete("q");
      }
      const qs = params.toString();
      // history.replaceState keeps this a client-side update: no RSC round trip
      // to the server for every keystroke.
      window.history.replaceState(null, "", qs ? `${pathname}?${qs}` : pathname);
    },
    [pathname],
  );

  // Debounce URL updates so Korean IME composition is not interrupted.
  useEffect(() => {
    if (!urlReady || isComposingRef.current) return;

    const timer = window.setTimeout(() => {
      pushQueryToUrl(query);
    }, URL_SYNC_DELAY_MS);

    return () => window.clearTimeout(timer);
  }, [query, urlReady, pushQueryToUrl]);

  const filtered = useMemo(() => {
    // The index stores each body as a keyword bag (no word order), so a query
    // is matched as AND of its whitespace-separated terms: every term must
    // appear somewhere in the post's text. A single-word query behaves exactly
    // like the old substring match; "소니 스피커" now also finds posts holding
    // both words without being adjacent.
    const terms = normalizeQuery(query).split(/\s+/).filter(Boolean);
    if (terms.length === 0) return posts;
    return posts.filter((post) => {
      const text = textForPost(post, searchIndex);
      return terms.every((term) => text.includes(term));
    });
  }, [posts, query, searchIndex]);
  const indexPending =
    Boolean(normalizeQuery(query)) && indexStatus === "loading" && !searchIndex;

  const featured = filtered[0];
  const gridPosts = filtered.slice(1, 11);
  const thumbPosts = filtered.slice(11);

  return (
    <>
      <div className="mb-6">
        <label htmlFor="home-post-search" className="sr-only">
          {labels.searchLabel}
        </label>
        <input
          id="home-post-search"
          type="search"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            if (e.target.value.trim()) ensureSearchIndex();
          }}
          onFocus={ensureSearchIndex}
          onCompositionStart={() => {
            isComposingRef.current = true;
          }}
          onCompositionEnd={(e) => {
            isComposingRef.current = false;
            setQuery(e.currentTarget.value);
          }}
          onBlur={() => {
            isComposingRef.current = false;
          }}
          placeholder={labels.searchPlaceholder}
          className="w-full rounded-xl border border-border bg-surface px-4 py-3 font-sans text-sm text-foreground shadow-sm outline-none transition placeholder:text-muted-foreground focus:border-accent focus:ring-2 focus:ring-accent/20"
          autoComplete="off"
        />
      </div>

      <h2
        id="latest-posts-heading"
        className="mb-6 font-sans text-sm font-semibold uppercase tracking-wider text-muted-foreground"
      >
        {labels.latestPosts} ({filtered.length})
      </h2>

      {filtered.length === 0 ? (
        <p className="rounded-xl border border-dashed border-border bg-muted/40 p-8 text-center font-sans text-sm text-muted-foreground">
          {indexPending ? labels.searchLoading : labels.searchNoResults}
        </p>
      ) : (
        <div className="space-y-8">
          {featured ? (
            <PostCard
              post={featured}
              locale={locale}
              readMoreLabel={labels.readMore}
              variant="featured"
            />
          ) : null}

          {gridPosts.length > 0 ? (
            <div className="grid gap-6 sm:grid-cols-2">
              {gridPosts.map((post) => (
                <PostCard
                  key={post.slug}
                  post={post}
                  locale={locale}
                  readMoreLabel={labels.readMore}
                  variant="compact"
                />
              ))}
            </div>
          ) : null}

          {thumbPosts.length > 0 ? (
            <section aria-labelledby="archive-thumbs-heading">
              <h3
                id="archive-thumbs-heading"
                className="mb-4 font-sans text-xs font-semibold uppercase tracking-wider text-muted-foreground"
              >
                {labels.moreArticles}
              </h3>
              <div className="grid grid-cols-5 gap-2 sm:grid-cols-8 md:grid-cols-10">
                {thumbPosts.map((post) => (
                  <PostThumbnail key={post.slug} post={post} locale={locale} />
                ))}
              </div>
            </section>
          ) : null}
        </div>
      )}
    </>
  );
}

function HomePostListFallback({ labels }: Pick<HomePostListProps, "labels">) {
  return (
    <div
      className="mb-6 h-12 animate-pulse rounded-xl border border-border bg-muted/50"
      aria-hidden
    >
      <span className="sr-only">{labels.searchLabel}</span>
    </div>
  );
}

export function HomePostList(props: HomePostListProps) {
  return (
    <Suspense fallback={<HomePostListFallback labels={props.labels} />}>
      <HomePostListContent {...props} />
    </Suspense>
  );
}
