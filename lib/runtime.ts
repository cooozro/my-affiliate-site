/**
 * Runtime probe for the Cloudflare Workers host (deployed through
 * @opennextjs/cloudflare). Workers reports navigator.userAgent as
 * "Cloudflare-Workers"; Node.js / Vercel / browsers never do.
 *
 * Used to switch the serverless-only code paths (GitHub as the post store,
 * no local filesystem) on when the app runs on Workers, where process.env
 * has no VERCEL flag and `content/` / `public/` are not on disk.
 */
export function isCloudflareWorkersRuntime(): boolean {
  return (
    typeof navigator !== "undefined" &&
    (navigator as { userAgent?: string }).userAgent === "Cloudflare-Workers"
  );
}
