import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  experimental: {
    // Keep pages the user has already opened in the client router cache for 30 seconds,
    // so switching back to them is instant. Every write in the UI calls router.refresh(),
    // which drops these cached pages, so the user's own changes never show stale data;
    // changes made elsewhere (other users, MCP, the sheet worker) appear within 30 seconds.
    staleTimes: { dynamic: 30 },
  },
  async headers() {
    return [
      {
        source: "/sw.js",
        headers: [{ key: "Cache-Control", value: "no-cache" }],
      },
    ];
  },
  async rewrites() {
    // Local-upload packagers can omit dot-directories. Keep the public RFC
    // paths while compiling their handlers from a normal application folder.
    return [
      { source: "/.well-known/oauth-protected-resource/mcp", destination: "/oauth-metadata/protected-resource" },
      { source: "/.well-known/oauth-protected-resource", destination: "/oauth-metadata/protected-resource" },
      { source: "/.well-known/oauth-authorization-server", destination: "/oauth-metadata/authorization-server" },
    ];
  },
};

export default nextConfig;
