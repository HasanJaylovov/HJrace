import { createRequire } from "node:module";
import path from "node:path";
import type { NextConfig } from "next";

const basePath = (process.env.NEXT_PUBLIC_BASE_PATH || "").replace(/\/+$/, "");

// Other machines on the LAN testing `next dev` (e.g. NEXT_DEV_ORIGINS=192.168.1.196): Next blocks their dev requests otherwise
const devOrigins = (process.env.NEXT_DEV_ORIGINS || "").split(",").map((o) => o.trim()).filter(Boolean);

// A git worktree's node_modules live in the main checkout, outside the folder Turbopack takes as its root: name the
// main checkout here (NEXT_TURBOPACK_ROOT=/path/to/librecorsa) to build or run a worktree with Turbopack
const turbopackRoot = process.env.NEXT_TURBOPACK_ROOT;

// One three.js for the whole bundle. Webpack looks for a package in every node_modules up the tree, including a
// node_modules inside node_modules, which Node skips: a copied node_modules carrying a link to another checkout's then
// gives the libraries' `three` (takram, postprocessing) a second copy, and their `instanceof WebGLRenderer` fails on the
// game's renderer (the physical sky stopped with "reading 'hasFeature'"). Every `three` request goes to the package
// Node finds from here.
const threeDir = path.dirname(path.dirname(createRequire(path.join(process.cwd(), "package.json")).resolve("three")));
const oneThree: Record<string, string> = {
  three$: path.join(threeDir, "build/three.module.js"),
  "three/webgpu$": path.join(threeDir, "build/three.webgpu.js"),
  "three/tsl$": path.join(threeDir, "build/three.tsl.js"),
  "three/addons": path.join(threeDir, "examples/jsm"),
  "three/examples/jsm": path.join(threeDir, "examples/jsm"),
  "three/src": path.join(threeDir, "src"),
};

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // Always set: with a `webpack` config and no `turbopack` one, Next 16 stops a default (Turbopack) `next dev` / `next build`
  turbopack: turbopackRoot ? { root: turbopackRoot } : {},
  ...(devOrigins.length ? { allowedDevOrigins: devOrigins } : {}),
  output: "export",
  webpack: (config: { resolve: { alias: Record<string, unknown> } }) => {
    config.resolve.alias = { ...config.resolve.alias, ...oneThree };
    return config;
  },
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

