/** @type {import('next').NextConfig} */
const nextConfig = {
  images: {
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
  // served by the static host directly (Cloudflare Workers Static Assets =
  // 0 ms CPU, Vercel CDN = no Function call). A file uploaded since the last
  // deploy misses the static file and falls through to this afterFiles
  // rewrite, which serves it from GitHub via the existing media route.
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
