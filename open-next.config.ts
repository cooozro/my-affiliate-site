import { defineCloudflareConfig } from "@opennextjs/cloudflare";
import r2IncrementalCache from "@opennextjs/cloudflare/overrides/incremental-cache/r2-incremental-cache";
import doQueue from "@opennextjs/cloudflare/overrides/queue/do-queue";

/**
 * Cloudflare Workers (OpenNext) adapter config — alternative host for
 * aipick.shop. Purely additive: the Vercel build (`next build`) does not read
 * this file.
 *
 * - incrementalCache: R2 bucket `NEXT_INC_CACHE_R2_BUCKET` (wrangler.jsonc)
 *   holds prerendered HTML/RSC of the ISR routes (home 1800s, posts 3600s,
 *   feed 3600s, search-index 1800s).
 * - queue: Durable Object `NEXT_CACHE_DO_QUEUE` runs the time-based
 *   revalidations off the request path.
 * - tagCache: not set (dummy). `revalidateTag`/`revalidatePath` from the admin
 *   become no-ops until a D1/KV tag cache is bound; ISR windows still refresh.
 */
export default defineCloudflareConfig({
  incrementalCache: r2IncrementalCache,
  queue: doQueue,
});
