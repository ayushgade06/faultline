import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
  reactCompiler: true,
  // Workspace packages export raw .ts with .ts-suffixed relative imports; Turbopack resolves
  // those natively, transpilePackages makes the intent explicit (and covers webpack builds).
  transpilePackages: ["@faultline/engine", "@faultline/crumple", "@faultline/harness", "@faultline/agents", "@faultline/ai", "@faultline/proxy", "@faultline/worlds"],
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
