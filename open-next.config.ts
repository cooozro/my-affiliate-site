import { defineCloudflareConfig } from "@opennextjs/cloudflare";
import r2IncrementalCache from "@opennextjs/cloudflare/overrides/incremental-cache/r2-incremental-cache";
import doQueue from "@opennextjs/cloudflare/overrides/queue/do-queue";

/**
 * Cloudflare Workers (OpenNext) adapter config — alternative host for
 * aipick.shop. Purely additive: the Vercel build (`next build`) does not read
 * this file.
 *
 * - incrementalCache: R2 bucket `NEXT_INC_CACHE_R2_BUCKET` (wrangler.jsonc)
 *   holds prerendered HTML/RSC of the ISR routes (home + search-index 7200s,
 *   posts + feed 21600s).
 * - queue: Durable Object `NEXT_CACHE_DO_QUEUE` runs the time-based
 *   revalidations off the request path.
 * - tagCache: not set (dummy). `revalidateTag`/`revalidatePath` from the admin
 *   become no-ops until a D1/KV tag cache is bound; ISR windows still refresh.
 * - enableCacheInterception: on a cache hit the routing layer answers straight
 *   from R2 (cached HTML/RSC) without booting NextServer — the main CPU saving
 *   under the Workers free plan (10 ms CPU per request). Misses, stale entries
 *   and routes outside the prerender manifest (404s, `/api/media`, admin)
 *   fall through to the normal handler, which re-renders and refills R2.
 *   Not PPR (this app does not use PPR).
 *
 * Header precedence check for 1.21.0 (@opennextjs/aws 4.3.0): the 4.3.1
 * header-merge fixes (headersAndCookiesPriority on cache-interception hits,
 * lowercased cached header keys, set-cookie merge) do not bite here because
 * next.config.js defines no `headers()` (routes-manifest `headers: []`),
 * proxy.ts sets no response headers (only redirects / next()), and every
 * cached meta header key is already lowercase. workerd cache hits carry a
 * single Cache-Control / Content-Type / Vary and no duplicate headers.
 */
export default defineCloudflareConfig({
  incrementalCache: r2IncrementalCache,
  queue: doQueue,
  enableCacheInterception: true,
});
