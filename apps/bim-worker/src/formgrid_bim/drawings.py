"""2D drawings derived from the IFC geometry (never from the spec): floor plans are horizontal
cuts through the element solids, elevations are projections drawn back to front, the section
is a vertical cut. A3 landscape sheets in millimetres, standard scales only.
"""
from __future__ import annotations

from dataclasses import dataclass
from datetime import date
from html import escape

import numpy as np
from shapely.geometry import LineString, MultiPolygon, Polygon
from shapely.ops import polygonize, unary_union

from .measure import PHYSICAL, Mesh

SHEET = (420.0, 297.0)
SCALES = (20, 25, 50, 100, 200, 250, 500, 1000)
INK, MUTED, ACCENT, ICE, GLASS = "#141414", "#64748B", "#2563EB", "#EAF4FF", "#B9D8FA"
FONT = "Chakra Petch, IBM Plex Mono, monospace"


@dataclass
class SheetInfo:
    project: str
    revision: int
    source: str  # e.g. "building.ifc · IfcOpenShell 0.9.0.post1"


def _polys(geom) -> list[Polygon]:
    if geom is None or geom.is_empty:
        return []
    if isinstance(geom, Polygon):
        return [geom]
    if isinstance(geom, MultiPolygon):
        return list(geom.geoms)
    return [g for g in getattr(geom, "geoms", []) if isinstance(g, Polygon)]


def slice_mesh(m: Mesh, axis: int, value: float) -> list[Polygon]:
    """Cross-section of a closed mesh with the plane coord[axis] = value."""
    keep = [i for i in range(3) if i != axis]
    segs = []
    for tri in m.verts[m.faces]:
        d = tri[:, axis] - value
        if np.all(d > 0) or np.all(d < 0) or np.all(np.abs(d) < 1e-12):
            continue
        pts = []
        for i, j in ((0, 1), (1, 2), (2, 0)):
            if abs(d[i]) < 1e-12:
                pts.append(tri[i][keep])
            if d[i] * d[j] < 0:
                t = d[i] / (d[i] - d[j])
                pts.append((tri[i] + t * (tri[j] - tri[i]))[keep])
        uniq = []
        for p in pts:
            if not any(np.allclose(p, q, atol=1e-9) for q in uniq):
                uniq.append(p)
        if len(uniq) == 2:
            segs.append(LineString([tuple(np.round(uniq[0], 7)), tuple(np.round(uniq[1], 7))]))
    if not segs:
        return []
    return [p for p in polygonize(unary_union(segs)) if p.area > 1e-8]


def project(m: Mesh, keep: tuple[int, int], flip_h: bool = False) -> list[Polygon]:
    pts = m.verts[:, list(keep)].copy()
    if flip_h:
        pts[:, 0] = -pts[:, 0]
    tris = [Polygon(pts[f]) for f in m.faces]
    return _polys(unary_union([t.buffer(0) for t in tris if t.area > 1e-10]))


def _scale_for(w_m: float, h_m: float, avail_w: float, avail_h: float) -> int:
    for s in SCALES:
        if w_m * 1000 / s <= avail_w and h_m * 1000 / s <= avail_h:
            return s
    return SCALES[-1]


class Svg:
    def __init__(self) -> None:
        w, h = SHEET
        self.parts = [
            f'<svg xmlns="http://www.w3.org/2000/svg" width="{w}mm" height="{h}mm" viewBox="0 0 {w} {h}" font-family="{FONT}">',
            f'<rect x="0" y="0" width="{w}" height="{h}" fill="#FFFFFF"/>',
            f'<rect x="10" y="10" width="{w - 20}" height="{h - 20}" fill="none" stroke="{INK}" stroke-width="0.5"/>',
        ]

    def poly(self, p: Polygon, to, fill: str, stroke: str = INK, sw: float = 0.25, extra: str = "") -> None:
        def ring(coords) -> str:
            return "M" + " L".join(f"{x:.2f},{y:.2f}" for x, y in (to(c) for c in coords)) + " Z"

        d = ring(list(p.exterior.coords)[:-1]) + "".join(ring(list(r.coords)[:-1]) for r in p.interiors)
        self.parts.append(f'<path d="{d}" fill="{fill}" fill-rule="evenodd" stroke="{stroke}" stroke-width="{sw}" {extra}/>')

    def line(self, a, b, stroke: str = INK, sw: float = 0.25, dash: str = "") -> None:
        da = f' stroke-dasharray="{dash}"' if dash else ""
        self.parts.append(f'<line x1="{a[0]:.2f}" y1="{a[1]:.2f}" x2="{b[0]:.2f}" y2="{b[1]:.2f}" stroke="{stroke}" stroke-width="{sw}"{da}/>')

    def text(self, x: float, y: float, s: str, size: float = 2.5, anchor: str = "middle", fill: str = INK, weight: str = "400", rotate: float = 0) -> None:
        rot = f' transform="rotate({rotate} {x:.2f} {y:.2f})"' if rotate else ""
        self.parts.append(
            f'<text x="{x:.2f}" y="{y:.2f}" font-size="{size}" text-anchor="{anchor}" fill="{fill}" font-weight="{weight}"{rot}>{escape(s)}</text>'
        )

    def dim(self, a, b, label: str, offset: tuple[float, float]) -> None:
        """Dimension line between paper points a and b, drawn offset by `offset`."""
        a2 = (a[0] + offset[0], a[1] + offset[1])
        b2 = (b[0] + offset[0], b[1] + offset[1])
        self.line(a, a2, MUTED, 0.18)
        self.line(b, b2, MUTED, 0.18)
        self.line(a2, b2, INK, 0.2)
        for p in (a2, b2):
            self.line((p[0] - 1, p[1] + 1), (p[0] + 1, p[1] - 1), INK, 0.35)
        mx, my = (a2[0] + b2[0]) / 2, (a2[1] + b2[1]) / 2
        vertical = abs(a2[0] - b2[0]) < 1e-6
        if vertical:
            self.text(mx - 1.5, my, label, 2.5, rotate=-90)
        else:
            self.text(mx, my - 1.2, label, 2.5)

    def title_block(self, title: str, scale: str, info: SheetInfo, note: str) -> None:
        x, y, w, h = 230.0, 252.0, 180.0, 35.0
        self.parts.append(f'<rect x="{x}" y="{y}" width="{w}" height="{h}" fill="#FFFFFF" stroke="{INK}" stroke-width="0.35"/>')
        self.line((x, y + 12), (x + w, y + 12), INK, 0.25)
        self.line((x + 120, y + 12), (x + 120, y + h), INK, 0.25)
        self.text(x + 3, y + 8, title, 4.2, "start", INK, "600")
        self.text(x + 3, y + 18, info.project, 3, "start")
        self.text(x + 3, y + 24, f"Source: {info.source}", 2.2, "start", MUTED)
        self.text(x + 3, y + 29, note, 2.0, "start", MUTED)
        self.text(x + 3, y + 33, "Generated drafting output from the IFC model: not engineering-reviewed.", 2.0, "start", MUTED)
        self.text(x + 123, y + 18, f"Scale {scale}", 3, "start")
        self.text(x + 123, y + 24, f"Revision {info.revision}", 3, "start")
        self.text(x + 123, y + 30, f"Date {date.today().isoformat()}", 2.4, "start", MUTED)
        self.text(x + w - 3, y + 8, "A3 · mm", 2.4, "end", MUTED)

    def write(self, path: str) -> None:
        self.parts.append("</svg>")
        with open(path, "w", encoding="utf-8") as fh:
            fh.write("\n".join(self.parts))


def floor_plan(ms: list[Mesh], storey: str, elevation: float, height: float, spaces: list[dict], info: SheetInfo, path: str) -> dict:
    z = elevation + min(1.0, height / 2)
    # Everything physical on the storey except floors is cut (free-form walls, drums, domes...).
    cuts = {m.name: (m, slice_mesh(m, 2, z)) for m in ms if m.storey == storey and m.ifc_class in PHYSICAL and m.ifc_class != "IfcSlab"}
    walls = unary_union([p for m, ps in cuts.values() if m.ifc_class not in ("IfcDoor", "IfcWindow", "IfcStair") for p in ps])
    if walls.is_empty:
        # Nothing stands at the cut height (only a slab, or a roof above): show the footprint.
        own = [m for m in ms if m.storey == storey and m.ifc_class in PHYSICAL]
        if not own:
            raise ValueError(f"nothing to draw on storey {storey!r}")
        walls = unary_union([p for m in own for p in project(m, (0, 1))])
    minx, miny, maxx, maxy = walls.bounds
    scale = _scale_for(maxx - minx, maxy - miny, 330, 200)
    k = 1000 / scale
    # Centre in the drawing area above the title block, leaving room for the dimensions.
    ox = 37.0 + (350.0 - (maxx - minx) * k) / 2
    oy = 20.0 + (212.0 - (maxy - miny) * k) / 2
    to = lambda c: (ox + (c[0] - minx) * k, oy + (maxy - c[1]) * k)  # noqa: E731
    svg = Svg()
    st_spaces = [s for s in spaces if s["storey"] == storey and len(s["outline"]) >= 3]
    for s in st_spaces:
        svg.poly(Polygon(s["outline"]), to, ICE, "none", 0)
    for m, ps in cuts.values():
        fill = {"IfcWindow": GLASS, "IfcDoor": "#FFFFFF", "IfcStair": "#EEE6DA"}.get(m.ifc_class, INK)
        for p in ps:
            svg.poly(p, to, fill, INK, 0.3 if m.ifc_class == "IfcWall" else 0.2)
        if m.ifc_class in ("IfcDoor", "IfcWindow") and ps:
            c = unary_union(ps).centroid
            svg.text(*to((c.x, c.y + (0.45 if m.ifc_class == "IfcWindow" else 0.35))), m.spec_id or m.name, 2.2, fill=ACCENT, weight="600")
    # Stairs: "UP" on the flight cut in this plan; the arriving flight's void shown dashed above.
    for m in ms:
        if m.ifc_class != "IfcStair":
            continue
        fp = unary_union([p for p in project(m, (0, 1))])
        c = fp.centroid
        if m.storey == storey:
            svg.text(*to((c.x, c.y)), "UP", 2.6, fill=ACCENT, weight="600")
        elif abs(float(m.verts[:, 2].max()) - elevation) < 1e-6:
            for p in _polys(fp):
                svg.poly(p, to, "none", MUTED, 0.25, 'stroke-dasharray="1.5 1"')
            svg.text(*to((c.x, fp.bounds[3] - 0.25)), "VOID", 2.4, fill=MUTED, weight="600")
    for s in st_spaces:
        c = Polygon(s["outline"]).representative_point()
        px, py = to((c.x, c.y))
        svg.text(px, py - 1.5, s["name"], 3, weight="600")
        svg.text(px, py + 2.5, f'{s["netAreaM2"]:.2f} m²', 2.6, fill=MUTED)
    # Overall dimensions, from the cut walls (outer faces), in millimetres.
    svg.dim(to((minx, miny)), to((maxx, miny)), f"{(maxx - minx) * 1000:.0f}", (0, 12))
    svg.dim(to((minx, miny)), to((minx, maxy)), f"{(maxy - miny) * 1000:.0f}", (-12, 0))
    # Section A–A marker (horizontal cut at mid-depth, looking north).
    cy = (miny + maxy) / 2
    a, b = to((minx - 0.6, cy)), to((maxx + 0.6, cy))
    svg.line(a, (a[0] + 6, a[1]), ACCENT, 0.5)
    svg.line(b, (b[0] - 6, b[1]), ACCENT, 0.5)
    svg.text(a[0] - 3, a[1] + 1, "A", 3.5, fill=ACCENT, weight="600")
    svg.text(b[0] + 3, b[1] + 1, "A", 3.5, fill=ACCENT, weight="600")
    nx, ny = 395.0, 30.0
    svg.line((nx, ny + 10), (nx, ny), INK, 0.4)
    svg.line((nx, ny), (nx - 2, ny + 4), INK, 0.4)
    svg.line((nx, ny), (nx + 2, ny + 4), INK, 0.4)
    svg.text(nx, ny + 14, "N", 3, weight="600")
    svg.title_block(f"{storey} plan", f"1:{scale}", info, f"Cut at {z - elevation:.2f} m above storey level; areas from IfcSpace geometry.")
    svg.write(path)
    return {"scale": scale, "cutHeightM": round(z - elevation, 3)}


VIEWS = {
    # name: (depth axis, depth sign toward the far side, horizontal axis, flip horizontal)
    "South elevation": (1, 1, 0, False),
    "North elevation": (1, -1, 0, True),
    "East elevation": (0, -1, 1, False),
    "West elevation": (0, 1, 1, True),
}
FILL = {"IfcStair": "#EEE6DA", "IfcWall": "#FFFFFF", "IfcWindow": GLASS, "IfcDoor": "#E8DFD3", "IfcRoof": "#D9E3ED", "IfcSlab": "#D9E3ED", "IfcColumn": "#FFFFFF", "IfcBeam": "#FFFFFF"}


def elevations(ms: list[Mesh], info: SheetInfo, path: str) -> dict:
    phys = [m for m in ms if m.ifc_class in PHYSICAL]
    allv = np.vstack([m.verts for m in phys])
    lo, hi = allv.min(axis=0), allv.max(axis=0)
    span = max(hi[0] - lo[0], hi[1] - lo[1])
    scale = _scale_for(span + 1.0, hi[2] - lo[2] + 1.0, 180, 95)
    k = 1000 / scale
    svg = Svg()
    cells = [(20.0, 20.0), (215.0, 20.0), (20.0, 135.0), (215.0, 135.0)]
    for (name, (dax, dsign, hax, flip)), (cx, cy) in zip(VIEWS.items(), cells):
        order = sorted(phys, key=lambda m: -dsign * m.verts[:, dax].mean())
        hmin = -hi[hax] if flip else lo[hax]
        base = cy + 100.0
        to = lambda c, hmin=hmin, cx=cx, base=base: (cx + 5 + (c[0] - hmin) * k, base - (c[1] - lo[2]) * k)  # noqa: E731
        for m in order:
            for p in project(m, (hax, 2), flip):
                svg.poly(p, to, FILL.get(m.ifc_class, "#FFFFFF"), INK, 0.2)
        g0, g1 = to((hmin - 0.3, lo[2])), to((hmin + (hi[hax] - lo[hax]) + 0.3, lo[2]))
        svg.line(g0, g1, INK, 0.6)
        top = to((hmin + (hi[hax] - lo[hax]), hi[2]))
        bot = to((hmin + (hi[hax] - lo[hax]), lo[2]))
        svg.dim(bot, top, f"{(hi[2] - lo[2]) * 1000:.0f}", (8, 0))
        svg.text(cx + 5, base + 9, f"{name}  1:{scale}", 3.2, "start", INK, "600")
    svg.title_block("Elevations", f"1:{scale}", info, "Projections of IFC element solids, drawn back to front.")
    svg.write(path)
    return {"scale": scale, "views": list(VIEWS)}


def section(ms: list[Mesh], info: SheetInfo, path: str) -> dict:
    phys = [m for m in ms if m.ifc_class in PHYSICAL]
    allv = np.vstack([m.verts for m in phys])
    lo, hi = allv.min(axis=0), allv.max(axis=0)
    cy = (lo[1] + hi[1]) / 2
    scale = _scale_for(hi[0] - lo[0] + 1.0, hi[2] - lo[2] + 1.0, 330, 190)
    k = 1000 / scale
    ox = 25.0 + (330.0 - (hi[0] - lo[0]) * k) / 2
    base = 130.0 + (hi[2] - lo[2]) * k / 2
    to = lambda c: (ox + (c[0] - lo[0]) * k, base - (c[1] - lo[2]) * k)  # noqa: E731
    svg = Svg()
    beyond = sorted([m for m in phys if m.verts[:, 1].max() > cy], key=lambda m: -m.verts[:, 1].mean())
    for m in beyond:
        for p in project(m, (0, 2)):
            svg.poly(p, to, "#FFFFFF", MUTED, 0.15)
    cut_count = 0
    for m in phys:
        for p in slice_mesh(m, 1, cy):
            svg.poly(p, to, GLASS if m.ifc_class == "IfcWindow" else INK, INK, 0.3)
            cut_count += 1
    svg.line(to((lo[0] - 0.4, lo[2])), to((hi[0] + 0.4, lo[2])), INK, 0.6)
    levels = sorted({round(float(z), 4) for m in phys if m.ifc_class in ("IfcSlab", "IfcRoof") for z in (m.verts[:, 2].min(), m.verts[:, 2].max())})
    for z in levels:
        p = to((hi[0] + 0.5, z))
        svg.line((p[0] - 2, p[1]), (p[0] + 14, p[1]), ACCENT, 0.25)
        svg.text(p[0] + 15, p[1] + 0.8, f"{z * 1000:+.0f}", 2.4, "start", ACCENT)
    svg.text(ox, base + 12, f"Section A–A at y = {cy:.3f} m, looking north  1:{scale}", 3.2, "start", INK, "600")
    svg.title_block("Section A–A", f"1:{scale}", info, "Vertical cut through the IFC element solids; levels in mm.")
    svg.write(path)
    return {"scale": scale, "cutYM": round(cy, 4), "cutPolygons": cut_count}
