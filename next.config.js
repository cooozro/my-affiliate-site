/** @type {import('next').NextConfig} */
// #780 에픽 SSG + Hetzner VPS 전환 (2026-12-27)
//
// - VPS(Hetzner `blogger-factory`, 127.0.0.1:3200)는 `output: "standalone"`으로
//   빌드한다: `.next/standalone/server.js` 1프로세스가 `/api/**`·`/admin/**`만
//   담당하고, 공개 페이지(HTML)·`/images`·`/_next/static`은 Nginx가 직서빙한다.
// - Vercel 빌드는 손대지 않는다(VERCEL=1이면 output 미지정). Cloudflare OpenNext
//   빌드(`AIPICK_BUILD_TARGET=cloudflare`)도 기존과 동일하게 output 미지정.
const isVercel = process.env.VERCEL === "1";
const isCloudflareTarget = process.env.AIPICK_BUILD_TARGET === "cloudflare";
const useStandaloneOutput = !isVercel && !isCloudflareTarget;

const nextConfig = {
  ...(useStandaloneOutput ? { output: "standalone" } : {}),
  images: {
    // 모든 커버·본문 이미지는 public/images/posts 로컬 파일(1200px)이라
    // VPS에서는 이미지 최적화 프로세스 없이 정적 직서빙으로 충분하다(CPU 0).
    ...(useStandaloneOutput ? { unoptimized: true } : {}),
    remotePatterns: [
      { protocol: "https", hostname: "images.pexels.com", pathname: "/**" },
      { protocol: "https", hostname: "cdn.pixabay.com", pathname: "/**" },
      { protocol: "https", hostname: "images.unsplash.com", pathname: "/**" },
      { protocol: "https", hostname: "raw.githubusercontent.com", pathname: "/**" },
      { protocol: "https", hostname: "cdn.jsdelivr.net", pathname: "/**" },
    ],
  },
  typescript: {
    ignoreBuildErrors: true,
  },
  // Body images live in public/images/posts and are rendered with their
  // static /images/posts/... src. A file that is in the current deploy is
  // served by the static host directly (Nginx try_files on VPS = 0 Node CPU;
  // Vercel CDN = no Function call). A file uploaded since the last deploy
  // misses the static file and falls through to this afterFiles rewrite, which
  // serves it from GitHub via the existing media route.
  async rewrites() {
    return {
      beforeFiles: [],
      afterFiles: [
        {
          source: "/images/posts/:path*",
          destination: "/api/media/posts/:path*",
        },
      ],
      fallback: [],
    };
  },
  serverExternalPackages: ["@cursor/sdk"],
  // Keep heavy trees out of every serverless function bundle.
  // Public/admin post reads on Vercel use GitHub (posts-live / posts-admin),
  // so shipping content/posts into each function only burns Hobby Functions Storage.
  // On VPS the standalone bundle is assembled by ops/vps/deploy-aipick.sh, which
  // copies public/ and .next/static/ next to server.js and skips content/ (the
  // build already baked every public page into static HTML).
  outputFileTracingExcludes: {
    "*": [
      "./node_modules/@cursor/**",
      "./content/**",
      "./scripts/**",
      "./docs/**",
      "./data/**",
    ],
  },
};

module.exports = nextConfig;
