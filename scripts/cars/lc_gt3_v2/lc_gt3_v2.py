"""LC-GT3 v2: the body fitted to concept 03 through cameras matched on its wheels. Runs inside Blender with the v1
script loaded as `v1` (helpers, palette, parts, rig and export) and the shell / knife modules."""
import bpy, json, math, os
import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree

HERE = os.path.dirname(os.path.abspath(__file__))
def J(name): return json.load(open(os.path.join(HERE, name)))

def resample(loop, n):
    P = np.array(loop, float); P = np.vstack([P, P[:1]])
    s = np.r_[0, np.cumsum(np.linalg.norm(np.diff(P, axis=0), axis=1))]
    t = np.linspace(0, s[-1], n, endpoint=False)
    return np.c_[np.interp(t, s, P[:, 0]), np.interp(t, s, P[:, 1])]

def ring_centre_px(ring, n=160):
    """The LED ring's centre line in pixels: outer and inner edges resampled from matching start angles, averaged"""
    o, i = np.array(ring["outer"], float), np.array(ring["inner"], float)
    c = o.mean(0)
    def by_angle(P):
        a = np.arctan2(P[:, 1] - c[1], P[:, 0] - c[0]); k = np.argmin(np.abs(a - np.pi)); P = np.roll(P, -k, 0)
        area = 0.5 * np.sum(P[:, 0] * np.roll(P[:, 1], -1) - np.roll(P[:, 0], -1) * P[:, 1])
        if area < 0: P = P[::-1]
        a = np.arctan2(P[:, 1] - c[1], P[:, 0] - c[0]); P = np.roll(P, -int(np.argmin(np.abs(a - np.pi))), 0)
        return resample(P, n)
    return 0.5 * (by_angle(o) + by_angle(i))

def ray_hits(cam, px, bvh, K):
    eye = cam.matrix_world.translation.copy(); out = []
    for u, v in px:
        h = bvh.ray_cast(eye, K.ray_dir(cam, u, v), 30.0)
        out.append(np.array(h[0]) if h[0] is not None else None)
    return out

def symmetric_outline(P3, n=120):
    """A closed outline in the (x, z) plane, symmetric about x = 0, from 3D points seen from one side: polar radius
    about the centre, averaged with its mirror image"""
    Q = np.array([p for p in P3 if p is not None])
    xz = Q[:, [0, 2]]; c = np.array([0.0, xz[:, 1].mean()])
    ang = np.arctan2(xz[:, 1] - c[1], xz[:, 0] - c[0]); r = np.linalg.norm(xz - c, axis=1)
    A = np.r_[ang, np.pi - ang]; R = np.r_[r, r]; A = (A + np.pi) % (2 * np.pi) - np.pi
    o = np.argsort(A); A, R = A[o], R[o]
    t = np.linspace(-np.pi, np.pi, n, endpoint=False)
    Rw = np.interp(t, np.r_[A - 2*np.pi, A, A + 2*np.pi], np.r_[R, R, R])
    k = np.exp(-0.5 * (np.arange(-3, 4) / 1.2) ** 2); k /= k.sum()
    Rw = np.convolve(np.r_[Rw[-3:], Rw, Rw[:3]], k, "same")[3:-3]
    ys = Q[:, 1]
    return np.c_[c[0] + Rw * np.cos(t), c[1] + Rw * np.sin(t)], float(np.median(ys)), float(ys.min()), float(ys.max())

def lozenge(v1, K, shell, pal, parts, cam, ring, end, depth=0.075, light="light_front", name="front"):
    bvh = BVHTree.FromObject(shell, bpy.context.evaluated_depsgraph_get())
    hits = ray_hits(cam, ring_centre_px(ring), bvh, K)
    outline, ymed, ymin, ymax = symmetric_outline(hits)
    probe = v1.Probe(shell)
    ring3 = []
    for u, v in outline:
        loc, _n = probe.surface("y", u, v, from_hi=(end > 0))
        ring3.append((u, (loc[1] if loc is not None else ymed) + (0.001 if end > 0 else -0.001), v))
    ring3 = np.array(ring3)
    if end < 0:   # nose: the recess goes in towards +y
        back = ring3[:, 1].max() + depth
        shell = v1.recess(shell, outline, "y", ring3[:, 1].min() - 0.4, back, pal["black"])
        panel_y = back - 0.006
    else:
        back = ring3[:, 1].min() - depth
        shell = v1.recess(shell, outline, "y", back, ring3[:, 1].max() + 0.4, pal["black"])
        panel_y = back + 0.006
    parts.append(v1.polyline_tube([tuple(p) for p in ring3], 0.0085, pal[light], f"{name}_led_ring"))
    grille = v1.textured_mat("grille_mesh_insert", v1.mesh_texture())
    parts.append(v1.flat_panel(v1.offset_poly(outline, -0.002), "y", panel_y, grille, f"grille_{name}", uv_scale=0.06))
    return shell, outline, ring3


def vents_from_image(v1, K, shell, pal, parts, cam, loops, depth=0.035):
    """Each vent outline on the concept (seen on the car's +x side) is cast onto the shell, its top-view outline made
    symmetric, recessed into the bonnet or wing top, and filled with louvres; the -x side's is its mirror image"""
    bvh = BVHTree.FromObject(shell, bpy.context.evaluated_depsgraph_get())
    probe = v1.Probe(shell)
    for loop in loops:
        px = resample(loop, 48)
        hits = [h for h in ray_hits(cam, px, bvh, K) if h is not None]
        if len(hits) < 10:
            continue
        xy = np.array([(h[0], h[1]) for h in hits])
        xy = v1.rounded_poly([tuple(p) for p in xy[::3]], 0.02)
        for side in (1, -1):
            pp = np.array([(side * abs(x), y) for x, y in xy])
            if side < 0:
                pp = pp[::-1]
            zs = [probe.surface("z", u, v)[0] for u, v in pp]
            zs = [z[2] for z in zs if z is not None]
            if not zs:
                continue
            zmin = min(zs)
            shell = v1.recess(shell, pp, "z", zmin - depth, 2.0, pal["grille"])
            n = max(4, int(np.ptp(pp[:, 1]) / 0.035))
            parts += v1.louvres(pp, "z", zmin - 0.004, 0.02, n, pal["black"], along="v", tilt=-30)
            probe = v1.Probe(shell)
    return shell


# ---------------------------------------------------------------------------------------------------------------
# Aero and small parts, placed to concept 03 (positions checked by overlay through the matched cameras)
# ---------------------------------------------------------------------------------------------------------------
P = dict(
    splitter=dict(front_y=-2.17, back_y=-1.72, half=0.975, z0=0.05, z1=0.068, lead=0.085, lead_corner=0.03),
    canards=[(0.215, 0.20, 0.13, -1.98), (0.31, 0.15, 0.10, -1.95)],   # (z, chord, span, y)
    diffuser=dict(y0=1.45, y1=2.13, x=0.80, strakes=(-0.62, -0.37, -0.12, 0.12, 0.37, 0.62), z_end=0.36),
    wing=dict(chord=0.30, le_y=1.86, le_z=1.10, aoa=9.0, half=0.95, neck_x=0.33, deck=(1.50, 0.93)),
    mirror=dict(x=0.97, y=-0.30, z=0.93),
    skirt=dict(y0=-0.95, y1=0.95, x_in=0.80, x_out=0.995),
    exhaust=dict(x_tip=0.995, ys=(0.74, 0.82), z=0.265),   # side exits ahead of the rear wheels (Art. 314)
    filler=dict(y=1.24, z=0.86),                          # right rear quarter, 0.42 m behind the exits (Art. 401)
)

def build_parts(v1, pal, parts, probe, p=P):
    s = p["splitter"]
    # the blade follows the bumper's plan just above it, standing proud of it by more at the centre than the corners
    def bumper_y(x):
        for zq in (0.13, 0.17, 0.21):
            loc, _n = probe.surface("y", x, zq, from_hi=False)
            if loc is not None and loc[1] < -1.6:
                return float(loc[1])
        return s["front_y"] + 0.10
    xs = np.linspace(0.0, s["half"] - 0.02, 12)
    front = [(x, bumper_y(x) - (s["lead"] - (s["lead"] - s["lead_corner"]) * (x / s["half"]) ** 2)) for x in xs]
    edge = [(-x, y) for x, y in front[:0:-1]] + front
    plan = np.array(edge + [(s["half"], front[-1][1] + 0.06), (s["half"], s["back_y"]), (-s["half"], s["back_y"]),
                            (-s["half"], front[-1][1] + 0.06)])
    parts.append(v1.prism_solid(plan, "z", s["z0"], s["z1"], pal["carbon"], "splitter"))
    fy = lambda x: float(np.interp(abs(x), [q[0] for q in front], [q[1] for q in front]))
    for x in (-0.62, -0.31, 0.0, 0.31, 0.62):
        y0 = fy(x)
        parts.append(v1.extrude_x([(y0 + 0.01, s["z1"]), (y0 + 0.15, s["z1"]), (y0 + 0.15, s["z1"] + 0.05),
                                   (y0 + 0.05, s["z1"] + 0.05)], x - 0.004, x + 0.004, pal["carbon"], "strake"))
    for side in (1, -1):
        x0, x1 = sorted((side * (s["half"] - 0.015), side * s["half"]))
        yf = front[-1][1]
        parts.append(v1.extrude_x([(yf + 0.01, s["z1"]), (s["back_y"], s["z1"]), (s["back_y"], s["z1"] + 0.07),
                                   (yf + 0.06, s["z1"] + 0.07)], x0, x1, pal["carbon"], "fence"))
        for k, (zc, chord, span, yc) in enumerate(p["canards"]):
            loc, _n = probe.surface("y", side * (0.93 - span / 2), zc, from_hi=False)
            yb = (loc[1] if loc is not None else yc) + 0.01
            blade = v1.box("canard", (0, 0, 0), (span, chord, 0.006), pal["carbon"], bevel=0.002)
            blade.location = (side * (0.995 - span / 2), yb + chord * 0.15, zc)
            blade.rotation_euler = (math.radians(-14), side * math.radians(-8), side * math.radians(-14))
            parts.append(blade)
    sk = p["skirt"]
    sec = [(sk["x_in"], 0.06), (sk["x_out"] - 0.01, 0.06), (sk["x_out"], 0.08), (sk["x_out"] - 0.008, 0.15), (sk["x_out"] - 0.09, 0.18), (sk["x_in"], 0.19)]
    for side in (1, -1):
        poly = [(side * x, z) for x, z in sec]
        if side < 0: poly = poly[::-1]
        parts.append(v1.prism_solid(poly, "y", sk["y0"], sk["y1"], pal["carbon"], "skirt"))
    d = p["diffuser"]
    ys = np.linspace(d["y0"], d["y1"], 14)
    ramp = lambda y: 0.075 + (d["z_end"] - 0.075) * max(0.0, (y - d["y0"]) / (d["y1"] - d["y0"])) ** 1.6
    def prof(x):
        return [(y, ramp(y) + 0.012) for y in ys] + [(y, ramp(y)) for y in ys[::-1]]
    parts.append(v1.loft_x(prof, np.linspace(-d["x"], d["x"], 2), pal["carbon"], "diffuser_ramp"))
    for x in d["strakes"] + (-d["x"], d["x"]):
        outline = [(d["y0"] + 0.25, ramp(d["y0"] + 0.25)), (d["y1"], ramp(d["y1"]) + 0.01), (d["y1"], 0.10), (d["y1"] - 0.38, 0.07)]
        th = 0.006 if abs(x) < d["x"] - 0.01 else 0.012
        parts.append(v1.extrude_x(outline, x - th, x + th, pal["carbon"], "diffuser_strake"))
    w = p["wing"]
    chord, le_y, le_z, aoa = w["chord"], w["le_y"], w["le_z"], math.radians(w["aoa"])
    foil = v1.naca("6412", 22)
    def section(x):
        pts = []
        for u, v in foil:
            v = -v
            pts.append((le_y + chord * (u * math.cos(aoa) - v * math.sin(aoa)), le_z + chord * (u * math.sin(aoa) + v * math.cos(aoa))))
        return pts
    parts.append(v1.loft_x(section, np.linspace(-w["half"], w["half"], 3), pal["carbon"], "wing_main"))
    te_y, te_z = le_y + chord * math.cos(aoa), le_z + chord * math.sin(aoa)
    parts.append(v1.box("gurney", (0.0, te_y - 0.003, te_z + 0.012), (2 * w["half"], 0.004, 0.024), pal["carbon"]))
    for side in (1, -1):
        plate = v1.closed_curve([(le_y - 0.04, le_z - 0.055), (le_y + chord + 0.06, le_z - 0.03), (le_y + chord + 0.08, le_z + 0.1),
                                 (le_y + chord - 0.02, le_z + 0.13), (le_y, le_z + 0.07)], 6)
        x0 = side * w["half"]
        parts.append(v1.extrude_x(plate, min(x0, x0 + side * 0.008), max(x0, x0 + side * 0.008), pal["carbon"], "endplate"))
        dy, dz = w["deck"]
        neck = v1.closed_curve([(dy, dz - 0.02), (dy + 0.16, dz - 0.02), (le_y - 0.02, le_z + 0.02), (le_y + 0.10, le_z + 0.075),
                                (le_y + 0.17, le_z + 0.05), (le_y + 0.10, le_z + 0.055), (le_y - 0.01, le_z + 0.05), (dy + 0.08, dz + 0.06)], 8)
        xn = side * w["neck_x"]
        parts.append(v1.extrude_x(neck, xn - 0.009, xn + 0.009, pal["carbon"], "swan_neck"))
    m = p["mirror"]
    v1_mirrors = []
    v1.build_mirrors(pal, v1_mirrors)
    for o in v1_mirrors:
        o.location.x += math.copysign(m["x"] - 0.955, o.location.x)
        o.location.y += m["y"] - (-0.43)
        o.location.z += m["z"] - 0.945
    parts += v1_mirrors
    e = p["exhaust"]
    for side in (1, -1):
        for y in e["ys"]:
            pipe = v1.revolve("exhaust", [(0.0, 0.0), (0.0, 0.034), (0.16, 0.034), (0.165, 0.038), (0.17, 0.034), (0.17, 0.028), (0.0, 0.028)],
                              24, pal["metal"])
            pipe.location = (side * (e["x_tip"] - 0.17), y, e["z"])
            pipe.rotation_euler = (0, 0, 0 if side > 0 else math.pi)
            parts.append(pipe)
    f = p["filler"]
    loc, nor = probe.surface("x", f["y"], f["z"], from_hi=False)
    if loc is not None:
        cap = v1.revolve("fuel_filler", [(0.0, 0.0), (0.0, 0.04), (0.006, 0.04), (0.008, 0.0)], 24, pal["black"])
        cap.location = Vector(loc) + Vector(nor) * 0.001
        cap.rotation_euler = Vector((1, 0, 0)).rotation_difference(Vector(nor)).to_euler()
        parts.append(cap)


ZONES = dict(rear_lower=dict(y_min=1.80, z_max=0.345))


# ---------------------------------------------------------------------------------------------------------------
# Concept 03's teal, as regions drawn on the body (see lc_gt3_regions): traced over the concept's teal cast through the
# matched cameras onto the body and laid out flat from the side, above, the front and behind. Drawn for the left side
# (+x); the right side is the mirror image. Each: (anchors, seeds)
# ---------------------------------------------------------------------------------------------------------------
TEAL_REGIONS = dict(
    # the nose round the grille ring, carried round the corners onto the wings and back along the bonnet's edges
    nose=([("y", 0.0, 0.192), ("y", 0.45, 0.192), ("y", 0.58, 0.18, "c"), ("y", 0.64, 0.03, "c"), ("y", 1.05, 0.03, "c"),
           ("x", -1.82, 0.03, "c"), ("x", -1.815, 0.25), ("x", -1.80, 0.45), ("x", -1.78, 0.60), ("x", -1.74, 0.68),
           ("z", 0.95, -1.66), ("z", 0.91, -1.55), ("z", 0.86, -1.46), ("z", 0.80, -1.38, "c"), ("z", 0.76, -1.50),
           ("z", 0.76, -1.66), ("z", 0.77, -1.82),
           ("z", 0.74, -1.95), ("y", 0.62, 0.63), ("y", 0.40, 0.605), ("y", 0.0, 0.60)],
          [("y", 0.93, 0.40), ("y", 0.30, 0.575), ("z", 0.86, -1.75)], "sym"),
    # the shoulder line under the side glass from the mirror, up round the quarter glass, over the haunch to the tail
    shoulder=([("x", -0.62, 0.797, "c"), ("x", -0.2, 0.798), ("x", 0.4, 0.808), ("x", 0.9, 0.820), ("x", 1.15, 0.818),
               ("x", 1.4, 0.812), ("x", 1.65, 0.80), ("x", 1.85, 0.785), ("x", 1.97, 0.765, "c"), ("x", 1.97, 0.845, "c"),
               ("x", 1.8, 0.862), ("x", 1.55, 0.885), ("x", 1.36, 0.905), ("x", 1.26, 0.96), ("x", 1.16, 1.005, "c"), ("x", 1.10, 0.97),
               ("x", 1.08, 0.893, "c"), ("x", 0.95, 0.882), ("x", 0.5, 0.858), ("x", 0.0, 0.840), ("x", -0.4, 0.826)],
              [("x", 0.0, 0.82), ("x", 1.5, 0.86)], "side"),
    # the tail round its ring: a band over it, its sides (round onto the body's sides), a lip under it
    tail=([("yb", 0.0, 0.345), ("yb", 0.66, 0.345), ("yb", 0.78, 0.365, "c"), ("x", 1.94, 0.40, "c"), ("x", 1.94, 0.62),
           ("x", 1.935, 0.83, "c"), ("yb", 0.70, 0.808), ("yb", 0.40, 0.80), ("yb", 0.0, 0.798)],
          [("yb", 0.0, 0.37), ("yb", 0.86, 0.60), ("yb", 0.0, 0.80)], "sym"),
    # the L low on the doors: along the sill and up the front of the rear wheel arch
    door_l=([("x", -0.50, 0.10, "c"), ("x", 0.935, 0.10, "c"), ("x", 0.935, 0.52), ("x", 0.90, 0.548), ("x", 0.74, 0.545),
             ("x", 0.67, 0.50), ("x", 0.63, 0.36), ("x", 0.55, 0.292), ("x", 0.30, 0.272), ("x", -0.20, 0.260),
             ("x", -0.50, 0.255, "c")],
            [("x", 0.0, 0.21), ("x", 0.83, 0.40)], "side"),
)


# The carbon under the grille ring, filled before the teal so the teal stops at it; its sides stand 6 mm into the teal
CARBON_REGIONS = dict(
    front_lip=([("y", 0.0, 0.197), ("y", 0.45, 0.197), ("y", 0.586, 0.19, "c"), ("y", 0.646, 0.0, "c"), ("y", 0.0, 0.0)],
               [("y", 0.0, 0.12), ("y", 0.3, 0.15)], "sym"),
)


def paint_carbon(v1, R, shell, pal, regions=CARBON_REGIONS):
    return paint_teal(v1, R, shell, pal, regions, material=pal["carbon"])


def paint_teal(v1, R, shell, pal, regions=TEAL_REGIONS, material=None):
    """Every region on both sides, in the teal unless told otherwise; returns the shell (cut anew) and the faces
    painted per region"""
    todo, labels = [], []
    for name, (anchors, seeds, kind) in regions.items():
        if kind == "sym":
            todo.append((R.symmetric(anchors), seeds + R.mirrored(seeds)))
            labels.append(name)
        else:
            todo += [(anchors, seeds), (R.mirrored(anchors), R.mirrored(seeds))]
            labels += [name + "_l", name + "_r"]
    shell, counts = R.paint_regions(v1, shell, todo, material or pal["accent"], [pal["paint"]])
    return shell, dict(zip(labels, counts))


def geometric_zones(shell, pal, z=ZONES):
    """The concept's carbon lower tail, by position (over the primary paint only, so the teal's cut edge bounds it)"""
    me = shell.data; n = len(me.polygons)
    names = [m.name for m in me.materials]
    if pal["carbon"].name not in names:
        me.materials.append(pal["carbon"]); names.append(pal["carbon"].name)
    ic = names.index(pal["carbon"].name)
    over = [names.index(pal["paint"].name)]
    C = np.zeros((n, 3)); me.polygons.foreach_get("center", C.ravel())
    idx = np.zeros(n, np.int32); me.polygons.foreach_get("material_index", idx)
    rl = z["rear_lower"]
    sel = np.isin(idx, over) & (C[:, 1] > rl["y_min"]) & (C[:, 2] < rl["z_max"])
    idx[sel] = ic; me.polygons.foreach_set("material_index", idx); me.update()
    return int(sel.sum())
