"""Train mode, mechanical drawings (Phase 7, 7.2.5): orthographic views of one part → an
"extracted part" (shape, sizes and holes in paper units, plus the drawing scale).

Geometry comes from the drawing's visible and hidden line work (DXF layers); the drawing's
numbers (dimension values, the title-block scale) come from DIMENSION/TEXT entities when the
DXF has real text, else from a vision model's reading of a rendered image (`hints`). The scale
is the factor that makes the most measured lengths equal the dimension values read; it must be
confirmed by the user. Supported shapes: box, plate (with a centred 4-hole pattern), cylinder,
tube, stepped shaft. Anything else is reported, never invented.
"""
from __future__ import annotations

import math
import re
from typing import Any

from shapely.geometry import LineString, Point, box
from shapely.ops import unary_union

VISIBLE_RE = re.compile(r"visible|outline|object|contour|^0$", re.I)
HIDDEN_RE = re.compile(r"hidden", re.I)
NUM_RE = re.compile(r"(\d+(?:[.,]\d+)?)")
SCALE_RE = re.compile(r"(\d+(?:[.,]\d+)?)\s*:\s*(\d+(?:[.,]\d+)?)")


def _flatten(e: Any) -> list[tuple[float, float]]:
    t = e.dxftype()
    if t == "LINE":
        return [(e.dxf.start.x, e.dxf.start.y), (e.dxf.end.x, e.dxf.end.y)]
    if t == "LWPOLYLINE":
        pts = [(p[0], p[1]) for p in e.get_points("xy")]
        return pts + pts[:1] if e.closed else pts
    if t in ("ARC", "SPLINE", "ELLIPSE"):
        return [(v.x, v.y) for v in e.flattening(0.05)]
    return []


def render_dxf_png(path: str, out_png: str, px_per_unit: float = 4.0) -> dict[str, Any]:
    """Rasterise every entity (outlined text included) so a vision model can read the numbers."""
    import ezdxf
    from PIL import Image, ImageDraw

    doc = ezdxf.readfile(path)
    msp = doc.modelspace()
    polys: list[tuple[list[tuple[float, float]], bool]] = []
    circles: list[tuple[float, float, float]] = []
    for e in msp:
        t = e.dxftype()
        if t == "CIRCLE":
            circles.append((e.dxf.center.x, e.dxf.center.y, e.dxf.radius))
        elif t in ("LINE", "LWPOLYLINE", "ARC", "SPLINE", "ELLIPSE"):
            pts = _flatten(e)
            if len(pts) >= 2:
                polys.append((pts, e.dxf.layer.upper() in ("FILL",) or (t == "LWPOLYLINE" and e.closed and e.dxf.layer.upper() == "TEXT")))
    xs = [p[0] for pts, _ in polys for p in pts] + [c[0] for c in circles]
    ys = [p[1] for pts, _ in polys for p in pts] + [c[1] for c in circles]
    if not xs:
        raise ValueError("the drawing has no line work")
    x0, y0, x1, y1 = min(xs), min(ys), max(xs), max(ys)
    W, H = int((x1 - x0) * px_per_unit) + 20, int((y1 - y0) * px_per_unit) + 20
    if W * H > 25_000_000:
        px_per_unit = math.sqrt(25_000_000 / ((x1 - x0) * (y1 - y0))) * 0.95
        W, H = int((x1 - x0) * px_per_unit) + 20, int((y1 - y0) * px_per_unit) + 20
    img = Image.new("L", (W, H), 255)
    d = ImageDraw.Draw(img)
    P = lambda x, y: (10 + (x - x0) * px_per_unit, 10 + (y1 - y) * px_per_unit)  # noqa: E731
    for pts, fill in polys:
        q = [P(*p) for p in pts]
        if fill and len(q) >= 3:
            d.polygon(q, fill=0)
        else:
            d.line(q, fill=0, width=1)
    for cx, cy, r in circles:
        a, b = P(cx - r, cy + r), P(cx + r, cy - r)
        d.ellipse([a, b], outline=0, width=1)
    img.save(out_png)
    return {"width": W, "height": H}


def _drop_marks(segs: list[tuple[str, tuple[float, float], tuple[float, float]]]):
    """Cutting-plane and view-direction marks are short visible strokes joined to nothing:
    neither end meets another line's end. View outlines are closed chains, so they survive."""
    ends: dict[tuple[int, int], int] = {}
    key = lambda p: (round(p[0] * 20), round(p[1] * 20))  # noqa: E731
    for _, a, b in segs:
        for q in (a, b):
            ends[key(q)] = ends.get(key(q), 0) + 1
    out = []
    for s in segs:
        k, a, b = s
        loose = ends[key(a)] == 1 and ends[key(b)] == 1
        if k == "v" and loose and math.dist(a, b) <= 10:
            continue
        out.append(s)
    return out


def _views(segs: list[tuple[str, tuple[float, float], tuple[float, float]]], circles: list[tuple[str, float, float, float]]):
    segs = _drop_marks(segs)
    geoms = [LineString([a, b]).buffer(1.2) for _, a, b in segs] + [Point(cx, cy).buffer(r + 1.2) for _, cx, cy, r in circles]
    if not geoms:
        return []
    u = unary_union(geoms)
    comps = list(u.geoms) if hasattr(u, "geoms") else [u]
    # Holes drawn inside a view's outline are separate line work: merge what lies inside another.
    merged: list[Any] = []
    for g in sorted(comps, key=lambda g: -g.envelope.area):
        host = next((m for m in merged if box(*m.bounds).buffer(0.01).contains(g)), None)
        if host is not None:
            merged[merged.index(host)] = host.union(g)
        else:
            merged.append(g)
    comps = merged
    views = []
    for g in comps:
        x0, y0, x1, y1 = g.bounds
        vs = [(L, a, b) for L, a, b in segs if g.buffer(0.01).contains(Point((a[0] + b[0]) / 2, (a[1] + b[1]) / 2))]
        vc = [c for c in circles if g.contains(Point(c[1], c[2]))]
        vis = [s for s in vs if s[0] == "v"] or vs
        bx = [p for _, a, b in vis for p in (a, b)] + [(cx + s * r, cy + s * r) for L, cx, cy, r in vc if L == "v" for s in (-1, 1)]
        if not bx:
            continue
        bx0, by0 = min(p[0] for p in bx), min(p[1] for p in bx)
        bx1, by1 = max(p[0] for p in bx), max(p[1] for p in bx)
        if bx1 - bx0 < 2 and by1 - by0 < 2:
            continue
        views.append({"bbox": [bx0, by0, bx1, by1], "segs": vs, "circles": vc, "role": None})
    return views


def _assign(views: list[dict[str, Any]]) -> tuple[dict | None, dict | None, dict | None]:
    def near(a: float, b: float, size: float) -> bool:
        return abs(a - b) <= 0.005 * size + 0.3

    def vert(a, b):  # same x extent
        return near(a["bbox"][0], b["bbox"][0], a["bbox"][2] - a["bbox"][0]) and near(a["bbox"][2], b["bbox"][2], a["bbox"][2] - a["bbox"][0])

    def horiz(a, b):  # same y extent
        return near(a["bbox"][1], b["bbox"][1], a["bbox"][3] - a["bbox"][1]) and near(a["bbox"][3], b["bbox"][3], a["bbox"][3] - a["bbox"][1])

    def w(v):
        return v["bbox"][2] - v["bbox"][0]

    def h(v):
        return v["bbox"][3] - v["bbox"][1]

    best = None
    for f in views:
        for t in [t for t in views if t is not f and vert(f, t)]:
            sides = [s for s in views if s is not f and s is not t and horiz(f, s)] or [None]
            for sd in sides:
                # A true front/top/side triple agrees on the depth: plan height = side width.
                consistent = sd is not None and near(h(t), w(sd), max(h(t), w(sd)))
                score = (consistent, sd is not None, len(t["circles"]) > 0, w(f) * h(f) + w(t) * h(t))
                if best is None or score > best[0]:
                    best = (score, f, t, sd)
    if best is None:
        return None, None, None
    return best[1], best[2], best[3]


def _numbers(texts: list[str]) -> list[float]:
    out = []
    for t in texts:
        if SCALE_RE.search(t):
            continue
        for m in NUM_RE.findall(t.replace("Ø", " ").replace("⌀", " ")):
            v = float(m.replace(",", "."))
            if 0.1 <= v <= 100000:
                out.append(v)
    return out


def _scale(measured: list[float], values: list[float], note: float | None) -> tuple[float | None, str, str]:
    """Paper units per real millimetre. A scale explains a measured length when some value read
    on the drawing equals that length divided by the scale (within 0.5 %). Matches are counted
    per distinct measured length, so stray numbers (title-block dates, sheet numbers) cannot add
    up; a scale written on the drawing wins when it explains at least two different lengths."""
    lengths = sorted({round(m, 3) for m in measured if m > 0})

    def explained(s: float) -> int:
        return sum(1 for m in lengths if any(v > 0 and abs(m / (v * s) - 1) <= 0.005 for v in values))

    if note:
        k = explained(note)
        if k >= 2 or not values:
            return note, "title_block", f"written scale {note:g}:1" + (f"; it explains {k} measured length(s)" if values else "")
    if not values:
        return None, "none", "no dimension values were read"
    best = (0, None)
    for s in sorted({m / v for m in lengths for v in values if v > 0}):
        k = explained(s)
        if k > best[0]:
            best = (k, s)
    k, s = best
    if s is None or k < 2:
        return (note, "title_block", f"only {k} measured length(s) matched a value; using the written scale") if note else (None, "none", "the dimension values do not match the drawing")
    return s, "dimension", f"dimension values explain {k} of {len(lengths)} measured lengths at {s:g} paper mm per mm"


def ingest_part_dxf(path: str, hints: dict[str, Any] | None = None) -> dict[str, Any]:
    import ezdxf

    doc = ezdxf.readfile(path)
    msp = doc.modelspace()
    issues: list[str] = []
    segs: list[tuple[str, tuple[float, float], tuple[float, float]]] = []
    circles: list[tuple[str, float, float, float]] = []
    frames: list[tuple[float, float, float, float]] = []
    texts: list[str] = []
    for e in msp:
        L = e.dxf.layer
        t = e.dxftype()
        if t in ("TEXT", "MTEXT"):
            texts.append(e.plain_text() if t == "MTEXT" else e.dxf.text)
            continue
        if t == "DIMENSION":
            ov = (e.dxf.get("text", "") or "").strip()
            texts.append(ov if ov and ov != "<>" else f"{e.get_measurement():g}")
            continue
        kind = "v" if VISIBLE_RE.search(L) else "h" if HIDDEN_RE.search(L) else None
        if kind is None:
            continue
        if t == "CIRCLE":
            circles.append((kind, e.dxf.center.x, e.dxf.center.y, e.dxf.radius))
            continue
        pts = _flatten(e)
        if t == "LWPOLYLINE" and e.closed and len(pts) == 5:
            xs, ys = [p[0] for p in pts], [p[1] for p in pts]
            frames.append((min(xs), min(ys), max(xs), max(ys)))
        segs += [(kind, a, b) for a, b in zip(pts, pts[1:]) if a != b]
    # The drawing frame: the largest closed rectangle that encloses all other visible work.
    if frames:
        fr = max(frames, key=lambda f: (f[2] - f[0]) * (f[3] - f[1]))
        inner = box(fr[0] + 0.5, fr[1] + 0.5, fr[2] - 0.5, fr[3] - 0.5)
        segs = [s for s in segs if inner.contains(Point(s[1])) and inner.contains(Point(s[2]))]
        circles = [c for c in circles if inner.contains(Point(c[1], c[2]))]
    views = _views(segs, circles)
    front, top, side = _assign(views)
    if front is None or top is None:
        return {"kind": "part", "sourceKind": "dxf", "shape": None, "views": [v["bbox"] for v in views], "issues": ["no front and top view aligned with each other were found"]}
    fx0, fy0, fx1, fy1 = front["bbox"]
    tx0, ty0, tx1, ty1 = top["bbox"]
    W, D, H = tx1 - tx0, ty1 - ty0, fy1 - fy0
    tcx, tcy = (tx0 + tx1) / 2, (ty0 + ty1) / 2
    tc = [c for c in top["circles"] if c[0] == "v"]
    outline_circle = [c for c in tc if abs(2 * c[3] - W) <= 0.01 * W + 0.2 and abs(2 * c[3] - D) <= 0.01 * D + 0.2]
    measured: dict[str, Any] = {}
    lengths: list[float] = [W, D, H] + ([side["bbox"][2] - side["bbox"][0], side["bbox"][3] - side["bbox"][1]] if side else [])
    if outline_circle:
        R = outline_circle[0][3]
        inner = [c for c in tc if c[3] < R * 0.98 and math.dist((c[1], c[2]), (outline_circle[0][1], outline_circle[0][2])) < 0.2]
        # Front view bands: widths between horizontal visible edges, bottom to top.
        ylv = sorted({round(a[1], 3) for k, a, b in front["segs"] if k == "v" and abs(a[1] - b[1]) < 1e-6 and abs(a[0] - b[0]) > 0.5})
        bands = []
        for ya, yb in zip(ylv, ylv[1:]):
            ym = (ya + yb) / 2
            xs = [a[0] for k, a, b in front["segs"] if k == "v" and abs(a[0] - b[0]) < 1e-6 and min(a[1], b[1]) <= ym <= max(a[1], b[1])]
            if len(xs) >= 2 and yb - ya > 0.3:
                bands.append({"diameter": max(xs) - min(xs), "length": yb - ya})
        merged: list[dict[str, float]] = []
        for bnd in bands:
            if merged and abs(merged[-1]["diameter"] - bnd["diameter"]) < 0.01 * bnd["diameter"]:
                merged[-1]["length"] += bnd["length"]
            else:
                merged.append(dict(bnd))
        hidden_v = [a[0] for k, a, b in front["segs"] if k == "h" and abs(a[0] - b[0]) < 1e-6 and abs(abs(a[1] - b[1]) - H) < 0.02 * H + 0.2]
        if len(merged) >= 2:
            shape = "shaft"
            measured["steps"] = merged
            lengths += [m["diameter"] for m in merged] + [m["length"] for m in merged]
        elif inner and len(hidden_v) >= 2:
            shape = "tube"
            measured.update({"outerDiameter": 2 * R, "innerDiameter": 2 * inner[0][3], "height": H})
            lengths += [2 * R, 2 * inner[0][3]]
        else:
            shape = "cylinder"
            measured.update({"diameter": 2 * R, "height": H})
            lengths += [2 * R]
    else:
        holes = [c for c in tc if 2 * c[3] < 0.9 * min(W, D)]
        measured.update({"length": W, "width": D, "height": H})
        if holes:
            ds = {round(2 * c[3], 3) for c in holes}
            offs = sorted({(round(abs(c[1] - tcx), 3), round(abs(c[2] - tcy), 3)) for c in holes})
            if len(holes) == 4 and len(ds) == 1 and len(offs) == 1:
                measured["holes"] = {"diameter": 2 * holes[0][3], "spacingX": 2 * offs[0][0], "spacingY": 2 * offs[0][1]}
                lengths += [2 * holes[0][3], 2 * offs[0][0], 2 * offs[0][1]]
                through = [a[0] for k, a, b in front["segs"] if k == "h" and abs(a[0] - b[0]) < 1e-6]
                if len(through) < 4:
                    issues.append("the holes' hidden lines were not found in the front view; they are assumed to go through")
            else:
                issues.append(f"{len(holes)} hole(s) that are not a centred 4-hole rectangular pattern were left out")
        shape = "plate" if ("holes" in measured or H <= 0.25 * min(W, D)) else "box"
    # Numbers: real text in the DXF, else the vision model's reading.
    values = _numbers(texts) or _numbers([str(x.get("text", "")) for x in (hints or {}).get("dimensions", [])])
    note = None
    for t in texts + [str((hints or {}).get("scale") or "")]:
        m = SCALE_RE.search(t)
        if m:
            a, b = float(m.group(1).replace(",", ".")), float(m.group(2).replace(",", "."))
            if a > 0 and b > 0:
                note = a / b
                break
    s, method, evidence = _scale(lengths, values, note)
    return {
        "kind": "part",
        "sourceKind": "dxf",
        "shape": shape,
        "measured": measured,
        "views": {"front": front["bbox"], "top": top["bbox"], **({"side": side["bbox"]} if side else {})},
        "values": values[:100],
        "scale": {"paperPerMm": s, "method": method, "evidence": evidence} if s else None,
        "issues": issues + ([] if s else ["the drawing scale could not be determined: enter it by hand"]),
    }
