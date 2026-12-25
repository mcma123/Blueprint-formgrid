"""IFC4 construction with the official ifcopenshell.api only (no hand-made IFC entities).

Every API call is recorded (operation name and summarised arguments) so a revision's history
shows exactly what built the model. Project units are SI metres, m², m³ (assigned explicitly;
IfcOpenShell's no-argument default is millimetres).
"""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Callable

import ifcopenshell
import ifcopenshell.api.aggregate
import ifcopenshell.api.attribute
import ifcopenshell.api.context
import ifcopenshell.api.feature
import ifcopenshell.api.geometry
import ifcopenshell.api.material
import ifcopenshell.api.project
import ifcopenshell.api.pset
import ifcopenshell.api.root
import ifcopenshell.api.spatial
import ifcopenshell.api.unit
import ifcopenshell.util.placement
import numpy as np
from shapely.geometry import Polygon, box
from shapely.ops import unary_union

from .layout import WallLine, footprint, net_space, place_opening, walls_for
from .spec import Building

MATERIAL_CATEGORY = {
    "exteriorWall": "brick",
    "interiorWall": "gypsum",
    "slab": "concrete",
    "roof": "concrete",
    "door": "wood",
    "window": "glass",
    "structure": "steel",
}


def _summ(v: Any, depth: int = 0) -> Any:
    if isinstance(v, ifcopenshell.entity_instance):
        return f"#{v.id()}={v.is_a()}"
    if isinstance(v, float):
        return round(v, 6)
    if isinstance(v, np.ndarray):
        return _summ(v.tolist(), depth)
    if isinstance(v, (list, tuple)):
        items = [_summ(x, depth + 1) for x in list(v)[:24]]
        return items + ["…"] if len(v) > 24 else items
    if isinstance(v, dict):
        return {k: _summ(x, depth + 1) for k, x in v.items()}
    return v


class Ops:
    """Runs ifcopenshell.api functions and keeps an operation log."""

    def __init__(self, f: ifcopenshell.file) -> None:
        self.f = f
        self.log: list[dict[str, Any]] = []

    def __call__(self, fn: Callable[..., Any], **kw: Any) -> Any:
        out = fn(self.f, **kw)
        # IfcOpenShell's usecase wrapper reports module "ifcopenshell.api" and name
        # "<module>.<function>", so this is the full official name, e.g.
        # "ifcopenshell.api.geometry.create_2pt_wall".
        name = f"{fn.__module__}.{fn.__name__}"
        self.log.append({"op": name, "args": _summ(kw), "result": _summ(out)})
        return out


@dataclass
class Built:
    file: ifcopenshell.file
    operations: list[dict[str, Any]]
    walls: dict[str, list[WallLine]] = field(default_factory=dict)
    planned_space_areas: dict[str, float] = field(default_factory=dict)


api = ifcopenshell.api


def _right(a: tuple[float, float], b: tuple[float, float], d: float) -> tuple[tuple[float, float], tuple[float, float]]:
    """Shift a line d to its right. create_2pt_wall puts the whole thickness to the LEFT of
    p1->p2 (verified on 0.9.0.post1), so shifting by t/2 centres the wall on the line."""
    (x1, y1), (x2, y2) = a, b
    ln = ((x2 - x1) ** 2 + (y2 - y1) ** 2) ** 0.5
    rx, ry = (y2 - y1) / ln * d, -(x2 - x1) / ln * d
    return (x1 + rx, y1 + ry), (x2 + rx, y2 + ry)


def _source(ops: Ops, product: Any, **props: Any) -> None:
    pset = ops(api.pset.add_pset, product=product, name="FORMGRID_Source")
    ops(api.pset.edit_pset, pset=pset, properties=props)


def _qto(ops: Ops, product: Any, name: str, **props: float) -> None:
    qto = ops(api.pset.add_qto, product=product, name=name)
    ops(api.pset.edit_qto, qto=qto, properties=props)


def _extruded(ops: Ops, body: Any, product: Any, poly: Polygon, z: float, depth: float) -> None:
    from ifcopenshell.util.shape_builder import ShapeBuilder

    sb = ShapeBuilder(ops.f)
    outer = sb.polyline([tuple(map(float, c)) for c in list(poly.exterior.coords)[:-1]], closed=True)
    inner = [sb.polyline([tuple(map(float, c)) for c in list(r.coords)[:-1]], closed=True) for r in poly.interiors]
    profile = sb.profile(outer, inner_curves=inner)
    solid = sb.extrude(profile, magnitude=depth, position=(0.0, 0.0, z))
    rep = sb.get_representation(body, [solid])
    ops.log.append({"op": "shape_builder.extrude", "args": {"product": _summ(product), "z": round(z, 6), "depth": round(depth, 6), "vertices": len(poly.exterior.coords) - 1}, "result": _summ(rep)})
    ops(api.geometry.edit_object_placement, product=product, matrix=np.eye(4))
    ops(api.geometry.assign_representation, product=product, representation=rep)


def build(b: Building) -> Built:
    f = api.project.create_file(version="IFC4")
    ops = Ops(f)
    project = ops(api.root.create_entity, ifc_class="IfcProject", name=b.project_name)
    units = [
        ops(api.unit.add_si_unit, unit_type="LENGTHUNIT"),
        ops(api.unit.add_si_unit, unit_type="AREAUNIT"),
        ops(api.unit.add_si_unit, unit_type="VOLUMEUNIT"),
    ]
    ops(api.unit.assign_unit, units=units)
    model = ops(api.context.add_context, context_type="Model")
    body = ops(
        api.context.add_context,
        context_type="Model",
        context_identifier="Body",
        target_view="MODEL_VIEW",
        parent=model,
    )
    site = ops(api.root.create_entity, ifc_class="IfcSite", name=b.site_name)
    building = ops(api.root.create_entity, ifc_class="IfcBuilding", name=b.building_name)
    ops(api.aggregate.assign_object, relating_object=project, products=[site])
    ops(api.aggregate.assign_object, relating_object=site, products=[building])
    mats = {
        key: ops(api.material.add_material, name=name, category=MATERIAL_CATEGORY.get(key))
        for key, name in b.materials.items()
    }

    def material(product: Any, key: str) -> None:
        ops(api.material.assign_material, products=[product], type="IfcMaterial", material=mats[key])

    built = Built(file=f, operations=ops.log)
    ordered = sorted(b.storeys, key=lambda s: s.elevation)
    above = {s.id: (ordered[i + 1] if i + 1 < len(ordered) else None) for i, s in enumerate(ordered)}
    storey_entity: dict[str, Any] = {}
    slab_entity: dict[str, Any] = {}
    for s in b.storeys:
        storey = ops(api.root.create_entity, ifc_class="IfcBuildingStorey", name=s.name)
        storey_entity[s.id] = storey
        ops(api.attribute.edit_attributes, product=storey, attributes={"Elevation": s.elevation})
        ops(api.aggregate.assign_object, relating_object=building, products=[storey])
        _source(ops, storey, SpecId=s.id)

        walls = walls_for(s, b.exterior_wall, b.interior_wall)
        built.walls[s.id] = walls
        wall_entity: dict[str, Any] = {}
        for w in walls:
            wall = ops(
                api.root.create_entity,
                ifc_class="IfcWall",
                name=w.name,
                predefined_type="SOLIDWALL" if w.exterior else "PARTITIONING",
            )
            p1, p2 = _right(*w.extended(), w.thickness / 2)
            rep = ops(
                api.geometry.create_2pt_wall,
                element=wall,
                context=body,
                p1=p1,
                p2=p2,
                elevation=s.elevation,
                height=s.height,
                thickness=w.thickness,
            )
            ops(api.geometry.assign_representation, product=wall, representation=rep)
            ops(api.spatial.assign_container, relating_structure=storey, products=[wall])
            material(wall, "exteriorWall" if w.exterior else "interiorWall")
            _qto(ops, wall, "Qto_WallBaseQuantities", Length=w.length, Height=s.height, Width=w.thickness)
            _source(ops, wall, Rule="exterior: footprint edge" if w.exterior else "interior: shared room edge")
            wall_entity[w.name] = wall

        for room in s.rooms:
            voids = [box(*st.box) for st in b.stairs if st.to_storey == s.id]
            poly = net_space(room, walls, voids)
            built.planned_space_areas[room.id] = poly.area
            space = ops(api.root.create_entity, ifc_class="IfcSpace", name=room.name, predefined_type="INTERNAL")
            ops(api.attribute.edit_attributes, product=space, attributes={"LongName": room.type})
            ops(api.aggregate.assign_object, relating_object=storey, products=[space])
            _extruded(ops, body, space, poly, s.elevation, s.height)
            _qto(ops, space, "Qto_SpaceBaseQuantities", NetFloorArea=poly.area, Height=s.height)
            _source(ops, space, SpecId=room.id, RoomType=room.type)

        rooms = {r.id: r for r in s.rooms}
        for o in s.openings:
            pl = place_opening(o, rooms, walls)
            host = wall_entity[pl.wall.name]
            t = pl.wall.thickness
            ux, uy = pl.direction
            lx, ly = -uy, ux  # left normal: the representation's local +y
            opening = ops(api.root.create_entity, ifc_class="IfcOpeningElement", name=f"Opening {o.id}")
            o_rep = ops(
                api.geometry.add_wall_representation,
                context=body,
                length=o.width,
                height=o.height,
                thickness=t * 3,
            )
            ops(api.geometry.assign_representation, product=opening, representation=o_rep)
            origin = [pl.start[0] - lx * 1.5 * t, pl.start[1] - ly * 1.5 * t, s.elevation + o.sill]
            ops(
                api.geometry.edit_object_placement,
                product=opening,
                matrix=ifcopenshell.util.placement.a2p(origin, [0, 0, 1], [ux, uy, 0]),
            )
            ops(api.feature.add_feature, feature=opening, element=host)

            cls = "IfcDoor" if o.kind == "door" else "IfcWindow"
            fill = ops(api.root.create_entity, ifc_class=cls, name=f"{o.kind.title()} {o.id}", predefined_type=o.kind.upper())
            if o.kind == "door":
                # Frame as deep as the wall, no casing or threshold: the door then fits its opening
                # (the API default adds a 25 mm architrave that overlaps the wall faces).
                f_rep = ops(
                    api.geometry.add_door_representation,
                    context=body,
                    overall_height=o.height,
                    overall_width=o.width,
                    lining_properties={
                        "LiningDepth": t,
                        "LiningThickness": 0.05,
                        "CasingThickness": 0.0,
                        "CasingDepth": 0.0,
                        "ThresholdThickness": 0.0,
                        "ThresholdDepth": 0.0,
                        "LiningToPanelOffsetY": t / 2,
                    },
                    panel_properties={"PanelDepth": 0.04},
                )
            else:
                f_rep = ops(api.geometry.add_window_representation, context=body, overall_height=o.height, overall_width=o.width)
            ops(api.geometry.assign_representation, product=fill, representation=f_rep)
            ops(api.attribute.edit_attributes, product=fill, attributes={"OverallHeight": o.height, "OverallWidth": o.width})
            fill_origin = [pl.start[0] - lx * t / 2, pl.start[1] - ly * t / 2, s.elevation + o.sill]
            ops(
                api.geometry.edit_object_placement,
                product=fill,
                matrix=ifcopenshell.util.placement.a2p(fill_origin, [0, 0, 1], [ux, uy, 0]),
            )
            ops(api.feature.add_filling, opening=opening, element=fill)
            ops(api.spatial.assign_container, relating_structure=storey, products=[fill])
            material(fill, o.kind)
            _source(ops, fill, SpecId=o.id, Room=o.room, Side=o.side)

        fp = footprint(s.rooms)
        slab_poly = fp.buffer(b.exterior_wall / 2, join_style="mitre")
        slab = ops(api.root.create_entity, ifc_class="IfcSlab", name=f"Floor slab {s.name}", predefined_type="FLOOR")
        _extruded(ops, body, slab, slab_poly, s.elevation - b.slab, b.slab)
        ops(api.spatial.assign_container, relating_structure=storey, products=[slab])
        material(slab, "slab")
        _qto(ops, slab, "Qto_SlabBaseQuantities", Width=b.slab, GrossArea=slab_poly.area)
        slab_entity[s.id] = slab

        for c in s.columns:
            col = ops(api.root.create_entity, ifc_class="IfcColumn", name=f"Column {c.id}", predefined_type="COLUMN")
            sq = Polygon([(c.x - c.size / 2, c.y - c.size / 2), (c.x + c.size / 2, c.y - c.size / 2), (c.x + c.size / 2, c.y + c.size / 2), (c.x - c.size / 2, c.y + c.size / 2)])
            _extruded(ops, body, col, sq, s.elevation, s.height)
            ops(api.spatial.assign_container, relating_structure=storey, products=[col])
            material(col, "structure")
            _source(ops, col, SpecId=c.id)
        for bm in s.beams:
            beam = ops(api.root.create_entity, ifc_class="IfcBeam", name=f"Beam {bm.id}", predefined_type="BEAM")
            # Conceptual beam: its plan footprint extruded over its depth, top at the storey head.
            from shapely.geometry import LineString

            plan = LineString([bm.start, bm.end]).buffer(bm.width / 2, cap_style="flat")
            _extruded(ops, body, beam, plan, s.elevation + s.height - bm.depth, bm.depth)
            ops(api.spatial.assign_container, relating_structure=storey, products=[beam])
            material(beam, "structure")
            _source(ops, beam, SpecId=bm.id)

        # Flat roof over every part of this storey that has no storey above it.
        roof_poly = fp.buffer(b.exterior_wall / 2 + b.roof_overhang, join_style="mitre")
        up = above[s.id]
        if up is not None:
            roof_poly = roof_poly.difference(footprint(up.rooms).buffer(b.exterior_wall / 2, join_style="mitre"))
        pieces = [g for g in getattr(roof_poly, "geoms", [roof_poly]) if g.area > 1e-6]
        for k, piece in enumerate(pieces):
            name = "Roof" if up is None else f"Roof over {s.name}" + (f" {k + 1}" if len(pieces) > 1 else "")
            roof = ops(api.root.create_entity, ifc_class="IfcRoof", name=name, predefined_type="FLAT_ROOF")
            _extruded(ops, body, roof, piece, s.elevation + s.height, b.roof)
            ops(api.spatial.assign_container, relating_structure=storey, products=[roof])
            material(roof, "roof")

    by_id = {s.id: s for s in b.storeys}
    for st in b.stairs:
        lo, hi = by_id[st.from_storey], by_id[st.to_storey]
        _stair(ops, body, st, lo.elevation, hi.elevation, storey_entity[lo.id], mats["slab"])
        # The flight arrives through a void in the upper floor slab.
        void = ops(api.root.create_entity, ifc_class="IfcOpeningElement", name=f"Stair void {st.id}")
        _extruded(ops, body, void, box(*st.box), hi.elevation - b.slab - 0.1, b.slab + 0.2)
        ops(api.feature.add_feature, feature=void, element=slab_entity[hi.id])
    return built


def _stair(ops: Ops, body: Any, st: Any, z0: float, z1: float, storey: Any, material: Any) -> None:
    """A straight flight as a stepped solid: profile in the vertical plane of travel, extruded
    across the stair width. Risers within 190 mm (the spec rule), equal goings."""
    from ifcopenshell.util.shape_builder import ShapeBuilder

    rise = z1 - z0
    n = max(1, int(np.ceil(rise / 0.19 - 1e-9)))
    r, g = rise / n, st.length / n
    pts = [(0.0, 0.0)]
    for i in range(n):
        pts += [(i * g, (i + 1) * r), ((i + 1) * g, (i + 1) * r)]
    pts += [(st.length, rise - 0.2), (0.0, 0.0)]
    pts = pts[:-1]
    x0, y0, x1, y1 = st.box
    run, start = {
        "north": ((0.0, 1.0, 0.0), (x0, y0)),
        "south": ((0.0, -1.0, 0.0), (x1, y1)),
        "east": ((1.0, 0.0, 0.0), (x0, y1)),
        "west": ((-1.0, 0.0, 0.0), (x1, y0)),
    }[st.direction]
    across = tuple(float(v) for v in np.cross(run, (0.0, 0.0, 1.0)))  # local z: x × up
    sb = ShapeBuilder(ops.f)
    profile = sb.profile(sb.polyline([(float(a), float(b)) for a, b in pts], closed=True))
    solid = sb.extrude(profile, magnitude=st.width, position=(start[0], start[1], z0), position_z_axis=across, position_x_axis=run)
    rep = sb.get_representation(body, [solid])
    stair = ops(api.root.create_entity, ifc_class="IfcStair", name=f"Stair {st.id}", predefined_type="STRAIGHT_RUN_STAIR")
    ops.log.append({"op": "shape_builder.extrude", "args": {"product": _summ(stair), "risers": n, "riser": round(r, 6), "going": round(g, 6)}, "result": _summ(rep)})
    ops(api.geometry.edit_object_placement, product=stair, matrix=np.eye(4))
    ops(api.geometry.assign_representation, product=stair, representation=rep)
    ops(api.spatial.assign_container, relating_structure=storey, products=[stair])
    ops(api.material.assign_material, products=[stair], type="IfcMaterial", material=material)
    _source(ops, stair, SpecId=st.id, Risers=n, RiserM=round(r, 6), GoingM=round(g, 6))
