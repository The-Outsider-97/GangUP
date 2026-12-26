"""Convert the 3D models (``assets/models/*.sgeo``) to what the browser loads: ``assets/models/web/models.json`` and ``models.bin``.

    python tools/models_to_web.py [--slai-root G:\\GAIA\\AI\\SLAI]

Needs numpy and fast-simplification (for the low-detail versions; not needed when ``<unit>_far.sgeo`` files are there). Run it whenever a model changes, then ``npm run build``. The game finds everything by name, so a final model replaces a blockout without a change of code as long as it keeps

* its file name (``minion_red_gun.sgeo`` and the poses beside it, ``container_<W>x<L>.sgeo``, ``crate_<state>.sgeo``),
* the names of the moving groups (``NODES`` below) with their pivots, +Z up, facing -Y, origin on the ground, in metres,
* the material name ``team`` for what takes the team's colour.

Materials are read from the file; a file saved by Modeller keeps them only in its own data, which is read when the file has none.
Vertices are 12 bytes: position 3 x int16 (of the model's largest extent), node, material, normal 3 x int8, one spare.
"""
from __future__ import annotations

import argparse
import base64
import json
import math
import os
import re
import sys
import zlib

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.join(os.path.dirname(HERE), "assets", "models")
FORMAT = "gangup.models/1"
CREASE = math.cos(math.radians(38))
# groups that move on their own; everything below any other group belongs to the nearest one of these above it
NODES = ("body", "wheel", "sensor", "gun", "gun_pitch", "arm_R", "arm_L", "forearm_R", "forearm_L", "hand_R", "hand_L", "sword_R", "sword_L", "shield", "lid", "contents")
POINTS = ("muzzle",)                       # empty groups that mark a place
UNITS = {"minion": "minion_red_gun", "main": "main_red_gun"}
POSES = {"gun": "gun", "sword": "sword", "swing": "swing", "stowed": "stowed"}


def modeller_materials(doc) -> tuple[dict, dict]:
    """(material name -> definition, body id -> material name) from Modeller's own data."""
    box = doc.metadata.get("modeller:model") if not callable(doc.metadata) else doc.metadata().get("modeller:model")
    if not box:
        return {}, {}
    model = json.loads(zlib.decompress(base64.b64decode("".join(box["chunks"]))))
    mats = {}
    for key, m in model.get("materials", {}).items():
        mats[m.get("name", key)] = m
    ids = {k: m.get("name", k) for k, m in model.get("materials", {}).items()}
    return mats, {b: ids.get(v.get("material"), v.get("material")) for b, v in model["bodies"].items()}


def linear(hexcolour: str) -> list[float]:
    c = [int(hexcolour[i:i + 2], 16) / 255 for i in (1, 3, 5)]
    return [round(v / 12.92 if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4, 5) for v in c]


def material(m: dict) -> dict:
    if "base_color" in m:                    # SGEO's own
        return {"color": [round(float(v), 5) for v in m["base_color"][:3]], "emissive": [round(float(v), 5) for v in m["emissive"][:3]],
                "opacity": round(float(m["base_color"][3]) if len(m["base_color"]) > 3 else 1.0, 3)}
    return {"color": linear(m.get("colour") or m.get("color") or "#808080"), "emissive": linear(m["emissive"]) if m.get("emissive") else [0, 0, 0], "opacity": round(float(m.get("opacity", 1.0)), 3)}


def trs(m: np.ndarray) -> list[float]:
    """Position and quaternion (x, y, z, w) of a rigid matrix."""
    r, t = m[:3, :3], m[:3, 3]
    q = np.empty(4)
    k = np.trace(r)
    if k > 0:
        s = math.sqrt(k + 1) * 2
        q[:] = (r[2, 1] - r[1, 2]) / s, (r[0, 2] - r[2, 0]) / s, (r[1, 0] - r[0, 1]) / s, s / 4
    else:
        i = int(np.argmax(np.diag(r)))
        j, l = (i + 1) % 3, (i + 2) % 3
        s = math.sqrt(max(0.0, 1 + r[i, i] - r[j, j] - r[l, l])) * 2
        q[i], q[j], q[l], q[3] = s / 4, (r[j, i] + r[i, j]) / s, (r[l, i] + r[i, l]) / s, (r[l, j] - r[j, l]) / s
    return [round(float(v), 6) for v in (*t, *q)]


def corners(v: np.ndarray, f: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """One normal per face corner: faces meeting at a point share it while they are within the crease angle."""
    n = np.cross(v[f[:, 1]] - v[f[:, 0]], v[f[:, 2]] - v[f[:, 0]])
    area = np.linalg.norm(n, axis=1)
    keep = area > 1e-12
    f, n, area = f[keep], n[keep], area[keep]
    unit = n / area[:, None]
    _, weld = np.unique(np.round(v * 2e4).astype(np.int64), axis=0, return_inverse=True)
    weld = weld.reshape(-1)
    at: dict[int, list[int]] = {}
    for i, tri in enumerate(f):
        for c in tri:
            at.setdefault(int(weld[c]), []).append(i)
    out = np.empty((len(f), 3, 3))
    for i, tri in enumerate(f):
        for k, c in enumerate(tri):
            near = at[int(weld[c])]
            same = [j for j in near if unit[j] @ unit[i] >= CREASE]
            s = n[same].sum(axis=0)
            out[i, k] = s / (np.linalg.norm(s) or 1)
    return f, out


class Reader:
    def __init__(self, path: str, document) -> None:
        self.doc = document.open(path)
        native = self.doc.materials()
        self.native = {m["id"]: m["name"] for m in native}
        self.mats, self.bodies = ({m["name"]: m for m in native}, {}) if native else modeller_materials(self.doc)
        self.nodes: list[tuple[str, str | None, np.ndarray]] = []       # name, parent, transform relative to the parent node
        self.points: dict[str, tuple[str, list[float]]] = {}
        self.parts: list[tuple[str, str, np.ndarray, np.ndarray]] = []  # node, material, vertices, faces
        for root in self.doc.roots():
            self._walk(root, None, np.eye(4))

    def _walk(self, oid: str, node: str | None, local: np.ndarray) -> None:
        o = self.doc.get(oid)
        m = local @ np.array(o["transform"], float).reshape(4, 4)
        if o["name"] in NODES and o.get("geometry") is None:
            self.nodes.append((o["name"], node, m))
            node, m = o["name"], np.eye(4)
        elif o["name"] in POINTS:
            self.points[o["name"]] = (node or "", [round(float(v), 5) for v in m[:3, 3]])
        if o.get("geometry") is not None:
            mesh = self.doc.tessellate(oid)
            v = np.array(mesh["vertices"], float).reshape(-1, 3) @ m[:3, :3].T + m[:3, 3]
            name = self.native.get(o.get("material")) or self.bodies.get(o.get("metadata", {}).get("modeller:body")) or "default"
            self.parts.append((node or "", name, v, np.array(mesh["faces"], int).reshape(-1, 3)))
        for c in self.doc.children(oid):
            self._walk(c, node, m)


class Pack:
    def __init__(self, document) -> None:
        self.document, self.blob, self.models = document, bytearray(), {}
        self.names: list[str] = []
        self.materials: list[dict] = []

    def mat(self, name: str, reader: Reader) -> int:
        if name not in self.names:
            self.names.append(name)
            self.materials.append({"name": name, **material(reader.mats.get(name, {}))})
        return self.names.index(name)

    def add(self, name: str, reader: Reader, poses: dict[str, "Reader"] | None = None) -> None:
        order = [n for n, _, _ in reader.nodes]
        extent = 1e-6
        rows = []
        for clear in (False, True):                                    # see-through parts last, as a range of their own
            for node, mat, v, f in reader.parts:
                m = self.mat(mat, reader)
                if (self.materials[m]["opacity"] < 1) != clear:
                    continue
                f, n = corners(v, f)
                extent = max(extent, float(np.abs(v).max()))
                rows.append((order.index(node) + 1 if node else 0, m, v[f].reshape(-1, 3), n.reshape(-1, 3), clear))
        seen: dict[bytes, int] = {}
        verts, index, solid = bytearray(), [], 0
        for node, m, p, n, clear in rows:
            q = np.round(p / extent * 32767).astype("<i2")
            k = np.round(n * 127).astype("i1")
            for a, b in zip(q, k):
                key = a.tobytes() + bytes((node, m)) + b.tobytes() + b"\0"
                at = seen.get(key)
                if at is None:
                    at = seen[key] = len(seen)
                    verts += key
                index.append(at)
            if not clear:
                solid = len(index)
        while len(self.blob) % 4:
            self.blob += b"\0"
        start = len(self.blob)
        self.blob += verts
        ib = len(self.blob)
        self.blob += np.array(index, "<u2" if len(seen) < 65536 else "<u4").tobytes()
        world = reader.bounds
        self.models[name] = {"extent": round(extent, 6), "vertices": len(seen), "vertexOffset": start, "indices": len(index), "indexOffset": ib, "wide": len(seen) >= 65536, "solid": solid,
                             "nodes": [{"name": n, "parent": order.index(p) if p else -1, "rest": trs(m)} for n, p, m in reader.nodes],
                             "points": {k: {"node": order.index(n) if n else -1, "at": at} for k, (n, at) in reader.points.items()},
                             "poses": {k: [trs(dict((n, m) for n, _, m in r.nodes)[o]) for o in order] for k, r in (poses or {}).items()}, "bounds": world, **(fit(reader) if poses else {})}
        print(f"{name:16s} {len(index) // 3:6d} triangles {len(seen):6d} vertices  {len(order):2d} moving parts  {(len(self.blob) - start) // 1024:5d} KB")


def bounds(reader: Reader) -> list[list[float]]:
    where = {"": np.eye(4)}
    for n, p, m in reader.nodes:
        where[n] = where[p or ""] @ m
    pts = np.vstack([v @ where[n][:3, :3].T + where[n][:3, 3] for n, _, v, _ in reader.parts])
    return [[round(float(x), 4) for x in pts.min(axis=0)], [round(float(x), 4) for x in pts.max(axis=0)]]


def fit(reader: Reader) -> dict:
    """What the game scales a unit by: the farthest any part gets from the unit's axis (rifle pose, rear shield included), and the radius of its wheel."""
    where, reach, wheel = {"": np.eye(4)}, 0.0, 0.0
    for n, p, m in reader.nodes:
        where[n] = where[p or ""] @ m
    for n, _, v, _ in reader.parts:
        q = v @ where[n][:3, :3].T + where[n][:3, 3]
        reach = max(reach, float(np.hypot(q[:, 0], q[:, 1]).max()))
        if n == "wheel":
            wheel = max(wheel, float(np.abs(v).max()))
    return {"reach": round(reach + 5e-4, 4), "wheel": round(wheel, 4)}


FAR = {"minion": 3000, "main": 5000}          # most triangles of the version that is drawn from a distance
SMALL = 0.035                                 # metres: a part thinner and shorter than this cannot be seen from there


def simplify(reader: Reader, budget: int) -> Reader:
    """The same model with fewer triangles: every part keeps its place, group and material, so the far version moves like the near one."""
    import copy

    import fast_simplification
    out = copy.copy(reader)
    parts = []
    for node, mat, v, f in reader.parts:
        size = np.sort(np.ptp(v, axis=0))
        if size[1] < SMALL and mat not in ("glow_red", "glow_cyan", "glow_white", "shield"):
            continue
        _, first, back = np.unique(np.round(v * 2e4).astype(np.int64), axis=0, return_index=True, return_inverse=True)
        f = back.reshape(-1)[f]
        parts.append((node, mat, v[first], f[(f[:, 0] != f[:, 1]) & (f[:, 1] != f[:, 2]) & (f[:, 0] != f[:, 2])]))
    total = sum(len(f) for *_, f in parts)
    floor = 12                                # a box stays a box
    keep = budget * 0.93
    for _ in range(12):                       # small parts keep their floor, so the share of the others is found step by step
        out.parts = []
        for node, mat, v, f in parts:
            want = max(floor, int(len(f) * keep / total))
            if want < len(f):
                v, f = fast_simplification.simplify(v.astype(np.float32), f.astype(np.int32), target_count=want, agg=5)
            out.parts.append((node, mat, np.asarray(v, float), np.asarray(f, int)))
        n = sum(len(f) for *_, f in out.parts)
        if n <= budget:
            return out
        keep *= budget / n * 0.97
    raise SystemExit(f"could not bring a model down to {budget} triangles (reached {n})")


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--slai-root", default=os.environ.get("SLAI_ROOT") or os.path.abspath(os.path.join(HERE, "..", "..", "..")))
    ap.add_argument("--models", default=SRC)
    args = ap.parse_args()
    sys.path.insert(0, args.slai_root)
    from src.utils.sgeo import SGEODocument  # type: ignore
    pack = Pack(SGEODocument)

    def read(name: str) -> Reader:
        r = Reader(os.path.join(args.models, name + ".sgeo"), SGEODocument)
        r.bounds = bounds(r)
        return r

    for name, file in UNITS.items():
        base = file.rsplit("_", 1)[0]
        near, poses = read(file), {k: read(f"{base}_{v}") for k, v in POSES.items()}
        pack.add(name, near, poses)
        hand_made = os.path.exists(os.path.join(args.models, f"{name}_far.sgeo"))
        pack.add(name + "_far", read(f"{name}_far") if hand_made else simplify(near, FAR[name]), poses)
    for file in sorted(os.listdir(args.models)):
        if re.fullmatch(r"(container_\d+x\d+|crate_(closed|open|collected))\.sgeo", file):
            pack.add(file[:-5], read(file[:-5]))
    out = os.path.join(args.models, "web")
    os.makedirs(out, exist_ok=True)
    with open(os.path.join(out, "models.bin"), "wb") as f:
        f.write(pack.blob)
    with open(os.path.join(out, "models.json"), "w", encoding="utf-8", newline="\n") as f:
        json.dump({"format": FORMAT, "bytes": len(pack.blob), "crc32": zlib.crc32(bytes(pack.blob)), "materials": pack.materials, "models": pack.models}, f, separators=(",", ":"))
    print(f"{len(pack.models)} models, {len(pack.materials)} materials, {len(pack.blob) // 1024} KB")
    return 0


if __name__ == "__main__":
    sys.exit(main())
