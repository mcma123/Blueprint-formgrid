"""Render a building specification as a 2D floor-plan drawing (Phase 7, Train mode).

Used to make ground-truth drawings with known geometry: DXF (millimetres, $INSUNITS = 4,
double-line walls as room outlines + building outline, room labels, door/window blocks with
door swings, linear DIMENSION entities) and SVG (a scaled plan in pixels, labels, door/window
groups and dimension strings in millimetres). Ingesting these back must reproduce the rooms
exactly, which is how the ingest paths and the recreation pipeline are tested and evaluated.
"""
from __future__ import annotations

import math
from typing import Any
from xml.sax.saxutils import escape

import ezdxf
from shapely.geometry import Polygon

from .layout import footprint, net_space, place_opening, walls_for
from .spec import Building

MM = 1000.0


def _plan(b: Building, storey_index: int) -> dict[str, Any]:
    st = b.storeys[storey_index]
    walls = walls_for(st, b.exterior_wall, b.interior_wall)
    rooms = []
    for r in st.rooms:
        net = net_space(r, walls)
        rooms.append({"id": r.id, "name": r.name, "poly": net})
    rooms_by_id = {r.id: r for r in st.rooms}
    openings = []
    for o in st.openings:
        p = place_opening(o, rooms_by_id, walls)
        openings.append({"kind": o.kind, "start": p.start, "dir": p.direction, "width": o.width, "t": p.wall.thickness})
    outline = footprint(st.rooms).buffer(b.exterior_wall / 2, join_style=2)
    return {"name": st.name, "rooms": rooms, "openings": openings, "outline": outline}


def render_dxf(b: Building, path: str, storey_index: int = 0) -> None:
    pl = _plan(b, storey_index)
    doc = ezdxf.new("R2010", setup=True)
    doc.header["$INSUNITS"] = 4  # millimetres
    msp = doc.modelspace()
    for name in ("WALLS", "ROOMS", "OPENINGS", "DIMS"):
        doc.layers.add(name)

    def ring(poly: Polygon, layer: str) -> None:
        pts = [(x * MM, y * MM) for x, y in list(poly.exterior.coords)[:-1]]
        msp.add_lwpolyline(pts, close=True, dxfattribs={"layer": layer})

    ring(pl["outline"], "WALLS")
    for r in pl["rooms"]:
        ring(r["poly"], "WALLS")
        c = r["poly"].representative_point()
        msp.add_text(r["name"], height=200, dxfattribs={"layer": "ROOMS"}).set_placement((c.x * MM, c.y * MM))
        x0, y0, x1, y1 = r["poly"].bounds
        msp.add_linear_dim(base=(x0 * MM, (y0 + 0.4) * MM), p1=(x0 * MM, y0 * MM), p2=(x1 * MM, y0 * MM), dxfattribs={"layer": "DIMS"}).render()
        msp.add_linear_dim(base=((x0 + 0.4) * MM, y0 * MM), p1=(x0 * MM, y0 * MM), p2=(x0 * MM, y1 * MM), angle=90, dxfattribs={"layer": "DIMS"}).render()
    for i, o in enumerate(pl["openings"]):
        w, t = o["width"] * MM, o["t"] * MM
        blk = doc.blocks.new(f"{o['kind'].upper()}_{i + 1}")
        blk.add_lwpolyline([(0, -t / 2), (w, -t / 2), (w, t / 2), (0, t / 2)], close=True)
        if o["kind"] == "door":
            blk.add_line((0, t / 2), (0, t / 2 + w))
            blk.add_arc((0, t / 2), radius=w, start_angle=0, end_angle=90)
        sx, sy = o["start"]
        ang = math.degrees(math.atan2(o["dir"][1], o["dir"][0]))
        msp.add_blockref(blk.name, (sx * MM, sy * MM), dxfattribs={"rotation": ang, "layer": "OPENINGS"})
    doc.saveas(path)


def render_svg(b: Building, path: str, storey_index: int = 0, px_per_m: float = 40.0, label_dims: bool = True) -> None:
    pl = _plan(b, storey_index)
    minx, miny, maxx, maxy = pl["outline"].bounds
    pad = 1.5
    W, H = (maxx - minx + 2 * pad) * px_per_m, (maxy - miny + 2 * pad) * px_per_m

    def P(x: float, y: float) -> tuple[float, float]:
        return ((x - minx + pad) * px_per_m, (maxy - y + pad) * px_per_m)

    out = [
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W:.2f} {H:.2f}" width="{W:.0f}" height="{H:.0f}">',
        '<rect x="0" y="0" width="100%" height="100%" fill="#fff"/>',
        '<g fill="none" stroke="#000" stroke-width="1.5">',
    ]

    def poly(p: Polygon, cls: str = "wall") -> str:
        pts = " ".join(f"{P(x, y)[0]:.2f},{P(x, y)[1]:.2f}" for x, y in list(p.exterior.coords)[:-1])
        return f'<polygon class="{cls}" points="{pts}"/>'

    out.append(poly(pl["outline"]))
    for r in pl["rooms"]:
        out.append(poly(r["poly"]))
    out.append("</g>")
    for i, o in enumerate(pl["openings"]):
        (sx, sy), (ux, uy), w, t = o["start"], o["dir"], o["width"], o["t"]
        nx, ny = -uy, ux
        corners = [(sx + nx * t / 2, sy + ny * t / 2), (sx + ux * w + nx * t / 2, sy + uy * w + ny * t / 2),
                   (sx + ux * w - nx * t / 2, sy + uy * w - ny * t / 2), (sx - nx * t / 2, sy - ny * t / 2)]
        pts = " ".join(f"{P(x, y)[0]:.2f},{P(x, y)[1]:.2f}" for x, y in corners)
        fill = "#fff" if o["kind"] == "door" else "#cfe3ff"
        out.append(f'<g class="{o["kind"]}" id="{o["kind"]}-{i + 1}"><polygon points="{pts}" fill="{fill}" stroke="#000" stroke-width="1"/></g>')
    for r in pl["rooms"]:
        c = r["poly"].representative_point()
        x, y = P(c.x, c.y)
        out.append(f'<text class="label" x="{x:.2f}" y="{y:.2f}" font-family="Arial" font-size="12" text-anchor="middle">{escape(r["name"])}</text>')
        if label_dims:
            x0, y0, x1, y1 = r["poly"].bounds
            a, bb = P(x0, y0 + 0.35), P(x1, y0 + 0.35)
            out.append(f'<line class="dim" x1="{a[0]:.2f}" y1="{a[1]:.2f}" x2="{bb[0]:.2f}" y2="{bb[1]:.2f}" stroke="#555" stroke-width="0.6"/>')
            out.append(f'<text class="dim" x="{(a[0] + bb[0]) / 2:.2f}" y="{a[1] - 3:.2f}" font-family="Arial" font-size="9" text-anchor="middle">{round((x1 - x0) * MM)}</text>')
            a, bb = P(x0 + 0.35, y0), P(x0 + 0.35, y1)
            out.append(f'<line class="dim" x1="{a[0]:.2f}" y1="{a[1]:.2f}" x2="{bb[0]:.2f}" y2="{bb[1]:.2f}" stroke="#555" stroke-width="0.6"/>')
            out.append(f'<text class="dim" x="{a[0] + 3:.2f}" y="{(a[1] + bb[1]) / 2:.2f}" font-family="Arial" font-size="9">{round((y1 - y0) * MM)}</text>')
    out.append("</svg>")
    with open(path, "w", encoding="utf-8") as f:
        f.write("\n".join(out))


def render_png(b: Building, path: str, storey_index: int = 0, px_per_m: float = 50.0, noise: bool = True, seed: int = 7) -> dict[str, Any]:
    """A raster plan like a scan: filled walls with door/window gaps, thin door swings and
    window lines, room labels, thin dimension lines with millimetre text, then blur and noise.
    Returns the ground truth (pixel label positions, dimension strings) for tests."""
    import numpy as np
    from PIL import Image, ImageDraw, ImageFilter, ImageFont

    pl = _plan(b, storey_index)
    minx, miny, maxx, maxy = pl["outline"].bounds
    pad = 1.5
    W, H = int((maxx - minx + 2 * pad) * px_per_m), int((maxy - miny + 2 * pad) * px_per_m)

    def P(x: float, y: float) -> tuple[float, float]:
        return ((x - minx + pad) * px_per_m, (maxy - y + pad) * px_per_m)

    img = Image.new("L", (W, H), 255)
    d = ImageDraw.Draw(img)
    d.polygon([P(x, y) for x, y in list(pl["outline"].exterior.coords)[:-1]], fill=20)
    for r in pl["rooms"]:
        d.polygon([P(x, y) for x, y in list(r["poly"].exterior.coords)[:-1]], fill=255)
    for o in pl["openings"]:
        (sx, sy), (ux, uy), w, t = o["start"], o["dir"], o["width"], o["t"]
        nx, ny = -uy, ux
        c = [(sx + nx * t / 2, sy + ny * t / 2), (sx + ux * w + nx * t / 2, sy + uy * w + ny * t / 2),
             (sx + ux * w - nx * t / 2, sy + uy * w - ny * t / 2), (sx - nx * t / 2, sy - ny * t / 2)]
        d.polygon([P(*q) for q in c], fill=255)
        if o["kind"] == "window":
            for k in (-0.15, 0.15):
                d.line([P(sx + nx * t * k, sy + ny * t * k), P(sx + ux * w + nx * t * k, sy + uy * w + ny * t * k)], fill=60, width=1)
        else:
            hx, hy = sx + nx * t / 2, sy + ny * t / 2
            d.line([P(hx, hy), P(hx + nx * w, hy + ny * w)], fill=60, width=1)
            pts = [P(hx + ux * w * math.cos(a) + nx * w * math.sin(a), hy + uy * w * math.cos(a) + ny * w * math.sin(a)) for a in [i * math.pi / 40 for i in range(21)]]
            d.line(pts, fill=90, width=1)
    try:
        font = ImageFont.load_default(size=max(10, int(px_per_m * 0.28)))
        small = ImageFont.load_default(size=max(8, int(px_per_m * 0.2)))
    except TypeError:
        font = small = ImageFont.load_default()
    labels, dims = [], []
    for r in pl["rooms"]:
        c = r["poly"].representative_point()
        x, y = P(c.x, c.y)
        d.text((x, y), r["name"], fill=0, font=font, anchor="mm")
        labels.append({"text": r["name"], "x": x, "y": y})
        x0, y0, x1, y1 = r["poly"].bounds
        a, bb = P(x0, y0 + 0.45), P(x1, y0 + 0.45)
        d.line([a, bb], fill=80, width=1)
        txt = str(round((x1 - x0) * MM))
        d.text(((a[0] + bb[0]) / 2, a[1] - 2), txt, fill=0, font=small, anchor="mb")
        dims.append({"text": txt, "room": r["name"], "axis": "x"})
        a, bb = P(x0 + 0.45, y0), P(x0 + 0.45, y1)
        d.line([a, bb], fill=80, width=1)
        txt = str(round((y1 - y0) * MM))
        d.text((a[0] + 3, (a[1] + bb[1]) / 2), txt, fill=0, font=small, anchor="lm")
        dims.append({"text": txt, "room": r["name"], "axis": "y"})
    if noise:
        img = img.filter(ImageFilter.GaussianBlur(0.7))
        arr = np.asarray(img, dtype=np.float32)
        rng = np.random.default_rng(seed)
        arr = np.clip(arr + rng.normal(0, 12, arr.shape), 0, 255).astype(np.uint8)
        img = Image.fromarray(arr)
    img.save(path)
    return {"width": W, "height": H, "pxPerM": px_per_m, "labels": labels, "dimensions": dims}
