"""Ingest an existing floor-plan drawing (Phase 7, Train mode): DXF, SVG or IFC → an
"extracted plan" (rooms as inside-wall rectangles, openings, dimension strings, the building
outline) in drawing units with the y axis up. The file is untrusted: size-limited, parsed
without executing anything (SVG with DOCTYPE/ENTITY declarations is refused), and every
extracted item carries a confidence. Mapping to a building specification and checking it are
done in TypeScript (@formgrid/recreate); nothing here is "verified".
"""
from __future__ import annotations

import math
import re
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Any

from shapely.geometry import LineString, Point, Polygon
from shapely.ops import polygonize, unary_union

MAX_BYTES = 50 * 1024 * 1024
DXF_UNITS = {1: ("in", 0.0254), 2: ("ft", 0.3048), 4: ("mm", 0.001), 5: ("cm", 0.01), 6: ("m", 1.0)}
DIM_RE = re.compile(r"^\s*(\d[\d\s]*(?:[.,]\d+)?)\s*(mm|cm|m)?\s*$", re.I)
OPENING_RE = re.compile(r"door|window|\bdr\b|\bwin\b", re.I)


def dimension_value_m(text: str) -> float | None:
    """'3900' → 3.9 (bare integers ≥ 100 are millimetres, the drawing convention);
    '3.9 m' / '3.9' (< 50) → 3.9; '390 cm' → 3.9. Anything else → None."""
    m = DIM_RE.match(text or "")
    if not m:
        return None
    num = float(m.group(1).replace(" ", "").replace(",", "."))
    unit = (m.group(2) or "").lower()
    if unit == "mm":
        return num / 1000
    if unit == "cm":
        return num / 100
    if unit == "m":
        return num
    if "." in m.group(1) or "," in m.group(1):
        return num if num < 50 else None
    return num / 1000 if num >= 100 else None


def _rooms(segments: list[tuple[tuple[float, float], tuple[float, float]]], labels: list[dict[str, Any]], issues: list[str]):
    lines = [LineString([a, b]) for a, b in segments if a != b]
    if not lines:
        issues.append("no line work found")
        return [], None
    faces = [f for f in polygonize(unary_union(lines)) if f.area > 0]
    if not faces:
        issues.append("the line work does not enclose any area")
        return [], None
    outline = unary_union(faces)
    used: dict[int, dict[str, Any]] = {}
    for lb in labels:
        pt = Point(lb["x"], lb["y"])
        inside = [(i, f) for i, f in enumerate(faces) if f.contains(pt)]
        if not inside:
            issues.append(f"label {lb['text']!r} is not inside any enclosed area")
            continue
        i, f = min(inside, key=lambda t: t[1].area)
        if i in used:
            used[i]["label"] += f" / {lb['text']}"
            issues.append(f"two labels in one area: {used[i]['label']!r}")
            continue
        env = f.envelope
        rect_ratio = f.area / env.area if env.area else 0
        x0, y0, x1, y1 = f.bounds
        if rect_ratio < 0.99:
            issues.append(f"room {lb['text']!r} is not rectangular ({rect_ratio:.2f} of its bounding box); its bounding rectangle is used")
        used[i] = {
            "label": lb["text"],
            "rect": [x0, y0, x1, y1],
            "area": f.area,
            "rectangularity": round(rect_ratio, 4),
            "confidence": 1.0 if rect_ratio >= 0.99 else round(max(0.3, rect_ratio - 0.1), 2),
        }
    # Faces with holes are wall bodies (the ring between the outline and the rooms), not rooms.
    unlabeled = [f for i, f in enumerate(faces) if i not in used and not f.interiors and f.area > 0.02 * outline.area]
    if unlabeled and len(used) and len(unlabeled) <= 20:
        big = [f for f in unlabeled if f.area > 0.5 * min(r["area"] for r in used.values())]
        if big:
            issues.append(f"{len(big)} enclosed area(s) without a room label were left out")
    return list(used.values()), list(outline.envelope.bounds)


def ingest_dxf(path: str) -> dict[str, Any]:
    import ezdxf
    from ezdxf import bbox as dxfbbox

    issues: list[str] = []
    doc = ezdxf.readfile(path)
    code = int(doc.header.get("$INSUNITS", 0) or 0)
    unit, mpu = DXF_UNITS.get(code, ("unitless", None))
    msp = doc.modelspace()
    segs: list[tuple[tuple[float, float], tuple[float, float]]] = []
    for e in msp.query("LINE"):
        segs.append(((e.dxf.start.x, e.dxf.start.y), (e.dxf.end.x, e.dxf.end.y)))
    for e in msp.query("LWPOLYLINE"):
        pts = [(p[0], p[1]) for p in e.get_points("xy")]
        segs += list(zip(pts, pts[1:]))
        if e.closed and len(pts) > 2:
            segs.append((pts[-1], pts[0]))
    labels: list[dict[str, Any]] = []
    dims: list[dict[str, Any]] = []
    for e in msp.query("TEXT MTEXT"):
        text = (e.plain_text() if e.dxftype() == "MTEXT" else e.dxf.text).strip()
        ins = e.dxf.insert
        if not text:
            continue
        if dimension_value_m(text) is not None:
            dims.append({"text": text, "valueM": dimension_value_m(text), "lengthUnits": None, "confidence": 0.5})
        else:
            labels.append({"text": text[:80], "x": ins.x, "y": ins.y})
    for d in msp.query("DIMENSION"):
        try:
            meas = float(d.get_measurement())
        except Exception:
            continue
        override = (d.dxf.get("text", "") or "").strip()
        value = dimension_value_m(override) if override and override != "<>" else (meas * mpu if mpu else None)
        dims.append({"text": override or f"{meas:g}", "valueM": value, "lengthUnits": meas, "confidence": 1.0})
    openings: list[dict[str, Any]] = []
    for ins in msp.query("INSERT"):
        name = ins.dxf.name
        if not OPENING_RE.search(name):
            continue
        ext = dxfbbox.extents(ins.virtual_entities())
        if not ext.has_data:
            continue
        # The opening's run is the block's base rectangle: the longer side of its outline
        # without the door leaf/swing, which stands off the wall.
        rect = [v for v in ins.virtual_entities() if v.dxftype() == "LWPOLYLINE"]
        if rect:
            pts = [(p[0], p[1]) for p in rect[0].get_points("xy")]
            poly = Polygon(pts)
            mr = poly.minimum_rotated_rectangle
            cs = list(mr.exterior.coords)[:4]
            sides = [math.dist(cs[i], cs[(i + 1) % 4]) for i in range(4)]
            c = poly.centroid
            openings.append({"kind": "door" if "door" in name.lower() or "dr" in name.lower() else "window", "x": c.x, "y": c.y, "width": max(sides), "confidence": 1.0})
        else:
            cx, cy = (ext.extmin.x + ext.extmax.x) / 2, (ext.extmin.y + ext.extmax.y) / 2
            w = max(ext.size.x, ext.size.y)
            openings.append({"kind": "door" if "door" in name.lower() else "window", "x": cx, "y": cy, "width": w, "confidence": 0.6})
    rooms, outline = _rooms(segs, labels, issues)
    if mpu is None:
        issues.append("the DXF has no drawing units ($INSUNITS); the scale must come from a dimension or be confirmed")
    return {
        "sourceKind": "dxf",
        "drawingUnit": unit,
        "metresPerUnit": mpu,
        "storeys": [{"name": "Plan", "rooms": rooms, "openings": openings, "outline": outline}],
        "dimensions": dims,
        "issues": issues,
    }


_NUM = r"-?\d*\.?\d+(?:e-?\d+)?"


def _transform(attr: str | None) -> list[float]:
    m = [1.0, 0.0, 0.0, 1.0, 0.0, 0.0]
    for name, args in re.findall(r"(\w+)\s*\(([^)]*)\)", attr or ""):
        v = [float(x) for x in re.findall(_NUM, args)]
        if name == "translate":
            t = [1, 0, 0, 1, v[0], v[1] if len(v) > 1 else 0]
        elif name == "scale":
            t = [v[0], 0, 0, v[1] if len(v) > 1 else v[0], 0, 0]
        elif name == "matrix" and len(v) == 6:
            t = v
        else:
            continue
        a, b, c, d, e, f = m
        A, B, C, D, E, F = t
        m = [a * A + c * B, b * A + d * B, a * C + c * D, b * C + d * D, a * E + c * F + e, b * E + d * F + f]
    return m


def _apply(m: list[float], x: float, y: float) -> tuple[float, float]:
    return (m[0] * x + m[2] * y + m[4], -(m[1] * x + m[3] * y + m[5]))  # y flipped: up is +


def _mul(m: list[float], t: list[float]) -> list[float]:
    a, b, c, d, e, f = m
    A, B, C, D, E, F = t
    return [a * A + c * B, b * A + d * B, a * C + c * D, b * C + d * D, a * E + c * F + e, b * E + d * F + f]


def _path_points(d: str) -> list[list[tuple[float, float]]]:
    subs: list[list[tuple[float, float]]] = []
    cur: list[tuple[float, float]] = []
    x = y = 0.0
    for cmd, args in re.findall(r"([MmLlHhVvZz])([^MmLlHhVvZz]*)", d or ""):
        v = [float(n) for n in re.findall(_NUM, args)]
        if cmd in "Mm":
            if cur:
                subs.append(cur)
            pairs = list(zip(v[0::2], v[1::2]))
            cur = []
            for i, (a, b) in enumerate(pairs):
                x, y = (a, b) if cmd == "M" or not (cur or subs) and i == 0 else (x + a, y + b) if cmd == "m" else (a, b)
                cur.append((x, y))
        elif cmd in "Ll":
            for a, b in zip(v[0::2], v[1::2]):
                x, y = (a, b) if cmd == "L" else (x + a, y + b)
                cur.append((x, y))
        elif cmd in "Hh":
            for a in v:
                x = a if cmd == "H" else x + a
                cur.append((x, y))
        elif cmd in "Vv":
            for b in v:
                y = b if cmd == "V" else y + b
                cur.append((x, y))
        elif cmd in "Zz" and cur:
            cur.append(cur[0])
            subs.append(cur)
            x, y = cur[0]
            cur = []
    if cur:
        subs.append(cur)
    return subs


def _dimension_line(lines: list[tuple[tuple[float, float], tuple[float, float]]], pt: Point):
    """The line a dimension string labels: text sits at the middle of its line, so the line whose
    midpoint is nearest (and within half its length) wins over one that merely passes close."""
    best, best_d = None, float("inf")
    for a, b in lines:
        ln = math.dist(a, b)
        if ln <= 0:
            continue
        d = math.dist(((a[0] + b[0]) / 2, (a[1] + b[1]) / 2), (pt.x, pt.y))
        if d < 0.5 * ln and d < best_d:
            best, best_d = (a, b), d
    return best


def ingest_svg(path: str) -> dict[str, Any]:
    raw = Path(path).read_bytes()
    if re.search(rb"<!DOCTYPE|<!ENTITY", raw[:4096], re.I):
        raise ValueError("SVG files with DOCTYPE or ENTITY declarations are refused")
    root = ET.fromstring(raw)
    issues: list[str] = []
    segs: list[tuple[tuple[float, float], tuple[float, float]]] = []
    dim_lines: list[tuple[tuple[float, float], tuple[float, float]]] = []
    texts: list[dict[str, Any]] = []
    openings: list[dict[str, Any]] = []

    def tag(el: ET.Element) -> str:
        return el.tag.split("}")[-1]

    def walk(el: ET.Element, m: list[float], in_opening: str | None) -> None:
        m = _mul(m, _transform(el.get("transform")))
        t = tag(el)
        cls = f"{el.get('class', '')} {el.get('id', '')}"
        if t == "g" and OPENING_RE.search(cls) and not in_opening:
            pts: list[tuple[float, float]] = []
            for sub in el.iter():
                st = tag(sub)
                if st in ("polygon", "polyline") and sub.get("points"):
                    v = [float(n) for n in re.findall(_NUM, sub.get("points", ""))]
                    pts += [_apply(m, a, b) for a, b in zip(v[0::2], v[1::2])]
                elif st == "rect":
                    x, y, w, h = (float(sub.get(k, 0)) for k in ("x", "y", "width", "height"))
                    pts += [_apply(m, x, y), _apply(m, x + w, y + h)]
            if len(pts) >= 2:
                poly = Polygon(pts).convex_hull if len(pts) > 2 else LineString(pts).envelope
                mr = poly.minimum_rotated_rectangle
                cs = list(mr.exterior.coords)[:4] if hasattr(mr, "exterior") else pts
                sides = [math.dist(cs[i], cs[(i + 1) % len(cs)]) for i in range(len(cs))]
                c = poly.centroid
                openings.append({"kind": "door" if "door" in cls.lower() else "window", "x": c.x, "y": c.y, "width": max(sides), "confidence": 0.95})
            return
        is_dim = "dim" in cls.lower()
        def add(a: tuple[float, float], b: tuple[float, float]) -> None:
            (dim_lines if is_dim else segs).append((a, b))
        if t == "line":
            add(_apply(m, float(el.get("x1", 0)), float(el.get("y1", 0))), _apply(m, float(el.get("x2", 0)), float(el.get("y2", 0))))
        elif t in ("polyline", "polygon"):
            v = [float(n) for n in re.findall(_NUM, el.get("points", ""))]
            pts = [_apply(m, a, b) for a, b in zip(v[0::2], v[1::2])]
            if t == "polygon" and pts:
                pts.append(pts[0])
            for a, b in zip(pts, pts[1:]):
                add(a, b)
        elif t == "rect" and el.get("width") not in (None, "100%"):
            x, y, w, h = (float(el.get(k, 0)) for k in ("x", "y", "width", "height"))
            pts = [_apply(m, x, y), _apply(m, x + w, y), _apply(m, x + w, y + h), _apply(m, x, y + h)]
            for a, b in zip(pts, pts[1:] + pts[:1]):
                add(a, b)
        elif t == "path":
            for sub in _path_points(el.get("d", "")):
                pts = [_apply(m, a, b) for a, b in sub]
                for a, b in zip(pts, pts[1:]):
                    add(a, b)
        elif t == "text":
            txt = "".join(el.itertext()).strip()
            if txt:
                x, y = _apply(m, float(el.get("x", 0)), float(el.get("y", 0)))
                texts.append({"text": txt[:80], "x": x, "y": y, "dim": is_dim})
            return
        for ch in el:
            walk(ch, m, in_opening)

    walk(root, [1.0, 0.0, 0.0, 1.0, 0.0, 0.0], None)
    labels = [t for t in texts if dimension_value_m(t["text"]) is None]
    dims: list[dict[str, Any]] = []
    for t in texts:
        v = dimension_value_m(t["text"])
        if v is None:
            continue
        pt = Point(t["x"], t["y"])
        best = _dimension_line(dim_lines or segs, pt)
        length = math.dist(*best) if best is not None else None
        dims.append({"text": t["text"], "valueM": v, "lengthUnits": length, "confidence": 0.9 if length else 0.3})
    rooms, outline = _rooms(segs, labels, issues)
    if not dims:
        issues.append("no dimension strings found; the scale must be confirmed by hand")
    return {
        "sourceKind": "svg",
        "drawingUnit": "px",
        "metresPerUnit": None,
        "storeys": [{"name": "Plan", "rooms": rooms, "openings": openings, "outline": outline}],
        "dimensions": dims,
        "issues": issues,
    }


def ingest_ifc(path: str) -> dict[str, Any]:
    import ifcopenshell

    from .measure import meshes

    f = ifcopenshell.open(path)
    ms = meshes(f)
    storeys: dict[str, dict[str, Any]] = {}
    for m in ms:
        key = m.storey or "Plan"
        st = storeys.setdefault(key, {"name": key, "rooms": [], "openings": [], "walls": []})
        if m.ifc_class == "IfcSpace":
            fp = m.footprint()
            x0, y0, x1, y1 = fp.bounds
            env = fp.envelope.area or 1
            name, long = (m.element.Name or "").strip(), (m.element.LongName or "").strip()
            numeric = not name or re.fullmatch(r"[\w.-]{0,6}\d[\w.-]{0,6}", name) is not None and not long == ""
            st["rooms"].append({
                "label": (long if numeric and long else name or long or m.name)[:80],
                "typeHint": (long if not numeric else name)[:40] or None,
                "rect": [x0, y0, x1, y1],
                "area": fp.area,
                "rectangularity": round(fp.area / env, 4),
                "confidence": 1.0 if fp.area / env >= 0.99 else 0.7,
            })
        elif m.ifc_class in ("IfcDoor", "IfcWindow"):
            xs, ys = m.verts[:, 0], m.verts[:, 1]
            st["openings"].append({
                "kind": "door" if m.ifc_class == "IfcDoor" else "window",
                "x": float((xs.min() + xs.max()) / 2),
                "y": float((ys.min() + ys.max()) / 2),
                "width": float(max(xs.max() - xs.min(), ys.max() - ys.min())),
                "confidence": 1.0,
            })
        elif m.ifc_class.startswith("IfcWall"):
            st["walls"].append(m.footprint())
    out = []
    for st in storeys.values():
        if not st["rooms"]:
            continue
        walls = unary_union(st.pop("walls")) if st["walls"] else None
        st.pop("walls", None)
        st["outline"] = list(walls.envelope.bounds) if walls is not None else None
        out.append(st)
    return {
        "sourceKind": "ifc",
        "drawingUnit": "m",
        "metresPerUnit": 1.0,
        "storeys": out,
        "dimensions": [],
        "issues": [] if out else ["the IFC has no IfcSpace rooms"],
    }


def ingest(path: str, kind: str, hints: dict[str, Any] | None = None) -> dict[str, Any]:
    p = Path(path)
    if p.stat().st_size > MAX_BYTES:
        return {"ok": False, "error": {"code": "TOO_LARGE", "message": "the drawing is larger than 50 MB"}}
    try:
        if kind in ("png", "jpg", "jpeg"):
            plan = ingest_raster(str(p), hints or {})
        elif kind == "pdf":
            plan = ingest_pdf(str(p), hints)
            if "raster" in plan:
                return {"ok": True, "raster": plan["raster"]}
        elif kind == "dxf" and (hints or {}).get("mode") == "part":
            from .ingest_part import ingest_part_dxf

            plan = ingest_part_dxf(str(p), hints)
        else:
            plan = {"dxf": ingest_dxf, "svg": ingest_svg, "ifc": ingest_ifc}[kind](str(p))
    except KeyError:
        return {"ok": False, "error": {"code": "UNSUPPORTED", "message": f"cannot ingest .{kind} here"}}
    except Exception as e:  # untrusted file: report, never crash the worker
        return {"ok": False, "error": {"code": "UNREADABLE", "message": f"{type(e).__name__}: {e}"[:300]}}
    return {"ok": True, "plan": plan}


MAX_PIXELS = 25_000_000


def _run_mask(dark, min_len: int, axis: int):
    """Pixels that belong to a run of ≥ min_len dark pixels along `axis` (1 = rows, 0 = columns)."""
    import numpy as np

    a = dark if axis == 1 else dark.T
    out = np.zeros_like(a)
    for i, row in enumerate(a):
        if not row.any():
            continue
        d = np.diff(np.concatenate(([0], row.astype(np.int8), [0])))
        starts, ends = np.where(d == 1)[0], np.where(d == -1)[0]
        for s, e in zip(starts, ends):
            if e - s >= min_len:
                out[i, s:e] = True
    return out if axis == 1 else out.T


def _close_1d(mask, gap: int, axis: int):
    """Fill gaps of ≤ gap pixels between wall pixels along one axis (bridges door/window gaps)."""
    import numpy as np

    a = mask if axis == 1 else mask.T
    out = a.copy()
    for i, row in enumerate(a):
        idx = np.where(row)[0]
        if idx.size < 2:
            continue
        jumps = np.where((np.diff(idx) > 1) & (np.diff(idx) <= gap + 1))[0]
        for j in jumps:
            out[i, idx[j] + 1 : idx[j + 1]] = True
    return out if axis == 1 else out.T


def _components(free):
    """4-connected components of True pixels: label image (0 = none) and count."""
    import numpy as np
    from collections import deque

    h, w = free.shape
    lab = np.zeros((h, w), dtype=np.int32)
    n = 0
    for y0 in range(h):
        row = free[y0]
        for x0 in np.where(row & (lab[y0] == 0))[0]:
            if lab[y0, x0]:
                continue
            n += 1
            q = deque([(y0, x0)])
            lab[y0, x0] = n
            while q:
                y, x = q.popleft()
                for yy, xx in ((y - 1, x), (y + 1, x), (y, x - 1), (y, x + 1)):
                    if 0 <= yy < h and 0 <= xx < w and free[yy, xx] and not lab[yy, xx]:
                        lab[yy, xx] = n
                        q.append((yy, xx))
    return lab, n


def ingest_raster(path: str, hints: dict[str, Any]) -> dict[str, Any]:
    """Scanned/raster plan. Geometry from the pixels (thick wall lines, gaps bridged, enclosed
    regions = rooms); meaning from `hints` read by a vision model (room labels with a point,
    dimension strings and the room/axis they measure, opening kinds). Pixel units, y up."""
    import numpy as np
    from PIL import Image

    Image.MAX_IMAGE_PIXELS = MAX_PIXELS
    img = Image.open(path)
    img.load()
    W0, H0 = img.size
    f = min(1.0, 1400 / max(W0, H0))  # analyse at ≤ 1400 px; coordinates reported in source pixels
    g = img.convert("L")
    if f < 1:
        g = g.resize((max(1, int(W0 * f)), max(1, int(H0 * f))))
    a = np.asarray(g, dtype=np.float32)
    # Otsu threshold.
    hist = np.bincount(a.astype(np.uint8).ravel(), minlength=256).astype(np.float64)
    p = hist / hist.sum()
    w0 = np.cumsum(p)
    mu = np.cumsum(p * np.arange(256))
    between = (mu[-1] * w0 - mu) ** 2 / np.maximum(w0 * (1 - w0), 1e-12)
    dark = a < int(np.argmax(between))
    h, w = dark.shape
    issues: list[str] = []
    long_run = max(12, int(0.03 * min(w, h)))
    horiz = _run_mask(dark, long_run, 1)
    vert = _run_mask(dark, long_run, 0)
    # Walls are thick: a horizontal-run pixel needs a vertical extent ≥ 3 px, and vice versa.
    thick_h = horiz & _run_mask(horiz, 3, 0)
    thick_v = vert & _run_mask(vert, 3, 1)
    wall = thick_h | thick_v
    if wall.sum() < 0.002 * w * h:
        return {"sourceKind": "raster", "drawingUnit": "px", "metresPerUnit": None, "storeys": [{"name": "Plan", "rooms": [], "openings": [], "outline": None}], "dimensions": [], "issues": ["no thick wall lines found in the image"]}
    ys, xs = np.where(wall)
    span = max(xs.max() - xs.min(), ys.max() - ys.min())
    # Bridge door/window gaps along each wall's own direction only (horizontal walls along rows,
    # vertical walls down columns), so a row crossing a room never joins two walls across it.
    gap = max(8, int(0.35 * span))
    closed = _close_1d(thick_h, gap, 1) | _close_1d(thick_v, gap, 0)
    bridged = closed & ~wall
    lab, n = _components(~closed)
    border = set(np.unique(np.concatenate([lab[0], lab[-1], lab[:, 0], lab[:, -1]]))) - {0}
    inv = 1 / f

    def to_src(x: float, y: float) -> tuple[float, float]:
        return (x * inv, (h - y) * inv)  # source pixels, y up

    comps = {}
    for k in range(1, n + 1):
        if k in border:
            continue
        yy, xx = np.where(lab == k)
        if yy.size < 0.002 * w * h:
            continue
        x0, x1, y0, y1 = xx.min(), xx.max() + 1, yy.min(), yy.max() + 1
        comps[k] = {"rect": [x0 * inv, (h - y1) * inv, x1 * inv, (h - y0) * inv], "area": yy.size * inv * inv, "rectangularity": round(yy.size / ((x1 - x0) * (y1 - y0)), 4), "px": (x0, y0, x1, y1)}
    rooms = []
    taken: dict[int, str] = {}
    for lb in hints.get("labels", []):
        x, y = lb["x"] * f, lb["y"] * f  # hints are in source pixels, y down
        xi, yi = int(min(max(x, 0), w - 1)), int(min(max(y, 0), h - 1))
        k = int(lab[yi, xi])
        if k not in comps:
            # The label text itself is dark: look a few pixels around it.
            win = lab[max(0, yi - 15) : yi + 16, max(0, xi - 40) : xi + 41]
            ks = [int(v) for v in np.unique(win) if int(v) in comps]
            k = ks[0] if ks else 0
        if k not in comps:
            issues.append(f"label {lb['text']!r} is not inside an enclosed room")
            continue
        if k in taken:
            issues.append(f"labels {taken[k]!r} and {lb['text']!r} fall in the same room")
            continue
        taken[k] = lb["text"]
        c = comps[k]
        rooms.append({"label": str(lb["text"])[:80], "rect": c["rect"], "area": c["area"], "rectangularity": min(1.0, c["rectangularity"]), "confidence": round(min(0.95, float(lb.get("confidence", 0.9))) * (1 if c["rectangularity"] >= 0.95 else 0.7), 2), "_k": k})
    for k, c in comps.items():
        if k not in taken and c["area"] > 0.25 * max((r["area"] for r in rooms), default=0):
            issues.append("an enclosed area without a readable label was left out")
    # Openings: bridged gaps; kind from the nearest hint, else unknown → window (flagged).
    glab, gn = _components(bridged)
    openings = []
    for k in range(1, gn + 1):
        yy, xx = np.where(glab == k)
        if yy.size < 4:
            continue
        x0, x1, y0, y1 = xx.min(), xx.max() + 1, yy.min(), yy.max() + 1
        width = max(x1 - x0, y1 - y0) * inv
        cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
        best = min(hints.get("openings", []), key=lambda o: math.dist((o["x"] * f, o["y"] * f), (cx, cy)), default=None)
        near = best is not None and math.dist((best["x"] * f, best["y"] * f), (cx, cy)) < 0.6 * max(x1 - x0, y1 - y0) + 10
        sx, sy = to_src(cx, cy)
        # Pixel evidence first: glazing lines run through a window gap; a door gap is empty
        # (its leaf and swing stand outside the wall). The model's reading only breaks a tie.
        frac = float(dark[y0:y1, x0:x1].mean())
        if frac >= 0.15:
            kind, confidence = "window", 0.9 if (near and best["kind"] == "window") else 0.75
        elif frac <= 0.05:
            kind, confidence = "door", 0.9 if (near and best["kind"] == "door") else 0.75
        else:
            kind, confidence = (best["kind"], 0.6) if near else ("window", 0.4)
        openings.append({"kind": kind, "x": sx, "y": sy, "width": width, "confidence": confidence})
    # Dimensions: which measured room width/depth each value is. The model's room/axis pairing is
    # not trusted on its own (it swaps axes at times): the scale is the factor under which the
    # most values equal some measured room extent; each value then takes the extent it fits.
    dims = []
    by_label = {r["label"]: r for r in rooms}
    extents = [(r["label"], ax, (r["rect"][2] - r["rect"][0]) if ax == "x" else (r["rect"][3] - r["rect"][1])) for r in rooms for ax in ("x", "y")]
    vals = [(dh, dimension_value_m(str(dh.get("text", "")))) for dh in hints.get("dimensions", [])]
    best_s, best_hits = None, 0
    for _, v in vals:
        if not v:
            continue
        for _, _, ln in extents:
            s_ = v / ln
            hits = sum(1 for _, v2 in vals if v2 and any(abs(v2 / (l2 * s_) - 1) <= 0.015 for _, _, l2 in extents))
            if hits > best_hits:
                best_s, best_hits = s_, hits
    for dh, v in vals:
        length = None
        confidence = 0.3
        if v and best_s and best_hits >= 2:
            label, ax, ln = min(extents, key=lambda e: abs(v / (e[2] * best_s) - 1))
            if abs(v / (ln * best_s) - 1) <= 0.015:
                length = ln
                confidence = 0.9 if (dh.get("room") == label and dh.get("axis") == ax) else 0.75
        elif v:
            r = by_label.get(dh.get("room") or "")
            if r and dh.get("axis") in ("x", "y"):
                x0, y0, x1, y1 = r["rect"]
                length = (x1 - x0) if dh["axis"] == "x" else (y1 - y0)
                confidence = 0.5
        dims.append({"text": str(dh.get("text", ""))[:40], "valueM": v, "lengthUnits": length, "confidence": confidence})
    oy, ox = np.where(closed)
    outline = [ox.min() * inv, (h - oy.max() - 1) * inv, (ox.max() + 1) * inv, (h - oy.min()) * inv]
    for r in rooms:
        r.pop("_k", None)
    return {"sourceKind": "raster", "drawingUnit": "px", "metresPerUnit": None, "storeys": [{"name": "Plan", "rooms": rooms, "openings": openings, "outline": outline}], "dimensions": dims, "issues": issues}


SCALE_NOTE_RE = re.compile(r"(?:scale|sc\.?)\s*[:=]?\s*1\s*[:/]\s*(\d{1,5})\b", re.I)
PT_M = 0.0254 / 72  # metres of paper per PDF point


def ingest_pdf(path: str, hints: dict[str, Any] | None = None) -> dict[str, Any]:
    """Vector PDF plan (first page): the thickest strokes are walls, text gives room labels,
    dimension strings and a 'SCALE 1:N' note. A page that is only an image (a scan) is handed to
    the raster path: the image is extracted and returned for the vision reading."""
    from pdfminer.high_level import extract_pages
    from pdfminer.layout import LTCurve, LTFigure, LTImage, LTLine, LTRect, LTTextContainer, LTTextLine

    page = next(iter(extract_pages(path, maxpages=1)), None)
    if page is None:
        raise ValueError("the PDF has no pages")
    strokes: list[tuple[float, list[tuple[float, float]]]] = []
    curves: list[tuple[float, list[tuple[float, float]]]] = []
    texts: list[dict[str, Any]] = []
    images: list[Any] = []

    def walk(o: Any) -> None:
        if isinstance(o, LTImage):
            images.append(o)
        elif isinstance(o, (LTLine, LTRect, LTCurve)) and getattr(o, "stroke", True):
            pts = [(float(x), float(y)) for x, y in o.pts]
            path = getattr(o, "original_path", None) or []
            if not isinstance(o, (LTLine, LTRect)) and any(seg and seg[0] == "c" for seg in path):
                # A Bézier stroke (a door swing): keep its on-curve end points only.
                curves.append((float(o.linewidth or 0), [pts[0], pts[-1]]))
                return
            if isinstance(o, LTRect):
                x0, y0, x1, y1 = o.bbox
                pts = [(x0, y0), (x1, y0), (x1, y1), (x0, y1), (x0, y0)]
            strokes.append((float(o.linewidth or 0), pts))
        if isinstance(o, LTTextLine):
            t = o.get_text().strip()
            if t:
                x0, y0, x1, y1 = o.bbox
                texts.append({"text": t[:80], "x": (x0 + x1) / 2, "y": (y0 + y1) / 2})
            return
        if isinstance(o, (LTTextContainer, LTFigure)) or hasattr(o, "__iter__"):
            try:
                for ch in o:
                    walk(ch)
            except TypeError:
                pass

    walk(page)
    segs_all = [(w, a, b) for w, pts in strokes for a, b in zip(pts, pts[1:]) if a != b]
    if len(segs_all) < 8 and images:
        img = max(images, key=lambda i: i.width * i.height)
        return {"raster": _extract_image(img)}
    if not segs_all:
        raise ValueError("the PDF page has neither line work nor an image")
    wmax = max(w for w, _, _ in segs_all)
    walls = [(a, b) for w, a, b in segs_all if w >= 0.7 * wmax]
    thin = [(a, b) for w, a, b in segs_all if w < 0.7 * wmax]
    issues: list[str] = []
    note = None
    for t in texts:
        m = SCALE_NOTE_RE.search(t["text"])
        if m:
            n = int(m.group(1))
            note = {"text": t["text"], "metresPerUnit": PT_M * n}
    labels = [t for t in texts if dimension_value_m(t["text"]) is None and not SCALE_NOTE_RE.search(t["text"]) and not re.search(r"dimension|drawn|title|sheet|date|rev\b|mm\b", t["text"], re.I)]
    dims = []
    for t in texts:
        v = dimension_value_m(t["text"])
        if v is None:
            continue
        pt = Point(t["x"], t["y"])
        best = _dimension_line(thin or walls, pt)
        length = math.dist(*best) if best is not None else None
        dims.append({"text": t["text"], "valueM": v, "lengthUnits": length, "confidence": 0.9 if length else 0.3})
    rooms, outline = _rooms(walls, labels, issues)
    openings = _pdf_openings(walls, thin, curves, rooms, outline)
    plan: dict[str, Any] = {
        "sourceKind": "pdf",
        "drawingUnit": "pt",
        "metresPerUnit": None,
        "storeys": [{"name": "Plan", "rooms": rooms, "openings": openings, "outline": outline}],
        "dimensions": dims,
        "issues": issues,
    }
    if note:
        plan["scaleNote"] = note
    return plan


def _pdf_openings(walls, thin, curves, rooms, outline) -> list[dict[str, Any]]:
    """Doors: a leaf line sharing an end with a swing arc — hinge and closing point give the
    opening. Windows: pairs of short parallel lines inside the wall thickness (glazing)."""
    if not outline or not rooms:
        return []
    from shapely.geometry import box as sbox

    body = sbox(*outline).difference(unary_union([sbox(*r["rect"]) for r in rooms]))
    out: list[dict[str, Any]] = []
    used: set[int] = set()
    for _, (p0, p1) in curves:
        for i, (a, b) in enumerate(thin):
            for tip, hinge in ((a, b), (b, a)):
                for near, far in ((p0, p1), (p1, p0)):
                    if math.dist(tip, near) < 0.6 and i not in used:
                        closing = far
                        w = math.dist(hinge, closing)
                        if w > 0 and abs(math.dist(hinge, tip) - w) < 0.05 * w:
                            used.add(i)
                            out.append({"kind": "door", "x": (hinge[0] + closing[0]) / 2, "y": (hinge[1] + closing[1]) / 2, "width": w, "confidence": 0.9})
    glazing = [(i, a, b) for i, (a, b) in enumerate(thin) if i not in used and body.buffer(0.2).contains(LineString([a, b]))]
    paired: set[int] = set()
    for i, a, b in glazing:
        if i in paired:
            continue
        ln = math.dist(a, b)
        mi = ((a[0] + b[0]) / 2, (a[1] + b[1]) / 2)
        for j, c, d in glazing:
            if j == i or j in paired:
                continue
            mj = ((c[0] + d[0]) / 2, (c[1] + d[1]) / 2)
            parallel = abs((b[0] - a[0]) * (d[1] - c[1]) - (b[1] - a[1]) * (d[0] - c[0])) < 1e-3 * ln * ln
            if parallel and abs(math.dist(c, d) - ln) < 0.02 * ln and math.dist(mi, mj) < 0.3 * ln:
                paired |= {i, j}
                out.append({"kind": "window", "x": (mi[0] + mj[0]) / 2, "y": (mi[1] + mj[1]) / 2, "width": ln, "confidence": 0.85})
                break
    return out


def _extract_image(img: Any) -> dict[str, Any]:
    """The bytes of a PDF image XObject as a PNG or JPEG the raster path can read."""
    import base64
    import io

    from PIL import Image

    stream = img.stream
    filters = stream.get_filters()
    names = [str(getattr(f[0], "name", f[0])).lstrip("/") for f in filters]
    if names and names[-1] == "DCTDecode":
        raw = stream.get_rawdata()
        return {"mediaType": "image/jpeg", "data": base64.b64encode(raw).decode()}
    data = stream.get_data()
    bits = stream.get("BitsPerComponent", 8)
    cs = str(stream.get("ColorSpace", "/DeviceGray"))
    mode = "L" if "Gray" in cs else "RGB"
    if bits != 8:
        raise ValueError("only 8-bit images are read from PDFs")
    im = Image.frombytes(mode, (int(img.srcsize[0]), int(img.srcsize[1])), data)
    buf = io.BytesIO()
    im.save(buf, "PNG")
    return {"mediaType": "image/png", "data": base64.b64encode(buf.getvalue()).decode()}
