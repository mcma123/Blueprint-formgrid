"""Building specification as the BIM worker reads it.

The authoritative schema is TypeScript (packages/design-schema/src/building.ts, zod); the
backend validates every spec before a job is queued. This module re-checks the fields it
uses (the worker treats its input as untrusted) and converts every length to METRES in one
place: IFC project units are SI metres (see build.assign_units).
"""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

LENGTH_TO_M = {"mm": 0.001, "cm": 0.01, "m": 1.0}
SIDES = ("south", "north", "west", "east")


class SpecError(ValueError):
    """The spec is not something the worker can build (code SPEC_INVALID)."""


def to_m(value: Any, units: str, what: str) -> float:
    """Explicit unit conversion: spec units -> metres. Rejects non-finite or non-numbers."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise SpecError(f"{what} must be a number")
    v = float(value)
    if v != v or v in (float("inf"), float("-inf")):
        raise SpecError(f"{what} must be finite")
    # Snap to 1 nm: 4.2 + 3.4 must equal 7.6 exactly, or shared room edges stop meeting.
    return round(v * LENGTH_TO_M[units], 9)


@dataclass(frozen=True)
class Room:
    id: str
    name: str
    type: str
    x: float
    y: float
    width: float
    depth: float

    @property
    def box(self) -> tuple[float, float, float, float]:
        return (self.x, self.y, round(self.x + self.width, 9), round(self.y + self.depth, 9))


@dataclass(frozen=True)
class Opening:
    id: str
    kind: str  # door | window
    room: str
    side: str
    offset: float
    width: float
    height: float
    sill: float


@dataclass(frozen=True)
class Column:
    id: str
    x: float
    y: float
    size: float


@dataclass(frozen=True)
class Beam:
    id: str
    start: tuple[float, float]
    end: tuple[float, float]
    width: float
    depth: float


@dataclass(frozen=True)
class Stair:
    id: str
    from_storey: str
    to_storey: str
    x: float
    y: float
    width: float
    length: float
    direction: str  # walking up: north | south | east | west

    @property
    def box(self) -> tuple[float, float, float, float]:
        if self.direction in ("north", "south"):
            return (self.x, self.y, round(self.x + self.width, 9), round(self.y + self.length, 9))
        return (self.x, self.y, round(self.x + self.length, 9), round(self.y + self.width, 9))


@dataclass
class Storey:
    id: str
    name: str
    elevation: float
    height: float
    rooms: list[Room]
    openings: list[Opening]
    columns: list[Column] = field(default_factory=list)
    beams: list[Beam] = field(default_factory=list)


@dataclass
class Building:
    project_name: str
    building_name: str
    site_name: str
    storeys: list[Storey]
    exterior_wall: float
    interior_wall: float
    slab: float
    roof: float
    roof_overhang: float
    materials: dict[str, str]
    stairs: list[Stair] = field(default_factory=list)


DEFAULT_MATERIALS = {
    "exteriorWall": "Masonry",
    "interiorWall": "Plasterboard partition",
    "slab": "Concrete",
    "roof": "Concrete",
    "door": "Timber",
    "window": "Glass",
    "structure": "Steel",
}


def _get(d: dict[str, Any], key: str, what: str) -> Any:
    if not isinstance(d, dict) or key not in d:
        raise SpecError(f"{what}.{key} is required")
    return d[key]


def _ident(v: Any, what: str) -> str:
    if not isinstance(v, str) or not v or len(v) > 64:
        raise SpecError(f"{what} must be a short string id")
    return v


def parse(raw: dict[str, Any]) -> Building:
    if raw.get("projectType") != "architectural":
        raise SpecError("projectType must be 'architectural'")
    units = raw.get("units", "mm")
    if units not in LENGTH_TO_M:
        raise SpecError(f"unsupported units {units!r}")
    b = _get(raw, "building", "spec")
    walls = _get(b, "walls", "building")
    m = lambda v, w: to_m(v, units, w)  # noqa: E731 - local shorthand

    storeys: list[Storey] = []
    for si, s in enumerate(_get(b, "storeys", "building")):
        rooms = [
            Room(
                id=_ident(_get(r, "id", "room"), "room.id"),
                name=str(_get(r, "name", "room"))[:80],
                type=str(r.get("type", "other")),
                x=m(_get(r, "x", "room"), "room.x"),
                y=m(_get(r, "y", "room"), "room.y"),
                width=m(_get(r, "width", "room"), "room.width"),
                depth=m(_get(r, "depth", "room"), "room.depth"),
            )
            for r in _get(s, "rooms", "storey")
        ]
        openings = []
        for o in s.get("openings", []):
            kind = _get(o, "kind", "opening")
            side = _get(o, "side", "opening")
            if kind not in ("door", "window") or side not in SIDES:
                raise SpecError(f"opening {o.get('id')!r}: bad kind or side")
            openings.append(
                Opening(
                    id=_ident(_get(o, "id", "opening"), "opening.id"),
                    kind=kind,
                    room=_ident(_get(o, "room", "opening"), "opening.room"),
                    side=side,
                    offset=m(_get(o, "offset", "opening"), "opening.offset"),
                    width=m(_get(o, "width", "opening"), "opening.width"),
                    height=m(_get(o, "height", "opening"), "opening.height"),
                    # Defaults in metres: doors sit on the floor, windows at 0.9 m.
                    sill=m(o["sill"], "opening.sill") if "sill" in o else (0.0 if kind == "door" else 0.9),
                )
            )
        structure = s.get("structure", {}) or {}
        columns = [
            Column(
                id=_ident(_get(c, "id", "column"), "column.id"),
                x=m(_get(c, "x", "column"), "column.x"),
                y=m(_get(c, "y", "column"), "column.y"),
                size=m(_get(c, "size", "column"), "column.size"),
            )
            for c in structure.get("columns", [])
        ]
        beams = [
            Beam(
                id=_ident(_get(bm, "id", "beam"), "beam.id"),
                start=(m(_get(bm, "from", "beam")[0], "beam.from"), m(bm["from"][1], "beam.from")),
                end=(m(_get(bm, "to", "beam")[0], "beam.to"), m(bm["to"][1], "beam.to")),
                width=m(_get(bm, "width", "beam"), "beam.width"),
                depth=m(_get(bm, "depth", "beam"), "beam.depth"),
            )
            for bm in structure.get("beams", [])
        ]
        storeys.append(
            Storey(
                id=_ident(_get(s, "id", "storey"), "storey.id"),
                name=str(s.get("name", f"Storey {si}"))[:80],
                elevation=m(s.get("elevation", 0), "storey.elevation"),
                height=m(_get(s, "height", "storey"), "storey.height"),
                rooms=rooms,
                openings=openings,
                columns=columns,
                beams=beams,
            )
        )
    if not storeys:
        raise SpecError("a building needs at least one storey")
    roof = b.get("roof", {}) or {}
    stairs = []
    for st in b.get("stairs", []) or []:
        d = _get(st, "direction", "stair")
        if d not in SIDES:
            raise SpecError(f"stair {st.get('id')!r}: bad direction")
        stairs.append(
            Stair(
                id=_ident(_get(st, "id", "stair"), "stair.id"),
                from_storey=_ident(_get(st, "from", "stair"), "stair.from"),
                to_storey=_ident(_get(st, "to", "stair"), "stair.to"),
                x=m(_get(st, "x", "stair"), "stair.x"),
                y=m(_get(st, "y", "stair"), "stair.y"),
                width=m(_get(st, "width", "stair"), "stair.width"),
                length=m(_get(st, "length", "stair"), "stair.length"),
                direction=d,
            )
        )
    ids = {s.id for s in storeys}
    for st in stairs:
        if st.from_storey not in ids or st.to_storey not in ids:
            raise SpecError(f"stair {st.id!r} connects unknown storeys")
    return Building(
        project_name=str(raw.get("name", "Building"))[:120],
        building_name=str(b.get("name", raw.get("name", "Building")))[:120],
        site_name=str((raw.get("site") or {}).get("name", "Site"))[:120],
        storeys=storeys,
        exterior_wall=m(_get(walls, "exteriorThickness", "walls"), "walls.exteriorThickness"),
        interior_wall=m(_get(walls, "interiorThickness", "walls"), "walls.interiorThickness"),
        # Defaults in metres: 0.20 m slab, 0.25 m flat roof, no overhang.
        slab=m(b["slab"]["thickness"], "slab.thickness") if (b.get("slab") or {}).get("thickness") is not None else 0.20,
        roof=m(roof["thickness"], "roof.thickness") if roof.get("thickness") is not None else 0.25,
        roof_overhang=m(roof["overhang"], "roof.overhang") if roof.get("overhang") is not None else 0.0,
        materials={**DEFAULT_MATERIALS, **{k: str(v)[:80] for k, v in (b.get("materials") or {}).items()}},
        stairs=stairs,
    )
