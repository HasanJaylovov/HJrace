import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { moveToDriverHeadLayer } from "./layers";
import { applyPaintFinish, SATIN_PAINT } from "./paint-finish";

/**
 * The driver's helmet for a car body without a driver of its own (the 2026 Prototype's): an aero shell in the livery's
 * primary colour, a secondary band and chin, an accent stripe over the crown, a mirrored visor and the HANS collar.
 * Plain geometry with no lettering. Centred on its origin: +X left, +Y up, +Z forward.
 *
 * It sits on the driver-head layer, so the cockpit view leaves it out while it still shadows the cockpit.
 */
export interface DriverHelmet {
  group: THREE.Group;
  setColours: (primary: string, secondary: string, accent: string) => void;
  dispose: () => void;
}

/** Shell radii (m): a little narrower than long, like a race helmet */
const R = 0.134;
const SCALE = new THREE.Vector3(0.95, 1.0, 1.1);

/** Default colours: primary shell, secondary band and chin, accent stripe */
const PRIMARY = 0x00a1de;
const SECONDARY = 0x0f172a;
const ACCENT = 0xfad201;
const VISOR = 0x101418;
const COLLAR = 0x141414;

type HelmetPart = "primary" | "accent" | "secondary" | "visor" | "collar";

/** The helmet's shapes, each with the transform it sits at in the group */
function helmetShapes(): { part: HelmetPart; geo: THREE.BufferGeometry; matrix: THREE.Matrix4 }[] {
  const scaled = new THREE.Matrix4().makeScale(SCALE.x, SCALE.y, SCALE.z);
  const collar = new THREE.Matrix4().compose(
    new THREE.Vector3(0, -0.125, -0.02),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(Math.PI / 2, 0, Math.PI * 0.8)),
    new THREE.Vector3(1, 1, 1)
  );
  return [
    // Shell, open at the neck
    { part: "primary", geo: new THREE.SphereGeometry(R, 32, 24, 0, Math.PI * 2, 0, Math.PI * 0.78), matrix: scaled },
    // Accent stripe front to back over the crown
    { part: "accent", geo: new THREE.SphereGeometry(R * 1.004, 8, 24, Math.PI * 0.5 - 0.09, 0.18, 0, Math.PI * 0.62), matrix: scaled },
    // Band around the lower shell and the chin bar
    { part: "secondary", geo: new THREE.SphereGeometry(R * 1.003, 32, 6, 0, Math.PI * 2, Math.PI * 0.6, Math.PI * 0.16), matrix: scaled },
    // Visor: a window on +Z (phi = pi / 2 faces +Z in three's sphere)
    {
      part: "visor",
      geo: new THREE.SphereGeometry(R * 1.008, 24, 10, Math.PI * 0.18, Math.PI * 0.64, Math.PI * 0.36, Math.PI * 0.19),
      matrix: scaled,
    },
    // HANS collar on the shoulders
    { part: "collar", geo: new THREE.TorusGeometry(0.105, 0.03, 10, 28, Math.PI * 1.4), matrix: collar },
  ];
}

const satinPaint = (hex: number, vertexColors = false) => {
  const m = new THREE.MeshPhysicalMaterial({ color: hex, vertexColors });
  applyPaintFinish(m, SATIN_PAINT);
  return m;
};
const visorMaterial = () => new THREE.MeshPhysicalMaterial({ color: VISOR, metalness: 0.9, roughness: 0.06, clearcoat: 1 });

export function createDriverHelmet(): DriverHelmet {
  const group = new THREE.Group();
  group.name = "DRIVER_HELMET";
  const primary = satinPaint(PRIMARY);
  const secondary = satinPaint(SECONDARY);
  const accent = satinPaint(ACCENT);
  const visorMat = visorMaterial();
  const collarMat = new THREE.MeshStandardMaterial({ color: COLLAR, roughness: 0.8 });
  const materials: Record<HelmetPart, THREE.Material> = { primary, accent, secondary, visor: visorMat, collar: collarMat };
  const geometries: THREE.BufferGeometry[] = [];
  for (const { part, geo, matrix } of helmetShapes()) {
    geometries.push(geo);
    const mesh = new THREE.Mesh(geo, materials[part]);
    matrix.decompose(mesh.position, mesh.quaternion, mesh.scale);
    mesh.castShadow = true;
    group.add(mesh);
  }

  moveToDriverHeadLayer(group);

  return {
    group,
    setColours: (p, s, a) => {
      primary.color.set(p);
      secondary.color.set(s);
      accent.color.set(a);
    },
    dispose: () => {
      for (const g of geometries) g.dispose();
      for (const m of [primary, secondary, accent, visorMat, collarMat]) m.dispose();
      group.removeFromParent();
    },
  };
}

/** The opponents' helmet parts, built once and shared by every opponent for the page's life (a few kB) */
let opponentShared: { paint: THREE.BufferGeometry; visor: THREE.BufferGeometry; paintMat: THREE.Material; visorMat: THREE.Material } | null =
  null;

/**
 * An opponent's stand-in helmet (a ported car without a driver of its own): the same shapes in the default colours, in
 * two draws instead of five. The shell, stripe, band and collar are one mesh coloured per vertex (the collar takes the
 * shell's satin finish), the visor the other, and every opponent shares the geometry and the two materials. Five
 * draws a car cost an AI field about 45 draws a frame in the outside views. `setColours` does nothing: the colours are
 * shared. `dispose` takes it out of the scene and leaves the shared parts.
 */
export function createOpponentDriverHelmet(): DriverHelmet {
  if (!opponentShared) {
    const colourOf: Record<Exclude<HelmetPart, "visor">, THREE.Color> = {
      primary: new THREE.Color(PRIMARY),
      accent: new THREE.Color(ACCENT),
      secondary: new THREE.Color(SECONDARY),
      collar: new THREE.Color(COLLAR),
    };
    const paintParts: THREE.BufferGeometry[] = [];
    let visor: THREE.BufferGeometry | null = null;
    for (const { part, geo, matrix } of helmetShapes()) {
      geo.applyMatrix4(matrix);
      if (part === "visor") {
        visor = geo;
        continue;
      }
      const c = colourOf[part];
      const n = geo.getAttribute("position").count;
      const colours = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) colours.set([c.r, c.g, c.b], i * 3);
      geo.setAttribute("color", new THREE.BufferAttribute(colours, 3));
      paintParts.push(geo);
    }
    const paint = mergeGeometries(paintParts, false);
    for (const g of paintParts) g.dispose();
    if (!paint || !visor) throw new Error("driver-helmet: the opponent helmet's parts did not merge");
    opponentShared = { paint, visor, paintMat: satinPaint(0xffffff, true), visorMat: visorMaterial() };
  }
  const group = new THREE.Group();
  group.name = "DRIVER_HELMET";
  for (const [geo, mat] of [
    [opponentShared.paint, opponentShared.paintMat],
    [opponentShared.visor, opponentShared.visorMat],
  ] as const) {
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = true;
    group.add(mesh);
  }
  moveToDriverHeadLayer(group);
  return { group, setColours: () => {}, dispose: () => group.removeFromParent() };
}
