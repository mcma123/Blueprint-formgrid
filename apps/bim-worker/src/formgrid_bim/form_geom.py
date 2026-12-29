"""Plane and solid geometry for free-form buildings (schemaVersion 2.0), in metres.

Mirrors packages/design-schema/src/building-form.ts (paths of lines and three-point arcs,
outlines, revolutions, domes, lofts). Curves are flattened to points within a chord tolerance
(sagitta) so meshes and profiles stay within a known distance of the true curve; meshes are
closed and outward-oriented so measured volumes are exact for the flattened solid.
"""
from __future__ import annotations

import math
from typing import Any, Sequence

import numpy as np
from shapely.geometry import LineString, LinearRing, Polygon
from shapely.validation import make_valid

Pt = tuple[float, float]

PLAN_TOL = 0.002  # metres: plan curves within 2 mm of the true arc
SOLID_TOL = 0.005  # metres: revolved and lofted surfaces within 5 mm


class FormError(ValueError):
    """The free-form spec cannot be built (code SPEC_INVALID)."""


def arc3(p0: Pt, p1: Pt, p2: Pt) -> tuple[float, float, float, float, float]:
    """Circle through three points: centre x, y, radius, start angle, signed sweep (radians)."""
    (ax, ay), (bx, by), (cx, cy) = p0, p1, p2
    d = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by))
    if abs(d) < 1e-12:
        raise FormError(f"arc through {p0}, {p1}, {p2}: the three points are collinear")
    ux = ((ax * ax + ay * ay) * (by - cy) + (bx * bx + by * by) * (cy - ay) + (cx * cx + cy * cy) * (ay - by)) / d
    uy = ((ax * ax + ay * ay) * (cx - bx) + (bx * bx + by * by) * (ax - cx) + (cx * cx + cy * cy) * (bx - ax)) / d
    r = math.hypot(ax - ux, ay - uy)
    a0 = math.atan2(ay - uy, ax - ux)
    a1 = math.atan2(by - uy, bx - ux)
    a2 = math.atan2(cy - uy, cx - ux)
    ccw = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax) > 0
    two = 2 * math.pi

    def fwd(a: float, b: float) -> float:
        return (b - a) % two

    if ccw:
        sweep = fwd(a0, a2)
        if fwd(a0, a1) > sweep:  # through point must lie on the swept side
            sweep = sweep - two
    else:
        sweep = -fwd(a2, a0)
        if fwd(a1, a0) > -sweep:
            sweep = sweep + two
    return ux, uy, r, a0, sweep


def arc_steps(r: float, sweep: float, tol: float) -> int:
    if r <= tol:
        return 2
    step = 2 * math.acos(max(-1.0, 1 - tol / r))
    return max(2, min(720, math.ceil(abs(sweep) / max(step, 1e-6))))


def flatten(path: dict[str, Any], tol: float = PLAN_TOL) -> list[Pt]:
    """A path {start, segments: [{type: line, to} | {type: arc, through, to}]} as points."""
    pts: list[Pt] = [tuple(map(float, path["start"]))]  # type: ignore[list-item]
    for seg in path["segments"]:
        end = tuple(map(float, seg["to"]))
        if seg["type"] == "line":
            pts.append(end)  # type: ignore[arg-type]
            continue
        cx, cy, r, a0, sweep = arc3(pts[-1], tuple(map(float, seg["through"])), end)  # type: ignore[arg-type]
        n = arc_steps(r, sweep, tol)
        for i in range(1, n):
            a = a0 + sweep * i / n
            pts.append((cx + r * math.cos(a), cy + r * math.sin(a)))
        pts.append(end)  # type: ignore[arg-type]
    return pts


def outline_points(o: dict[str, Any], tol: float = PLAN_TOL) -> list[Pt]:
    """Closed outline: {shape: circle, center, radius} or {shape: path, start, segments}."""
    if o["shape"] == "circle":
        cx, cy = map(float, o["center"])
        r = float(o["radius"])
        n = arc_steps(r, 2 * math.pi, tol)
        return [(cx + r * math.cos(2 * math.pi * i / n), cy + r * math.sin(2 * math.pi * i / n)) for i in range(n)]
    pts = flatten(o, tol)
    if math.dist(pts[0], pts[-1]) > 1e-6:
        raise FormError("an outline must end where it starts")
    return pts[:-1]


def polygon(o: dict[str, Any], holes: Sequence[dict[str, Any]] = (), tol: float = PLAN_TOL) -> Polygon:
    poly = Polygon(outline_points(o, tol), [outline_points(h, tol) for h in holes])
    if not poly.is_valid:
        raise FormError("an outline crosses itself (or a hole is not inside its outline)")
    return poly.buffer(0) if poly.area > 0 else poly


def wall_polygon(path: dict[str, Any], thickness: float) -> Polygon:
    """Footprint of a wall centred on its centreline (mitred joins, flat ends)."""
    pts = flatten(path)
    closed = math.dist(pts[0], pts[-1]) < 1e-6
    line = LinearRing(pts[:-1]) if closed else LineString(pts)
    g = line.buffer(thickness / 2, cap_style="flat", join_style="mitre", mitre_limit=10.0)
    if not g.is_valid:
        g = make_valid(g)
    if g.geom_type != "Polygon":
        parts = [p for p in getattr(g, "geoms", []) if p.geom_type == "Polygon"]
        if len(parts) != 1:
            raise FormError("a wall's footprint is not one piece (its centreline crosses itself)")
        g = parts[0]
    return g


def _segments(path: dict[str, Any]):
    """Yield exact segments: ("line", a, b, length) or ("arc", a, (cx, cy, r, a0, sweep), length)."""
    cur: Pt = tuple(map(float, path["start"]))  # type: ignore[assignment]
    for seg in path["segments"]:
        end: Pt = tuple(map(float, seg["to"]))  # type: ignore[assignment]
        if seg["type"] == "line":
            yield ("line", cur, end, math.dist(cur, end))
        else:
            c = arc3(cur, tuple(map(float, seg["through"])), end)  # type: ignore[arg-type]
            yield ("arc", cur, c, c[2] * abs(c[4]))
        cur = end


def point_along(path: dict[str, Any], distance: float) -> tuple[Pt, Pt]:
    """Exact point and unit tangent at `distance` along the path (lines and true arcs)."""
    left = distance
    for kind, a, b, length in _segments(path):
        if length < 1e-12:
            continue
        if left <= length + 1e-9:
            if kind == "line":
                t = left / length
                return (a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t), ((b[0] - a[0]) / length, (b[1] - a[1]) / length)
            cx, cy, r, a0, sweep = b
            ang = a0 + math.copysign(left / r, sweep)
            sgn = 1.0 if sweep > 0 else -1.0
            return (cx + r * math.cos(ang), cy + r * math.sin(ang)), (-math.sin(ang) * sgn, math.cos(ang) * sgn)
        left -= length
    raise FormError(f"distance {distance:.3f} m is beyond the end of the wall")


def path_length(path: dict[str, Any]) -> float:
    return sum(s[3] for s in _segments(path))


# --- closed meshes -----------------------------------------------------------------


def _area2(poly: Sequence[Pt]) -> float:
    return sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(poly, list(poly[1:]) + [poly[0]]))


def ear_clip(poly: Sequence[Pt]) -> list[tuple[int, int, int]]:
    """Triangulate a simple polygon (any winding); triangles follow the polygon's winding."""
    n = len(poly)
    idx = list(range(n))
    ccw = _area2(poly) > 0
    out: list[tuple[int, int, int]] = []

    def cross(o: Pt, a: Pt, b: Pt) -> float:
        return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])

    def inside(p: Pt, a: Pt, b: Pt, c: Pt) -> bool:
        d1, d2, d3 = cross(a, b, p), cross(b, c, p), cross(c, a, p)
        neg = d1 < -1e-15 or d2 < -1e-15 or d3 < -1e-15
        pos = d1 > 1e-15 or d2 > 1e-15 or d3 > 1e-15
        return not (neg and pos)

    guard = 0
    while len(idx) > 3 and guard < 10 * n * n:
        guard += 1
        for k in range(len(idx)):
            i0, i1, i2 = idx[k - 1], idx[k], idx[(k + 1) % len(idx)]
            a, b, c = poly[i0], poly[i1], poly[i2]
            cr = cross(a, b, c)
            if (cr <= 1e-15) if ccw else (cr >= -1e-15):
                continue
            if any(inside(poly[j], a, b, c) for j in idx if j not in (i0, i1, i2)):
                continue
            out.append((i0, i1, i2))
            idx.pop(k)
            break
        else:
            break
    if len(idx) == 3:
        out.append((idx[0], idx[1], idx[2]))
    return out


def _orient(verts: np.ndarray, faces: list[list[int]]) -> list[list[int]]:
    """Make the closed mesh's faces point outward (positive signed volume)."""
    v = verts
    vol = 0.0
    for f in faces:
        a = v[f[0]]
        for i in range(1, len(f) - 1):
            vol += float(np.dot(a, np.cross(v[f[i]], v[f[i + 1]])))
    return faces if vol >= 0 else [list(reversed(f)) for f in faces]


def revolve_mesh(profile: list[Pt], center: Pt, base_z: float, angle_deg: float = 360.0, start_deg: float = 0.0) -> tuple[np.ndarray, list[list[int]]]:
    """Revolve a closed (radius, z) profile about the vertical axis through `center`."""
    prof = [(max(0.0, r), z) for r, z in profile]
    if _area2(prof) == 0:
        raise FormError("a revolved profile has no area")
    full = abs(angle_deg) >= 360 - 1e-9
    rmax = max(r for r, _ in prof)
    sweep = math.radians(min(abs(angle_deg), 360.0))
    n = arc_steps(rmax, sweep, SOLID_TOL)
    n = max(n, 24 if full else 4)
    rings = n if full else n + 1
    a0 = math.radians(start_deg)
    verts: list[tuple[float, float, float]] = []
    index: dict[tuple[int, int], int] = {}
    axis_vertex: dict[int, int] = {}
    for j, (r, z) in enumerate(prof):
        if r <= 1e-9:
            axis_vertex[j] = len(verts)
            verts.append((center[0], center[1], base_z + z))
            continue
        for i in range(rings):
            a = a0 + sweep * i / n
            index[(i, j)] = len(verts)
            verts.append((center[0] + r * math.cos(a), center[1] + r * math.sin(a), base_z + z))

    def vid(i: int, j: int) -> int:
        return axis_vertex[j] if j in axis_vertex else index[(i % rings if full else i, j)]

    faces: list[list[int]] = []
    m = len(prof)
    for i in range(n):
        for j in range(m):
            k = (j + 1) % m
            quad = [vid(i, j), vid(i + 1, j), vid(i + 1, k), vid(i, k)]
            uniq: list[int] = []
            for q in quad:
                if q not in uniq:
                    uniq.append(q)
            if len(uniq) >= 3:
                faces.append(uniq)
    if not full:
        tris = ear_clip(prof)
        for end, flip in ((0, True), (n, False)):
            for t in tris:
                f = [vid(end, x) for x in t]
                faces.append(list(reversed(f)) if flip else f)
    arr = np.array(verts, dtype=float)
    return arr, _orient(arr, faces)


def dome_profile(radius: float, rise: float, thickness: float) -> list[Pt]:
    """(r, z) profile of a spherical-cap shell: base radius `radius` (outside), height `rise`."""
    if not (0 < thickness < rise <= radius + 1e-9 * radius) and not (0 < thickness < rise):
        raise FormError("a dome needs 0 < thickness < rise")
    rho = (radius * radius + rise * rise) / (2 * rise)  # sphere radius
    cz = rise - rho  # sphere centre height (at or below the base)
    rin = rho - thickness
    if rin <= abs(cz) + 1e-9 or rin <= 0:
        raise FormError("the dome is too thick for its rise")
    base_in = math.sqrt(rin * rin - cz * cz)
    outer_a0 = math.atan2(0 - cz, radius)
    inner_a0 = math.atan2(0 - cz, base_in)
    n_o = arc_steps(rho, math.pi / 2 - outer_a0, SOLID_TOL)
    n_i = arc_steps(rin, math.pi / 2 - inner_a0, SOLID_TOL)
    outer = [(rho * math.cos(outer_a0 + (math.pi / 2 - outer_a0) * i / n_o), cz + rho * math.sin(outer_a0 + (math.pi / 2 - outer_a0) * i / n_o)) for i in range(n_o + 1)]
    inner = [(rin * math.cos(inner_a0 + (math.pi / 2 - inner_a0) * i / n_i), cz + rin * math.sin(inner_a0 + (math.pi / 2 - inner_a0) * i / n_i)) for i in range(n_i + 1)]
    outer[0], outer[-1] = (radius, 0.0), (0.0, rise)
    inner[0], inner[-1] = (base_in, 0.0), (0.0, rise - thickness)
    return outer + list(reversed(inner))


def resample(poly: Sequence[Pt], n: int) -> list[Pt]:
    """n points evenly by perimeter, starting at the vertex nearest the +x direction from the
    centroid, always counter-clockwise: lofted sections then line up predictably."""
    pts = list(poly)
    if _area2(pts) < 0:
        pts.reverse()
    cx = sum(p[0] for p in pts) / len(pts)
    cy = sum(p[1] for p in pts) / len(pts)
    k = min(range(len(pts)), key=lambda i: (abs(math.atan2(pts[i][1] - cy, pts[i][0] - cx)), -pts[i][0]))
    pts = pts[k:] + pts[:k]
    ring = pts + [pts[0]]
    lens = [math.dist(a, b) for a, b in zip(ring, ring[1:])]
    total = sum(lens)
    out: list[Pt] = []
    seg, acc = 0, 0.0
    for i in range(n):
        target = total * i / n
        while seg < len(lens) - 1 and acc + lens[seg] < target:
            acc += lens[seg]
            seg += 1
        t = 0.0 if lens[seg] == 0 else (target - acc) / lens[seg]
        a, b = ring[seg], ring[seg + 1]
        out.append((a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t))
    return out


def loft_mesh(sections: list[tuple[float, list[Pt]]]) -> tuple[np.ndarray, list[list[int]]]:
    """Closed mesh through horizontal closed sections [(z, outline points)], bottom to top."""
    n = max(16, min(256, max(len(p) for _, p in sections)))
    rings = [(z, resample(p, n)) for z, p in sections]
    verts = [(x, y, z) for z, ring in rings for x, y in ring]
    faces: list[list[int]] = []
    for s in range(len(rings) - 1):
        for i in range(n):
            a, b = s * n + i, s * n + (i + 1) % n
            faces.append([a, b, b + n, a + n])
    bottom = ear_clip(rings[0][1])
    top = ear_clip(rings[-1][1])
    base_top = (len(rings) - 1) * n
    faces += [[t[2], t[1], t[0]] for t in bottom]
    faces += [[base_top + t[0], base_top + t[1], base_top + t[2]] for t in top]
    arr = np.array(verts, dtype=float)
    return arr, _orient(arr, faces)
