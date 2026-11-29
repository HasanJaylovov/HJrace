import * as THREE from "three/webgpu";

/*
 * `?profile` only: when a shader reads a vertex attribute its geometry lacks (three warns 'AttributeNode: Vertex
 * attribute "uv" not found on geometry.' and reads zero), says which object and material, once each: three's own
 * warning names neither. The owner's Ultra sessions at RISE (Windows) log it several times; on a Mac it doesn't
 * happen (15 cars, the rungs off, a night race, an autopilot lap), so the next log names the culprit.
 */

if (typeof window !== "undefined" && new URLSearchParams(window.location.search).has("profile")) {
  type Builder = { hasGeometryAttribute(n: string): boolean; object?: THREE.Object3D | null; material?: THREE.Material | null; geometry?: THREE.BufferGeometry | null };
  const proto = (THREE as unknown as { AttributeNode: { prototype: { generate(b: unknown, o?: unknown): unknown; getAttributeName(b: unknown): string } } }).AttributeNode
    .prototype;
  const own = proto.generate;
  const seen = new Set<string>();
  proto.generate = function (builder: unknown, output?: unknown) {
    const b = builder as Builder;
    const name = this.getAttributeName(builder);
    if (!b.hasGeometryAttribute(name)) {
      const path: string[] = [];
      for (let o = b.object; o && path.length < 6; o = o.parent) path.push(o.name || o.type);
      const key = `${name}|${path.join("<")}|${b.material?.name}`;
      if (!seen.has(key)) {
        seen.add(key);
        console.warn(
          `[gpu] attribute "${name}" missing: ${path.join(" < ")}; material "${b.material?.name ?? ""}" (${b.material?.type}); its attributes: ${Object.keys(b.geometry?.attributes ?? {}).join(", ")}`
        );
      }
    }
    return own.call(this, builder, output);
  };
}
