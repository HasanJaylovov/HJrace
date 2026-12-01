import type { NextConfig } from "next";
import { maskContentKeys } from "./src/lib/content-key-mask";

const basePath = (process.env.NEXT_PUBLIC_BASE_PATH || "").replace(/\/+$/, "");

// Other machines on the LAN testing `next dev` (e.g. NEXT_DEV_ORIGINS=192.168.1.196): Next blocks their dev requests otherwise
const devOrigins = (process.env.NEXT_DEV_ORIGINS || "").split(",").map((o) => o.trim()).filter(Boolean);

// A git worktree's node_modules live in the main checkout, outside the folder Turbopack takes as its root: name the
// main checkout here (NEXT_TURBOPACK_ROOT=/path/to/librecorsa) to build or run a worktree with Turbopack
const turbopackRoot = process.env.NEXT_TURBOPACK_ROOT;

// The key the hosted models are sealed with (docs/HOSTED-CONTENT.md; CI's secret, or .env.local): the bundle gets it
// masked (src/lib/sealed-content.ts reads it), never as written. Without it the game can't open hosted models
const contentSeal = maskContentKeys(process.env.LIBRECORSA_CONTENT_KEY);

const nextConfig: NextConfig = {
  reactStrictMode: true,
  ...(turbopackRoot ? { turbopack: { root: turbopackRoot } } : {}),
  ...(devOrigins.length ? { allowedDevOrigins: devOrigins } : {}),
  output: "export",
  env: { LC_CONTENT_SEAL: contentSeal },
  images: {
    unoptimized: true,
  },
  ...(basePath
    ? {
        basePath,
        assetPrefix: `${basePath}/`,
      }
    : {}),
};

export default nextConfig;

