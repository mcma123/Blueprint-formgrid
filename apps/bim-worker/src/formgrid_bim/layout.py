"""Planar layout: walls, net spaces and opening hosts derived from the room rectangles.

Convention (also implemented independently in packages/design-schema/src/building.ts for the
expected areas): rooms are dimensioned to WALL CENTRELINES. A room edge on the footprint
boundary carries an exterior wall, any other edge an interior wall; walls are centred on the
line. A room's net floor area is its rectangle minus the half-walls along its edges.
All values in metres.
"""
from __future__ import annotations

from dataclasses import dataclass

from shapely.geometry import LineString, MultiLineString, Point, Polygon, box
from shapely.ops import linemerge, unary_union

from .spec import Opening, Room, SpecError, Storey

EPS = 1e-6


@dataclass(frozen=True)
class WallLine:
    """A wall on a centreline from p1 to p2 (the line runs through the middle of the wall)."""

    name: str
    p1: tuple[float, float]
    p2: tuple[float, float]
    thickness: float
    exterior: bool

    @property
    def length(self) -> float:
        return LineString([self.p1, self.p2]).length

    def extended(self) -> tuple[tuple[float, float], tuple[float, float]]:
        """End points pushed out by half a thickness, closing corners and T-junctions."""
        (x1, y1), (x2, y2) = self.p1, self.p2
        ln = self.length
        ux, uy = (x2 - x1) / ln, (y2 - y1) / ln
        h = self.thickness / 2
        return (x1 - ux * h, y1 - uy * h), (x2 + ux * h, y2 + uy * h)

    def footprint(self) -> Polygon:
        a, b = self.extended()
        return LineString([a, b]).buffer(self.thickness / 2, cap_style="flat")


def footprint(rooms: list[Room]) -> Polygon:
    shape = unary_union([box(*r.box) for r in rooms])
    if not isinstance(shape, Polygon):
        raise SpecError("the rooms of a storey must form one connected footprint")
    return shape


def _straight_pieces(line: LineString) -> list[tuple[tuple[float, float], tuple[float, float]]]:
    coords = list(line.simplify(0).coords)
    pieces = [(tuple(coords[i]), tuple(coords[i + 1])) for i in range(len(coords) - 1)]
    return [(a, b) for a, b in pieces if LineString([a, b]).length > EPS]  # type: ignore[misc]


def _ring_pieces(coords: list) -> list[tuple[tuple[float, float], tuple[float, float]]]:
    """Straight sides of a closed ring: keeps only true corners, wrapping around the start
    (a ring may begin in the middle of a side, which would otherwise split that side)."""
    pts = [tuple(map(float, c)) for c in coords[:-1]]
    n = len(pts)
    corners = []
    for i in range(n):
        (ax, ay), (bx, by), (cx, cy) = pts[i - 1], pts[i], pts[(i + 1) % n]
        if abs((bx - ax) * (cy - by) - (by - ay) * (cx - bx)) > EPS * EPS:
            corners.append((bx, by))
    sides = [(corners[i], corners[(i + 1) % len(corners)]) for i in range(len(corners))]
    return [(a, b) for a, b in sides if LineString([a, b]).length > EPS]


def _lines(geom) -> list[LineString]:
    if geom.is_empty:
        return []
    if isinstance(geom, LineString):
        return [geom]
    if isinstance(geom, MultiLineString):
        return list(geom.geoms)
    return [g for g in getattr(geom, "geoms", []) if isinstance(g, LineString)]


def walls_for(storey: Storey, exterior_t: float, interior_t: float) -> list[WallLine]:
    fp = footprint(storey.rooms)
    boundary = fp.boundary
    walls: list[WallLine] = []
    rings = [fp.exterior, *fp.interiors]
    for ring in rings:
        for a, b in _ring_pieces(list(ring.coords)):
            walls.append(WallLine(f"Wall {len(walls) + 1}", a, b, exterior_t, True))
    # Every room edge, noded where edges meet; the ones not on the boundary are interior walls.
    edges = unary_union([box(*r.box).boundary for r in storey.rooms])
    inner: list[LineString] = []
    for part in _lines(edges):
        for a, b in _straight_pieces(part):
            seg = LineString([a, b])
            if boundary.distance(seg.interpolate(0.5, normalized=True)) > EPS:
                inner.append(seg)
    merged = linemerge(inner) if inner else None
    for line in _lines(merged) if merged is not None else []:
        for a, b in _straight_pieces(line):
            walls.append(WallLine(f"Wall {len(walls) + 1}", a, b, interior_t, False))
    return walls


def net_space(room: Room, walls: list[WallLine], voids: list[Polygon] | None = None) -> Polygon:
    """The room rectangle minus the wall bodies around it and any stair void in its floor
    (the IfcSpace footprint)."""
    cut = room_box = box(*room.box)
    near = [w.footprint() for w in walls if w.footprint().intersects(room_box)]
    near += [v for v in voids or [] if v.intersects(room_box)]
    if near:
        cut = room_box.difference(unary_union(near))
    if not isinstance(cut, Polygon) or cut.area <= EPS:
        raise SpecError(f"room {room.id!r} has no floor area left inside its walls")
    return cut


def side_line(room: Room, side: str) -> tuple[tuple[float, float], tuple[float, float]]:
    x0, y0, x1, y1 = room.box
    return {
        "south": ((x0, y0), (x1, y0)),
        "north": ((x0, y1), (x1, y1)),
        "west": ((x0, y0), (x0, y1)),
        "east": ((x1, y0), (x1, y1)),
    }[side]


@dataclass(frozen=True)
class OpeningPlacement:
    opening: Opening
    wall: WallLine
    start: tuple[float, float]  # on the wall centreline, where the opening begins
    direction: tuple[float, float]  # unit vector along the wall run


def place_opening(o: Opening, rooms: dict[str, Room], walls: list[WallLine]) -> OpeningPlacement:
    room = rooms.get(o.room)
    if room is None:
        raise SpecError(f"opening {o.id!r} refers to unknown room {o.room!r}")
    (ax, ay), (bx, by) = side_line(room, o.side)
    ln = ((bx - ax) ** 2 + (by - ay) ** 2) ** 0.5
    ux, uy = (bx - ax) / ln, (by - ay) / ln
    s = (ax + ux * o.offset, ay + uy * o.offset)
    e = (s[0] + ux * o.width, s[1] + uy * o.width)
    for w in walls:
        line = LineString([w.p1, w.p2])
        if line.distance(Point(s)) < EPS and line.distance(Point(e)) < EPS:
            return OpeningPlacement(o, w, s, (ux, uy))
    raise SpecError(f"opening {o.id!r} does not lie on a wall of room {o.room!r}")
