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
    # the housing's centre, span (x), height, depth ahead of / behind its centre, and sweep (its outer end further
    # back); the stalk's foot on the door top at (foot_y, foot_z), out to its elbow under the housing (both views'
    # mirror triangulated: housing 0.92 to 1.12 out, top at z 0.924, stalk foot 0.79 high on the door)
    mirror=dict(c=(1.018, -0.138, 0.880), span=0.205, h=0.090, d_front=0.060, d_rear=0.026, sweep=9.0,
                foot_y=-0.15, foot_z=0.80, elbow=(1.040, -0.140, 0.808), chord=0.034, thick=0.011),
    # the blade: from y0 to y1, its underside at z0, `blade` thick, out to x_out with a small upturned edge `edge` high;
    # the sill riser stands `stand` proud of the body's side (probed) up to z_top, where it is chamfered back into the
    # body; the rear end's outer corner is cut back by `tail_cut` over `tail_len`
    skirt=dict(y0=-0.95, y1=0.95, x_in=0.80, x_out=0.995, z0=0.058, blade=0.012, edge=0.007, stand=0.006, z_top=0.15,
               tail_cut=0.035, tail_len=0.12, stations=17),
    exhaust=dict(x_tip=0.995, ys=(0.74, 0.82), z=0.265),   # side exits ahead of the rear wheels (Art. 314)
    filler=dict(y=1.24, z=0.86),                          # right rear quarter, 0.42 m behind the exits (Art. 401)
)

def build_skirt(v1, pal, parts, probe, sk):
    """Concept 03's side skirt: a slim carbon blade standing out from the sill with a small upturned outer edge, under
    a carbon riser that stands just proud of the body's side (probed) and is chamfered back into it"""
    import bmesh
    ys = np.linspace(sk["y0"], sk["y1"], sk["stations"])
    z0, t, e, zt = sk["z0"], sk["blade"], sk["edge"], sk["z_top"]
    def side_at(z):   # the body's side at this height, at each station (eased along the car)
        x = np.array([loc[0] if loc is not None and loc[0] > sk["x_in"] else np.nan
                      for loc, _n in (probe.surface("x", float(y), float(z)) for y in ys)])
        if not np.isfinite(x).any():
            return np.full(len(ys), sk["x_out"] - 0.07)
        x = np.interp(ys, ys[np.isfinite(x)], x[np.isfinite(x)])
        return np.convolve(np.r_[x[:1], x, x[-1:]], [0.25, 0.5, 0.25], "valid")
    x_lo, x_hi = side_at(z0 + t + 0.034), side_at(zt - 0.008)
    x_lo = np.maximum(x_lo, x_hi - 0.02)
    rows = []
    for y, xa, xb in zip(ys, x_lo, x_hi):
        xo = sk["x_out"] - sk["tail_cut"] * max(0.0, 1.0 - (sk["y1"] - y) / sk["tail_len"])
        xr = min(max(xa + sk["stand"], sk["x_in"] + 0.03), xo - 0.045)   # the riser's foot and, under the chamfer, its top
        xt = min(max(xb + sk["stand"], sk["x_in"] + 0.03), xo - 0.02)
        rows.append([(sk["x_in"], z0), (xo - 0.005, z0), (xo, z0 + 0.004), (xo, z0 + t + e - 0.002), (xo - 0.002, z0 + t + e),
                     (xo - 0.006, z0 + t + e), (xo - 0.012, z0 + t), (xr + 0.03, z0 + t), (xr + 0.012, z0 + t + 0.005),
                     (xr + 0.002, z0 + t + 0.018), (xr, z0 + t + 0.034), (xt, zt - 0.008), (xt - 0.003, zt - 0.002),
                     (xt - 0.016, zt + 0.004), (sk["x_in"], zt + 0.004)])
    m = len(rows[0])
    for side in (1, -1):
        verts = [(side * x, float(y), z) for y, row in zip(ys, rows) for x, z in row]
        faces = [(j * m + i, j * m + (i + 1) % m, (j + 1) * m + (i + 1) % m, (j + 1) * m + i) for j in range(len(ys) - 1) for i in range(m)]
        faces += [tuple(range(m)), tuple((len(ys) - 1) * m + i for i in range(m))]
        o = v1.mesh_from("skirt", verts, faces, pal["carbon"])
        bm = bmesh.new(); bm.from_mesh(o.data)
        bmesh.ops.triangulate(bm, faces=[f for f in bm.faces if len(f.verts) > 4], quad_method="BEAUTY", ngon_method="EAR_CLIP")
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        bm.to_mesh(o.data); bm.free()
        parts.append(o)
    print("skirt", json.dumps(dict(body_x=[round(float(min(x_lo.min(), x_hi.min())), 3), round(float(max(x_lo.max(), x_hi.max())), 3)], blade_z=[z0, z0 + t],
                                   riser_top=zt, x_out=sk["x_out"])))


def exhaust_recess(v1, shell, pal, p=P, depth=0.05):
    """A dark rounded pocket in each side round the two exhaust tips, so the tips sit in it instead of half buried in
    the body"""
    e = p["exhaust"]
    y0, y1 = min(e["ys"]) - 0.048, max(e["ys"]) + 0.048
    yz = v1.rounded_poly([(y0, e["z"] - 0.045), (y1, e["z"] - 0.045), (y1, e["z"] + 0.045), (y0, e["z"] + 0.045)], 0.04)
    probe = v1.Probe(shell)
    xs = [h[0] for h in (probe.surface("x", float(u), float(v))[0] for u, v in yz) if h is not None]
    if not xs:
        return shell
    xin = min(xs) - depth
    shell = v1.recess(shell, yz, "x", xin, 2.0, pal["black"])
    shell = v1.recess(shell, yz, "x", -2.0, -xin, pal["black"])
    return shell


def _mesh(name, verts, faces, material):
    me = bpy.data.meshes.new(name)
    me.from_pydata([tuple(map(float, v)) for v in verts], [], faces)
    me.validate(); me.update()
    for f in me.polygons:
        f.use_smooth = True
    o = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(o)
    o.data.materials.append(material)
    return o


def build_mirrors(v1, pal, probe, m, n_span=22, n_sec=24):
    """The door mirrors as the concept draws them: a long, low teal housing, round ahead and flat behind where the
    glass sits in a teal rim, its outer end swept back; on a thin black blade stalk that leaves the door top level,
    runs out and turns up into the housing's underside"""
    out = []
    for side in (1, -1):
        c = np.array(m["c"], float) * [side, 1, 1]
        a = math.radians(m["sweep"])
        U = np.array([side * math.cos(a), math.sin(a), 0.0])      # along the span, outwards
        Wd = np.array([-side * math.sin(a), math.cos(a), 0.0])    # backwards, square to the span
        Hd = np.array([0.0, 0.0, 1.0])
        verts, faces = [], []
        th = np.linspace(0, 2 * np.pi, n_sec, endpoint=False)
        cs, sn = np.cos(th), np.sin(th)
        # the section: rounded ahead (cos < 0), nearly flat behind; a slight droop at the front's lower edge
        w_sec = np.where(cs < 0, -m["d_front"] * np.abs(cs) ** (2 / 2.4), m["d_rear"] * np.abs(cs) ** (2 / 9.0))
        h_sec = np.sign(sn) * np.abs(sn) ** (2 / 3.2) * m["h"] / 2
        ts = 0.5 - 0.5 * np.cos(np.linspace(0, np.pi, n_span))      # stations bunched at the rounded ends
        for t in ts:
            e = (1 - abs(2 * t - 1) ** 3.0) ** (1 / 3.0)
            e = max(e, 0.08)
            k = (0.86 + 0.14 * t) * e                                 # the inner end a little smaller
            u = (t - 0.5) * m["span"]
            for w, h in zip(w_sec * k, h_sec * (0.6 + 0.4 * e) * (0.9 + 0.1 * t)):
                verts.append(c + U * u + Wd * w + Hd * h)
        for i in range(n_span - 1):
            for j in range(n_sec):
                a0, a1 = i * n_sec + j, i * n_sec + (j + 1) % n_sec
                b0, b1 = a0 + n_sec, a1 + n_sec
                faces.append((a0, b0, b1, a1) if side > 0 else (a0, a1, b1, b0))
        for i, end in ((0, -1), (n_span - 1, 1)):
            ring = [i * n_sec + j for j in range(n_sec)]
            ctr = np.mean([verts[r] for r in ring], axis=0)
            verts.append(ctr); ci = len(verts) - 1
            for j in range(n_sec):
                f = (ring[j], ring[(j + 1) % n_sec], ci)
                faces.append(f if (end * side) > 0 else f[::-1])
        pod = _mesh("mirror_pod", verts, faces, pal["accent"])
        out.append(pod)
        # the glass: a rounded rectangle on the flat back, inside a rim, 1.5 mm proud of it
        gw, gh, r = m["span"] * 0.40, m["h"] * 0.36, 0.022
        q = []
        for cx, cz, a0 in ((gw - r, gh - r, 0), (-gw + r, gh - r, 90), (-gw + r, -gh + r, 180), (gw - r, -gh + r, 270)):
            for k in range(7):
                ang = math.radians(a0 + k * 15)
                q.append((cx + r * math.cos(ang), cz + r * math.sin(ang)))
        g0 = c + Wd * (m["d_rear"] + 0.0015) + U * (0.006)
        gv = [g0 + U * u + Hd * h for u, h in q] + [g0]
        n = len(q)
        gf = [((i + 1) % n, i, n) if side > 0 else (i, (i + 1) % n, n) for i in range(n)]
        out.append(_mesh("mirror_glass", gv, gf, pal["mirror"]))
        # the stalk: a blade (chord fore and aft) from the door top out to the elbow, then up into the housing
        loc, _n = probe.surface("x", m["foot_y"], m["foot_z"])
        x_foot = (float(loc[0]) if loc is not None else 0.93) - 0.012
        el = np.array(m["elbow"], float)
        ctrl = [np.array([x_foot, m["foot_y"], m["foot_z"]]), np.array([el[0] - 0.05, el[1], el[2] - 0.002]), el,
                np.array([el[0] + 0.006, el[1], el[2] + 0.03]), np.array([el[0] + 0.006, el[1] + 0.004, c[2] - m["h"] * 0.1])]
        ctrl = [p_ * [side, 1, 1] for p_ in ctrl]
        path = []
        for i in range(len(ctrl) - 1):
            p0, p1 = ctrl[max(i - 1, 0)], ctrl[i]
            p2, p3 = ctrl[i + 1], ctrl[min(i + 2, len(ctrl) - 1)]
            for t in np.linspace(0, 1, 8, endpoint=False):
                path.append(0.5 * ((2 * p1) + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t * t + (-p0 + 3 * p1 - 3 * p2 + p3) * t ** 3))
        path.append(ctrl[-1])
        ns = 12
        sv, sf = [], []
        for i, pnt in enumerate(path):
            T = path[min(i + 1, len(path) - 1)] - path[max(i - 1, 0)]
            T = T / max(np.linalg.norm(T), 1e-9)
            Y = np.array([0.0, 1.0, 0.0]) - T * T[1]
            Y = Y / max(np.linalg.norm(Y), 1e-9)
            X = np.cross(T, Y)
            for j in range(ns):
                ang = 2 * math.pi * j / ns
                # a thin aerofoil: blunt ahead, fine behind
                yy = math.cos(ang) * m["chord"] / 2
                tt = math.sin(ang) * m["thick"] / 2 * (1.0 - 0.45 * max(0.0, math.cos(ang)))
                sv.append(pnt + Y * yy + X * tt)
        for i in range(len(path) - 1):
            for j in range(ns):
                a0, a1 = i * ns + j, i * ns + (j + 1) % ns
                f = (a0, a1, a1 + ns, a0 + ns)
                sf.append(f if side > 0 else f[::-1])
        for i, end in ((0, -1), (len(path) - 1, 1)):
            sv.append(np.mean(sv[i * ns:(i + 1) * ns], axis=0)); ci = len(sv) - 1
            for j in range(ns):
                f = (i * ns + j, i * ns + (j + 1) % ns, ci)
                sf.append(f if end * side < 0 else f[::-1])
        out.append(_mesh("mirror_stalk", sv, sf, pal["black"]))
    return out


def build_parts(v1, pal, parts, probe, probe_nose=None, p=P):
    build_skirt(v1, pal, parts, probe_nose or probe, p["skirt"])
    import lc_gt3_rear_aero as RA
    RA.build_rear_aero(v1, pal, parts, probe)
    parts += build_mirrors(v1, pal, probe, p["mirror"])
    e = p["exhaust"]
    for side in (1, -1):
        for y in e["ys"]:
            # a short tip set into the body's exhaust recess (exhaust_recess), dark inside so it reads as a pipe
            # the body's side there before the exhaust pocket was cut, the tip standing 5 mm proud of it
            loc, _n = (probe_nose or probe).surface("x", y, e["z"])
            x_tip = (float(loc[0]) if loc is not None else e["x_tip"]) + 0.005
            pipe = v1.revolve("exhaust", [(0.0, 0.0), (0.0, 0.031), (0.07, 0.031), (0.074, 0.034), (0.078, 0.031), (0.078, 0.027), (0.0, 0.027)],
                              24, pal["metal"])
            pipe.location = (side * (x_tip - 0.078), y, e["z"])
            pipe.rotation_euler = (0, 0, 0 if side > 0 else math.pi)
            parts.append(pipe)
            soot = v1.revolve("exhaust_inner", [(0.0, 0.0), (0.0, 0.027), (0.004, 0.027), (0.004, 0.0)], 24, pal["black"])
            soot.location = (side * (x_tip - 0.06), y, e["z"])
            soot.rotation_euler = pipe.rotation_euler
            parts.append(soot)
    f = p["filler"]
    loc, nor = probe.surface("x", f["y"], f["z"], from_hi=False)
    if loc is not None:
        cap = v1.revolve("fuel_filler", [(0.0, 0.0), (0.0, 0.04), (0.006, 0.04), (0.008, 0.0)], 24, pal["black"])
        cap.location = Vector(loc) + Vector(nor) * 0.001
        cap.rotation_euler = Vector((1, 0, 0)).rotation_difference(Vector(nor)).to_euler()
        parts.append(cap)


ZONES = dict(rear_lower=dict(y_min=1.62, z_max=0.372, z_max_paint=0.44, band_y=1.80, band_z=0.70, z_cap=0.55))


# ---------------------------------------------------------------------------------------------------------------
# Concept 03's teal, as regions drawn on the body (see lc_gt3_regions): traced over the concept's teal cast through the
# matched cameras onto the body and laid out flat from the side, above, the front and behind. Drawn for the left side
# (+x); the right side is the mirror image. Each: (anchors, seeds)
# ---------------------------------------------------------------------------------------------------------------
TEAL_REGIONS = dict(
    # the stripe along each edge of the bonnet: from above the headlight up the inside of the front wing's crest,
    # widest over the wheel, narrowing to the windscreen's base corner where the shoulder line takes over
    bonnet=([("z", 0.61, -1.86, "c"), ("z", 0.69, -1.75), ("z", 0.76, -1.55), ("z", 0.80, -1.35), ("z", 0.80, -1.15),
             ("z", 0.78, -0.93, "c"), ("z", 0.72, -0.95, "c"), ("z", 0.70, -1.15), ("z", 0.66, -1.35), ("z", 0.61, -1.55),
             ("z", 0.57, -1.75), ("z", 0.53, -1.85, "c")],
            [("z", 0.70, -1.45), ("z", 0.76, -1.10)], "side"),
    # the shoulder line from behind the front wheel along under the side glass to the middle of the door, where the
    # traced swoosh below takes over (the two overlap, their edges level there)
    shoulder=([("x", -1.05, 0.784, "c"), ("x", -0.9, 0.768), ("x", -0.6, 0.760), ("x", -0.2, 0.764), ("x", 0.25, 0.774, "c"),
               ("x", 0.25, 0.845, "c"), ("x", 0.0, 0.835), ("x", -0.4, 0.815), ("x", -0.8, 0.800)],
              [("x", -0.5, 0.795), ("x", 0.0, 0.80)], "side"),
    # the swoosh traced straight off the concept's rear view (pixels of 03-rear.png, which sees the right side; "crm"
    # is that camera mirrored onto the left): along under the side glass, up the sail behind the quarter glass to the
    # roof, then a narrowing stripe down the haunch into the band round the tail's light ring
    swoosh=([("crm", 1040, 309, "c"), ("crm", 1002, 309), ("crm", 925, 311), ("crm", 873, 306), ("crm", 803, 296),
             ("crm", 792, 286), ("crm", 797, 261, "c"), ("crm", 764, 282), ("crm", 755, 294), ("crm", 772, 310, "c"),
             ("crm", 736, 316), ("crm", 694, 321), ("crm", 594, 346), ("crm", 563, 358), ("crm", 506, 368, "c"),
             ("crm", 508, 384, "c"), ("crm", 560, 376), ("crm", 638, 371), ("crm", 748, 332), ("crm", 769, 326),
             ("crm", 804, 321), ("crm", 856, 320), ("crm", 900, 327), ("crm", 944, 334), ("crm", 1000, 331),
             ("crm", 1040, 328, "c")],
            [("crm", 980, 320), ("crm", 700, 336), ("crm", 600, 356), ("crm", 785, 300)], "side"),
    # the L low on the doors: along the sill and up the front of the rear wheel arch, its leading edge raked and kept
    # 2 cm behind the door's shut line (lc_gt3_panels.DOOR_LOWER) so the two cuts never cross
    door_l=([("x", -0.50, 0.10, "c"), ("x", 0.935, 0.10, "c"), ("x", 0.935, 0.52), ("x", 0.90, 0.552), ("x", 0.75, 0.552),
             ("x", 0.70, 0.475), ("x", 0.645, 0.40), ("x", 0.555, 0.33), ("x", 0.48, 0.288), ("x", 0.30, 0.276), ("x", -0.20, 0.262),
             ("x", -0.50, 0.255, "c")],
            [("x", 0.0, 0.22), ("x", 0.83, 0.40)], "side"),
)



def frame_region(panes, width=0.02, n=48):
    """The black frame round the side glass, as the concept has it: the side pane's outline (windows.json, side
    view) grown by `width`; filled whole, the glazing then cuts the glass out of its middle and leaves the band"""
    import lc_gt3_glazing as G
    side = next(p for p in panes if p["name"] == "side")
    q = G.fair(side["outline"], side.get("round", 0.02))
    q = q + G.normals2(q) * width
    i = np.linspace(0, len(q), n, endpoint=False).astype(int)
    c = q.mean(0)
    return ([("x", float(y), float(z)) for y, z in q[i]], [("x", float(c[0]), float(c[1]))], "side")


def paint_frame(v1, R, shell, pal, panes):
    """The window frame in the palette's black, over the paint and the teal"""
    anchors, seeds, _k = frame_region(panes)
    shell, counts = R.paint_regions(v1, shell, [(anchors, seeds), (R.mirrored(anchors), R.mirrored(seeds))],
                                    pal["black"], [pal["paint"], pal["accent"]])
    return shell, dict(frame_l=counts[0], frame_r=counts[1])

# The carbon sill under the doors' teal, from behind the gill vent to the rear wheel arch (filled before the teal, so
# the teal stops at it)
CARBON_REGIONS = dict(
    sill=([("x", -0.50, 0.19, "c"), ("x", 0.935, 0.19, "c"), ("x", 0.935, 0.06, "c"), ("x", -0.50, 0.06, "c")],
          [("x", 0.0, 0.14), ("x", 0.6, 0.13)], "side"),
)


def tail_band(v1, cut, band=0.04, n=40):
    """The teal round the tail's light ring: its opening's outline (x, z) grown by `band`, seen from behind, with the
    lip under the ring (the carbon zone below z_max takes the rest)"""
    outer = v1.offset_poly(np.asarray(cut, float), band)
    q = np.vstack([outer, outer[:1]]); s = np.r_[0, np.cumsum(np.linalg.norm(np.diff(q, axis=0), axis=1))]
    t = np.linspace(0, s[-1], n, endpoint=False)
    pts = np.stack([np.interp(t, s, q[:, 0]), np.interp(t, s, q[:, 1])], 1)
    mid = v1.offset_poly(np.asarray(cut, float), band * 0.5)
    zt, zb = mid[:, 1].max(), mid[:, 1].min(); xe = np.abs(mid[:, 0]).max()
    zm = float(mid[np.argmax(np.abs(mid[:, 0])), 1])
    seeds = [("yb", 0.0, float(zt)), ("yb", 0.0, float(zb)), ("yb", float(xe), zm), ("yb", -float(xe), zm)]
    return ([("yb", float(x), float(z)) for x, z in pts], seeds, "sym")


def paint_carbon(v1, R, shell, pal, regions=CARBON_REGIONS):
    return paint_teal(v1, R, shell, pal, regions, material=pal["carbon"])


def paint_teal(v1, R, shell, pal, regions=TEAL_REGIONS, material=None):
    """Every region on both sides, in the teal unless told otherwise; returns the shell (cut anew) and the faces
    painted per region"""
    if not regions:
        return shell, {}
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
    """The concept's carbon lower tail, by position, over the paint and the teal (a thin teal lip stays under the ring)"""
    me = shell.data; n = len(me.polygons)
    names = [m.name for m in me.materials]
    if pal["carbon"].name not in names:
        me.materials.append(pal["carbon"]); names.append(pal["carbon"].name)
    ic = names.index(pal["carbon"].name)
    over = [names.index(n) for n in (pal["paint"].name, pal["accent"].name) if n in names]
    C = np.zeros((n, 3)); me.polygons.foreach_get("center", C.ravel())
    idx = np.zeros(n, np.int32); me.polygons.foreach_get("material_index", idx)
    rl = z["rear_lower"]
    ip = names.index(pal["paint"].name) if pal["paint"].name in names else -1
    ia = names.index(pal["accent"].name) if pal["accent"].name in names else -1
    # over both below z_max; over the white alone up to the foot of the teal band round the ring (per 5 cm across the
    # car, the band's outermost foot carried on out to the wheel arch), so the carbon meets the band with no white
    # between them, as the concept has it
    band = (idx == ia) & (C[:, 1] > rl["band_y"]) & (C[:, 2] < rl["band_z"])
    ax_ = np.abs(C[:, 0]); bins = np.arange(0.0, 1.2, 0.05)
    foot = np.full(len(bins), np.nan)
    for k, x0 in enumerate(bins):
        b = band & (ax_ >= x0) & (ax_ < x0 + 0.05)
        if b.any():
            foot[k] = C[b, 2].min()
    have = np.where(~np.isnan(foot))[0]
    if len(have):
        foot[have[-1]:] = foot[have[-1]]
        foot[:have[0]] = foot[have[0]]
        foot = np.interp(np.arange(len(bins)), have, foot[have]) if np.isnan(foot).any() else foot
    else:
        foot[:] = rl["z_max_paint"]
    # a smooth line through the bins' feet (no steps), a centimetre up so the carbon tucks under the band's edge
    lim = np.minimum(np.interp(ax_, bins + 0.025, foot) + 0.01, rl["z_cap"])
    sel = (C[:, 1] > rl["y_min"]) & ((np.isin(idx, over) & (C[:, 2] < rl["z_max"])) | ((idx == ip) & (C[:, 2] < lim)))
    idx[sel] = ic; me.polygons.foreach_set("material_index", idx); me.update()
    return int(sel.sum())

