import * as THREE from "three";
import { liveryAtlasSize } from "@/lib/render/livery-atlas-size";
import { PORTED_PROJECTION } from "@/lib/render/livery-projection";
import type { LiveryFinish } from "@/types/f1";

/**
 * The LC-GT3's own liveries (`public/cars/lc-gt3/model/lc-gt3.glb`), drawn in code on the shared 2048x2048 5-panel
 * atlas (`PORTED_PROJECTION`: top, left side, right side, rear, front) that `ported-procedural-livery.ts` projects onto
 * the body's paint (`body_paint_primary`, `body_paint_accent`; carbon, glass, lamps and trim keep their own look).
 * The atlas is calibrated to `PROCEDURAL_BODY_PROFILES["lc-gt3"]`; the panels and the body's outline in each are in
 * the paint template, `docs/livery-templates/lc-gt3/lc-gt3-template.png` (and its line overlay; `npx tsx
 * scripts/cars/build-livery-templates.ts --models public/cars lc-gt3`).
 *
 * Every livery here is LibreCorsa's own: no real team, sponsor, brand or driver. The factory white and teal is the
 * model's own paint (`useModelPaint`, `src/lib/cars/lc-gt3-skins.ts`), not drawn here.
 */

export const LC_GT3_ATLAS_SIZE: number = PORTED_PROJECTION.atlasSize;

export interface LcGt3LiverySpec {
  id: string;
  name: string;
  number: string;
  finish: LiveryFinish;
  swatch: readonly [string, string] | readonly [string, string, string];
  /** The colour under everything, and what a canvas without 2D drawing falls back to */
  primary: string;
  /** How much of the bodywork's carbon stays bare (0..1), as the other painters use it */
  carbonExposure: number;
  /** Draws the livery on the full-size atlas (the context is already scaled to LC_GT3_ATLAS_SIZE) */
  paint: (ctx: CanvasRenderingContext2D) => void;
}

export const LC_GT3_LIVERIES: readonly LcGt3LiverySpec[] = [];

const BY_ID: ReadonlyMap<string, LcGt3LiverySpec> = new Map(LC_GT3_LIVERIES.map((l) => [l.id, l]));

export function lcGt3LiveryById(id: string): LcGt3LiverySpec | undefined {
  return BY_ID.get(id);
}

function isCapableCtx(ctx: CanvasRenderingContext2D | null | undefined): ctx is CanvasRenderingContext2D {
  return !!ctx && typeof ctx.save === "function" && typeof ctx.fillRect === "function" && typeof ctx.beginPath === "function";
}

export function renderLcGt3LiveryToContext(ctx: CanvasRenderingContext2D, spec: LcGt3LiverySpec, pixelSize = LC_GT3_ATLAS_SIZE): void {
  if (!isCapableCtx(ctx)) {
    const partial = ctx as Partial<CanvasRenderingContext2D> | null | undefined;
    if (partial && typeof partial.fillRect === "function") {
      partial.fillStyle = spec.primary;
      partial.fillRect(0, 0, pixelSize, pixelSize);
    }
    return;
  }
  const scale = pixelSize / LC_GT3_ATLAS_SIZE;
  ctx.save();
  if (scale !== 1) ctx.scale(scale, scale);
  ctx.fillStyle = spec.primary;
  ctx.fillRect(0, 0, LC_GT3_ATLAS_SIZE, LC_GT3_ATLAS_SIZE);
  spec.paint(ctx);
  ctx.restore();
}

const cache = new Map<string, THREE.CanvasTexture>();

export function getLcGt3LiveryAtlasTexture(id: string): THREE.CanvasTexture | null {
  const spec = lcGt3LiveryById(id);
  if (!spec || typeof document === "undefined" || typeof document.createElement !== "function") return null;
  const size = liveryAtlasSize(LC_GT3_ATLAS_SIZE);
  const key = `${id}@${size}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const canvas = document.createElement("canvas");
  if (!canvas || typeof canvas.getContext !== "function") return null;
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!isCapableCtx(ctx)) return null;
  renderLcGt3LiveryToContext(ctx, spec, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.name = `lc_gt3_livery_atlas_${id}`;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.flipY = false;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  cache.set(key, tex);
  return tex;
}

export function clearLcGt3LiveryCache(): void {
  for (const tex of cache.values()) tex.dispose();
  cache.clear();
}
