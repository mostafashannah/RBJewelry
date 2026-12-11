/** @type {import('next').NextConfig} */
const nextConfig = {
  experimental: {
    // Load these as normal node packages: bundling the `ws` WebSocket library
    // breaks it ("t.mask is not a function"), which Radwa's voice relies on.
    serverComponentsExternalPackages: ["msedge-tts", "ws"],
  },
  images: {
    // Serve product photos straight from Shopify's CDN. The built-in optimizer
    // would download and re-encode every image on this server (heavy CPU, RAM
    // and double bandwidth on shared hosting).
    unoptimized: true,
    remotePatterns: [
      { protocol: "https", hostname: "**.shopify.com" },
      { protocol: "https", hostname: "**.shopifycdn.com" },
      { protocol: "https", hostname: "cdn.shopify.com" },
      { protocol: "https", hostname: "scontent.cdninstagram.com" },
    ],
  },
  async headers() {
    return [
      // Prevent CDN from caching RSC payloads as full-page HTML.
      // Excludes /_next/static and public icons so they stay cacheable.
      {
        source: "/((?!_next/static|_next/image|icon-|apple-touch-icon|favicon|manifest\\.json|sw\\.js).*)",
        headers: [
          { key: "Vary", value: "RSC, Next-Router-Prefetch, Next-Router-State-Tree, Accept" },
          { key: "Cache-Control", value: "no-store, must-revalidate" },
        ],
      },
      {
        source: "/_next/static/:path*",
        headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }],
      },
    ];
  },
};

export default nextConfig;
