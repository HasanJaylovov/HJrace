"""Sculpt passes on the v2 shell for what the outlines can't carry: the door scallop, the sill bulge under it, the
bonnet's centre bulge and the front wings' crown. Each pass moves vertices along a smooth window."""
import numpy as np

def win(t, a, b, soft):
    """1 inside [a, b], easing to 0 over `soft` outside it (smoothstep)"""
    def ss(x): x = np.clip(x, 0, 1); return x * x * (3 - 2 * x)
    return ss((t - (a - soft)) / soft) * ss(((b + soft) - t) / soft)

def sculpt(V, ops):
    V = V.copy()
    x, y, z = V[:, 0], V[:, 1], V[:, 2]
    ax = np.abs(x)
    for op in ops:
        k = op["kind"]
        if k == "side":      # push the side in (depth > 0) or out (< 0) across a (y, z) window
            w = win(y, *op["y"], op["ys"]) * win(z, *op["z"], op["zs"]) * win(ax, op.get("xmin", 0.55), 2.0, 0.08)
            V[:, 0] -= np.sign(x) * op["depth"] * w
        elif k == "top":     # raise (> 0) or lower a (x, y) window of the top surface
            w = win(ax, *op["x"], op["xs"]) * win(y, *op["y"], op["ys"]) * win(z, op.get("zmin", 0.5), 3.0, 0.05)
            V[:, 2] += op["dz"] * w
        x, y, z = V[:, 0], V[:, 1], V[:, 2]; ax = np.abs(x)
    return V

DEFAULT_OPS = [
    dict(kind="side", y=(-0.62, 0.90), ys=0.22, z=(0.34, 0.66), zs=0.10, depth=0.05),
    dict(kind="side", y=(-0.70, 0.95), ys=0.15, z=(0.20, 0.28), zs=0.06, depth=-0.015),
    dict(kind="top", x=(0.0, 0.16), xs=0.10, y=(-1.95, -0.85), ys=0.20, dz=0.02),
]

def apply_to_object(obj, ops=None):
    me = obj.data
    V = np.zeros(len(me.vertices) * 3); me.vertices.foreach_get("co", V); V = V.reshape(-1, 3)
    V = sculpt(V, ops if ops is not None else DEFAULT_OPS)
    me.vertices.foreach_set("co", V.ravel()); me.update()
