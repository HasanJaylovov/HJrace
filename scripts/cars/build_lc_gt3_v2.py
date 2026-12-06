"""
LC-GT3 body, v2: concept 03 matched 1:1 through its own two views.

The concept's two images (docs/cars/lc-gt3/concepts/03-front.png, 03-rear.png) were shot by cameras we solve from the
wheels' centres and heights (lc_gt3_v2/cameras.json). Through those cameras:
  - the shell's longitudinal lines (lc_gt3_v2/lines.json) were fitted to the car's outline in both images, kept smooth
    and inside the GT3 width (scripts/cars/lc_gt3_v2/lc_gt3_shell.py builds the loft from them);
  - the grille and tail light rings, the windows, the dark panels and the bonnet vents are outlines traced on the
    images (lc_gt3_v2/*.json), cast back onto the shell along the cameras' rays and cut in;
  - the teal and the carbon under the grille are regions drawn on the body (lc_gt3_v2/lc_gt3_regions.py), traced over
    the concept's teal cast onto the shell, so their edges are clean curves.
The aero, mirrors and small parts are placed against the same views (lc_gt3_v2/lc_gt3_v2.py). The wheels, cockpit, rig,
materials and export are the v1 script's (build_lc_gt3_body.py), so the game sees the same nodes and materials.

  python3 scripts/cars/build_lc_gt3_v2.py [--out public/cars/lc-gt3/model/lc-gt3.glb]      (with `pip install bpy`)
      [--compare docs/cars/lc-gt3/renders/v2-compare.png] [--renders DIR] [--blend FILE] [--samples 32]
Also runs inside a Blender session (exec the file with `__name__ = "__main__"` and `sys.argv` set).
"""
import argparse
import importlib
import json
import math
import os
import sys

import bpy
import numpy as np
from mathutils import Vector

HERE = os.path.dirname(os.path.abspath(__file__))
DATA = os.path.join(HERE, "lc_gt3_v2")
REPO = os.path.abspath(os.path.join(HERE, "..", ".."))
CONCEPTS = os.path.join(REPO, "docs", "cars", "lc-gt3", "concepts")
REFS = {"front": os.path.join(CONCEPTS, "03-front.png"), "rear": os.path.join(CONCEPTS, "03-rear.png")}
for p in (HERE, DATA):
    if p not in sys.path:
        sys.path.insert(0, p)


def load_v1():
    spec = importlib.util.spec_from_file_location("lc_gt3_v1", os.path.join(HERE, "build_lc_gt3_body.py"))
    v1 = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(v1)
    return v1


def J(name):
    return json.load(open(os.path.join(DATA, name)))


def concept_camera(name, pose):
    yaw, pitch, roll = (math.radians(a) for a in pose["ypr"])
    fwd = Vector((math.cos(pitch) * math.cos(yaw), math.cos(pitch) * math.sin(yaw), math.sin(pitch)))
    right = fwd.cross(Vector((0, 0, 1))).normalized()
    up = right.cross(fwd)
    from mathutils import Matrix
    m = Matrix((right, up, -fwd)).transposed().to_4x4()
    m.translation = Vector(pose["pos"])
    cd = bpy.data.cameras.new("REF_" + name)
    cam = bpy.data.objects.new("REF_" + name, cd)
    bpy.context.scene.collection.objects.link(cam)
    cam.matrix_world = m
    cd.sensor_fit = "HORIZONTAL"
    cd.sensor_width = 36.0
    cd.lens = pose["lens"]
    return cam


def tidy(shell, angle_deg=0.4):
    """The cuts leave fans of coplanar slivers inside each loft quad: merge them back (never across a material edge)
    and drop what is left degenerate"""
    import bmesh
    bm = bmesh.new()
    bm.from_mesh(shell.data)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-5)
    bmesh.ops.dissolve_limit(bm, angle_limit=math.radians(angle_deg), verts=bm.verts, edges=bm.edges, delimit={"MATERIAL"})
    bmesh.ops.dissolve_degenerate(bm, dist=1e-5, edges=bm.edges)
    bmesh.ops.triangulate(bm, faces=[f for f in bm.faces if len(f.verts) > 4], quad_method="BEAUTY", ngon_method="BEAUTY")
    bm.to_mesh(shell.data)
    bm.free()


def build_body(v1, S, K, V2, R, pal):
    """The v2 shell with every cut and zone, and its parts; returns (shell, parts)"""
    L = J("lines.json")
    shell, _ys, _c = S.build_shell_v2(L, name="shell")
    shell.data.materials.append(pal["paint"])
    v1.NOSE_Y, v1.TAIL_Y = L["nose_y"], L["tail_y"]
    v1.cut_arches(shell, pal)
    parts = []
    cams = J("cameras.json")
    cf, cr = bpy.data.objects.get("REF_front") or concept_camera("front", cams["front"]), bpy.data.objects.get("REF_rear") or concept_camera("rear", cams["rear"])
    rings = J("rings.json")
    shell, _fo, _fr = V2.lozenge(v1, K, shell, pal, parts, cf, rings["front"], -1, light="light_front", name="front")
    shell, _to, _tr = V2.lozenge(v1, K, shell, pal, parts, cr, rings["rear"], +1, light="light_rear", name="rear")
    shell = V2.vents_from_image(v1, K, shell, pal, parts, cf, J("vent_loops.json")["front"])
    # Rain light (Art. 257A, 503.3.c): on the centre line under the tail ring, 0.45 m up
    loc, _n = v1.Probe(shell).surface("y", 0.0, 0.45, from_hi=True)
    parts.append(v1.box("rain_light", (0.0, float(loc[1]) + 0.004, 0.45), (0.07, 0.012, 0.035), pal["light_rain"], bevel=0.004))
    names = [m.name for m in shell.data.materials]

    def mi(m):
        if m.name not in names:
            shell.data.materials.append(m)
            names.append(m.name)
        return names.index(m.name)

    i_paint, i_teal, i_glass, i_carbon = mi(pal["paint"]), mi(pal["accent"]), mi(pal["glass"]), mi(pal["carbon"])
    cfm, crm = K.mirrored_camera(cf, "REFM_front"), K.mirrored_camera(cr, "REFM_rear")
    win, dark = J("windows.json"), J("dark_loops.json")
    # The wheels hide what is behind them from each camera while the paint is read off the images
    temp = v1.place_wheels(pal)
    occ = [o for o in bpy.data.objects if o.name.startswith("WHEEL_") and o.type == "MESH"]

    def layers(v):
        return [(dark[v], i_carbon), (win[v], i_glass)]

    K.SIGMA = 5.0
    shell = K.cut_and_paint(v1, shell, {"front": (cf, cfm, layers("front")), "rear": (cr, crm, layers("rear"))}, i_paint, occ,
                            split_y=0.25, blend=10.0)
    shell, lip = V2.paint_carbon(v1, R, shell, pal)
    shell, counts = V2.paint_teal(v1, R, shell, pal)
    counts.update(lip)
    print("teal regions", counts)
    V2.geometric_zones(shell, pal)
    tidy(shell)
    for o in [o for o in bpy.data.objects if o.name.startswith(("WHEEL_", "HUB_"))]:
        bpy.data.objects.remove(o, do_unlink=True)
    for cam in (cfm, crm):
        bpy.data.objects.remove(cam, do_unlink=True)
    shell.name = "shell"
    V2.build_parts(v1, pal, parts, v1.Probe(shell))
    return shell, parts


def compare(v1, out, samples=32):
    """The concept's two images beside renders through their matched cameras"""
    sc = bpy.context.scene
    rows = []
    for name in ("front", "rear"):
        sc.camera = bpy.data.objects["REF_" + name]
        sc.render.resolution_x, sc.render.resolution_y, sc.render.resolution_percentage = 1376, 768, 100
        tmp = os.path.join(os.path.dirname(os.path.abspath(out)), f"_cmp_{name}.png")
        sc.render.filepath = tmp
        sc.render.image_settings.file_format = "PNG"
        sc.render.image_settings.color_mode = "RGBA"
        bpy.ops.render.render(write_still=True)
        imgs = []
        for p in (REFS[name], tmp):
            im = bpy.data.images.load(p, check_existing=False)
            a = np.array(im.pixels[:], dtype=np.float32).reshape(im.size[1], im.size[0], 4)
            bpy.data.images.remove(im)
            imgs.append(a)
        os.remove(tmp)
        rows.append(np.concatenate(imgs, axis=1))
    A = np.concatenate(rows[::-1], axis=0)
    A[..., 3] = 1.0
    im = bpy.data.images.new("_cmp", A.shape[1], A.shape[0], alpha=True)
    im.pixels.foreach_set(A.ravel())
    im.filepath_raw = out
    im.file_format = "PNG"
    im.save()
    bpy.data.images.remove(im)


def main():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else sys.argv[1:]
    ap = argparse.ArgumentParser(prog="build_lc_gt3_v2.py")
    ap.add_argument("--out", default=os.path.join(REPO, "public/cars/lc-gt3/model/lc-gt3.glb"))
    ap.add_argument("--compare", default=None, help="write the concept-beside-render sheet here")
    ap.add_argument("--renders", default=None, help="directory for the v1 studio stills")
    ap.add_argument("--views", default="front34,rear34,rearL34,side,front,rear,top")
    ap.add_argument("--blend", default=None)
    ap.add_argument("--samples", type=int, default=32)
    ap.add_argument("--gpu", action="store_true", help="render with OptiX")
    opts = ap.parse_args(argv)

    v1 = load_v1()
    import lc_gt3_knife as K, lc_gt3_shell as S, lc_gt3_v2 as V2, lc_gt3_regions as R
    for m in (K, S, V2, R):
        importlib.reload(m)
    if bpy.app.background:
        v1.reset()
    else:
        # inside a running Blender: clear the scene without resetting the session's preferences and add-ons
        for o in list(bpy.data.objects):
            bpy.data.objects.remove(o, do_unlink=True)
        for coll in (bpy.data.meshes, bpy.data.materials, bpy.data.cameras, bpy.data.lights, bpy.data.curves, bpy.data.worlds):
            for d in list(coll):
                coll.remove(d)
        for img in [i for i in bpy.data.images if i.users == 0]:
            bpy.data.images.remove(img)
    cams = J("cameras.json")
    for name in ("front", "rear"):
        concept_camera(name, cams[name])
    pal = v1.palette()
    v1.build_exterior = lambda pal_: build_body(v1, S, K, V2, R, pal_)
    car, rig, steer_info = v1.build_car(pal)
    extras, dims = v1.car_extras(rig, steer_info)
    extras["source"] = dict(extras["source"], note="Modelled procedurally by scripts/cars/build_lc_gt3_v2.py, matched to LibreCorsa's own concept 03 through its two views")
    v1.export_glb(opts.out, car)
    written = v1.patch_extras(opts.out, extras)
    missing = [n for n in ["CAR", "BODY", "STEER"] + [f"WHEEL_{c}{s}" for c in ("LF", "RF", "LR", "RR") for s in ("", "_RIM", "_TYRE")] if n not in written["nodes"]]
    per = {n: v1.tri_count([o]) for n, o in rig.items()}
    print(json.dumps({"out": opts.out, "dims": dims, "perObject": per, "triangles": written["triangles"], "bytes": written["bytes"],
                      "materials": written["materials"], "missing": missing}, indent=1))
    if missing:
        raise SystemExit(f"[lc-gt3] missing nodes: {missing}")
    if opts.blend:
        bpy.ops.wm.save_as_mainfile(filepath=os.path.abspath(opts.blend))
    if opts.compare or opts.renders:
        v1.studio(opts.samples)
        sc = bpy.context.scene
        if opts.gpu:
            prefs = bpy.context.preferences.addons["cycles"].preferences
            prefs.compute_device_type = "OPTIX"
            prefs.get_devices()
            for d in prefs.devices:
                d.use = d.type == "OPTIX"
            sc.cycles.device = "GPU"
        if opts.compare:
            compare(v1, opts.compare, opts.samples)
        if opts.renders:
            sc.render.resolution_x, sc.render.resolution_y = 1600, 900
            v1.render_views(opts.renders, views=opts.views.split(","), samples=opts.samples)


if __name__ == "__main__":
    main()
