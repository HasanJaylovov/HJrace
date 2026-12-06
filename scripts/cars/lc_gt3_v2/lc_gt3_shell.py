"""LC-GT3 v2 shell: a loft whose sections come from longitudinal lines (knots along y) fitted to concept 03
through cameras matched on its wheels. Runs inside Blender; `build_shell_v2(lines)` returns the shell object."""
import bpy, bmesh, math, json, os
import numpy as np

def pchip(knots, ys):
    """Monotone cubic (Fritsch-Carlson) through knots [(y, v)], evaluated at ys; held flat outside"""
    k = np.array(sorted(knots), dtype=float)
    x, y = k[:, 0], k[:, 1]
    if len(x) == 1:
        return np.full_like(ys, y[0], dtype=float)
    h = np.diff(x); d = np.diff(y) / h
    m = np.zeros_like(y)
    m[0], m[-1] = d[0], d[-1]
    for i in range(1, len(x) - 1):
        if d[i - 1] * d[i] <= 0:
            m[i] = 0.0
        else:
            w1, w2 = 2 * h[i] + h[i - 1], h[i] + 2 * h[i - 1]
            m[i] = (w1 + w2) / (w1 / d[i - 1] + w2 / d[i])
    out = np.empty_like(ys, dtype=float)
    for j, t in enumerate(ys):
        if t <= x[0]: out[j] = y[0]; continue
        if t >= x[-1]: out[j] = y[-1]; continue
        i = min(np.searchsorted(x, t) - 1, len(x) - 2)
        s = (t - x[i]) / h[i]
        h00, h10, h01, h11 = 2*s**3 - 3*s**2 + 1, s**3 - 2*s**2 + s, -2*s**3 + 3*s**2, s**3 - s**2
        out[j] = h00 * y[i] + h10 * h[i] * m[i] + h01 * y[i + 1] + h11 * h[i] * m[i + 1]
    return out

HOOD = {}
KEYS = ["zb", "W", "zW", "xs", "zs", "xp", "zp", "xv", "zv", "xc", "zc", "zt", "kD", "kE", "kF", "kG", "kH"]

def station_table(lines, n):
    y0, y1 = lines["nose_y"], lines["tail_y"]
    # denser towards both ends, where the plan closes
    u = np.linspace(0, 1, n)
    ys = y0 + (y1 - y0) * (u - 0.035 * np.sin(2 * np.pi * u))
    cols = {k: pchip(lines[k], ys) for k in KEYS}
    cols["_y"] = ys
    HOOD.clear(); HOOD.update(lines.get("hood", {}))
    return ys, cols

def rounded_polyline(pts, sizes, straight_n, corner_n):
    P = [np.array(p, dtype=float) for p in pts]
    n = len(P)
    seg = [np.linalg.norm(P[i + 1] - P[i]) for i in range(n - 1)]
    ends = []
    for i in range(1, n - 1):
        d1 = (P[i] - P[i - 1]) / max(seg[i - 1], 1e-9)
        d2 = (P[i + 1] - P[i]) / max(seg[i], 1e-9)
        t = min(sizes[i - 1], 0.49 * seg[i - 1], 0.49 * seg[i])
        ends.append((P[i] - d1 * t, P[i] + d2 * t))
    out = []
    starts = [P[0]] + [e[1] for e in ends]
    stops = [e[0] for e in ends] + [P[-1]]
    for i in range(n - 1):
        a, b = starts[i], stops[i]
        for k in range(straight_n[i]):
            out.append(a + (b - a) * k / straight_n[i])
        if i < n - 2:
            c0, c2 = ends[i]; c1 = P[i + 1]
            for k in range(corner_n[i]):
                u = k / corner_n[i]
                out.append((1 - u) ** 2 * c0 + 2 * (1 - u) * u * c1 + u * u * c2)
    out.append(P[-1])
    return np.array(out)

STRAIGHT = [3, 1, 2, 3, 2, 2, 3, 2]
CORNER = [2, 3, 6, 6, 5, 5, 6]

def half_section(c, i):
    g = {k: float(c[k][i]) for k in KEYS}
    g["y"] = float(c["_y"][i])
    # keep every section a valid car section: inside the GT3 width, each line inboard of / above the one below it
    g["W"] = min(g["W"], 1.024)
    g["zb"] = max(g["zb"], 0.085)
    g["xs"] = min(g["xs"], g["W"] - 0.004)
    g["xp"] = min(g["xp"], g["xs"] - 0.02)
    g["xv"] = min(g["xv"], g["xp"] - 0.03)
    g["xc"] = min(g["xc"], g["xv"] - 0.05)
    g["zs"] = max(g["zs"], g["zW"] + 0.05)
    g["zp"] = max(g["zp"], g["zs"] + 0.02)
    g["zv"] = max(g["zv"], g["zp"])
    g["zc"] = max(g["zc"], g["zv"] + 0.01)
    g["zt"] = max(g["zt"], g["zc"])
    hv = HOOD.get("valley", 0.0)
    if hv and g["y"] < HOOD["y1"]:
        f = min(1.0, max(0.0, (HOOD["y1"] - g["y"]) / HOOD["ramp"])) * min(1.0, max(0.0, (g["y"] - HOOD["y0"]) / HOOD["ramp"]))
        # the bonnet sits below the fender peaks; a centre bulge rises again between the vents
        base = g["zp"] - hv * f
        g["zv"] = min(g["zv"], base); g["xv"] = min(g["xv"], HOOD["xv"] * f + g["xv"] * (1 - f))
        g["zc"] = max(base + HOOD["bulge"] * f, g["zv"] + 0.01) if f > 0 else g["zc"]
        g["zt"] = max(g["zc"] + 0.004, g["zt"] - hv * f * 0.6)
    W = g["W"]
    pts = [(0.0, g["zb"]), (W - 0.10, g["zb"]), (W - 0.035, g["zb"] + 0.10), (W, g["zW"]), (g["xs"], g["zs"]),
           (g["xp"], g["zp"]), (g["xv"], g["zv"]), (g["xc"], g["zc"]), (0.0, g["zt"])]
    sizes = [0.03, 0.05, g["kD"], g["kE"], g["kF"], g["kG"], g["kH"]]
    return rounded_polyline(pts, sizes, STRAIGHT, CORNER)

def build_shell_v2(lines, n_stations=None, name="shell"):
    ys, c = station_table(lines, n_stations or lines.get("stations", 200))
    rings = []
    for i, y in enumerate(ys):
        sec = half_section(c, i)
        left = [(x, y, z) for x, z in sec]
        right = [(-x, y, z) for x, z in sec[::-1][1:-1]]
        rings.append(left + right)
    m = len(rings[0])
    verts = [v for r in rings for v in r]
    faces = []
    for i in range(len(rings) - 1):
        for j in range(m):
            j2 = (j + 1) % m
            faces.append((i * m + j, i * m + j2, (i + 1) * m + j2, (i + 1) * m + j))
    for idx, flip in ((0, True), (len(rings) - 1, False)):
        cen = np.mean(np.array(rings[idx]), axis=0)
        bulge = lines.get("cap_bulge", 0.03) * (-1 if idx == 0 else 1)
        verts.append((cen[0], cen[1] + bulge, cen[2]))
        ci = len(verts) - 1
        for j in range(m):
            j2 = (j + 1) % m
            f = (ci, idx * m + j, idx * m + j2)
            faces.append(f[::-1] if flip else f)
    me = bpy.data.meshes.new(name)
    me.from_pydata([tuple(v) for v in verts], [], faces)
    me.validate()
    o = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(o)
    bm = bmesh.new(); bm.from_mesh(me)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(me); bm.free()
    if lines.get("sculpt") is not None:
        import importlib, lc_gt3_sculpt as SC; importlib.reload(SC)
        SC.apply_to_object(o, lines["sculpt"] or None)
    for p in me.polygons: p.use_smooth = True
    return o, ys, c
