"""Free-form buildings (schemaVersion 2.0) to IFC4, with the official ifcopenshell.api only.

The agent (or user) authors every element: walls along curved or straight centrelines,
extruded outlines, revolved profiles (domes, drums, cones, concave shells), lofts through
horizontal sections, and cuts. This module turns each into one IFC element; nothing is laid
out by rule. Lengths are metres; an element's z values are relative to its level's elevation.
Every API call goes into the same operation log as the room-based builder (build.Ops).
"""
from __future__ import annotations

from typing import Any

import ifcopenshell
import ifcopenshell.util.placement
import numpy as np
from shapely.geometry import Polygon, box

from .build import Built, Ops, _extruded, _qto, _source, _stair, _summ, api
from .form_geom import (
    FormError,
    dome_profile,
    loft_mesh,
    outline_points,
    path_length,
    point_along,
    polygon,
    revolve_mesh,
    wall_polygon,
)
from .spec import Stair

ROLE_CLASS = {
    "wall": ("IfcWall", "SOLIDWALL"),
    "slab": ("IfcSlab", "FLOOR"),
    "roof": ("IfcRoof", "FREEFORM"),
    "column": ("IfcColumn", "COLUMN"),
    "beam": ("IfcBeam", "BEAM"),
    "member": ("IfcMember", "MEMBER"),
    "plate": ("IfcPlate", "SHEET"),
    "covering": ("IfcCovering", "CLADDING"),
    "railing": ("IfcRailing", "GUARDRAIL"),
    "proxy": ("IfcBuildingElementProxy", "ELEMENT"),
}
DEFAULT_MATERIAL = {
    "wall": "Masonry",
    "slab": "Concrete",
    "roof": "Concrete",
    "column": "Concrete",
    "beam": "Steel",
    "member": "Steel",
    "plate": "Steel",
    "covering": "Render",
    "railing": "Steel",
    "proxy": "Concrete",
    "door": "Timber",
    "window": "Glass",
    "stair": "Concrete",
}


def _num(v: Any, what: str, positive: bool = False) -> float:
    if isinstance(v, bool) or not isinstance(v, (int, float)) or v != v or abs(v) == float("inf"):
        raise FormError(f"{what} must be a finite number")
    if positive and v <= 0:
        raise FormError(f"{what} must be greater than zero")
    return float(v)


def _mesh_rep(ops: Ops, body: Any, product: Any, verts: np.ndarray, faces: list[list[int]], what: str) -> None:
    from ifcopenshell.util.shape_builder import ShapeBuilder

    sb = ShapeBuilder(ops.f)
    item = sb.mesh([tuple(map(float, v)) for v in verts], faces)
    rep = sb.get_representation(body, [item])
    ops.log.append({"op": "shape_builder.mesh", "args": {"product": _summ(product), "what": what, "vertices": len(verts), "faces": len(faces)}, "result": _summ(rep)})
    ops(api.geometry.edit_object_placement, product=product, matrix=np.eye(4))
    ops(api.geometry.assign_representation, product=product, representation=rep)


def _shape(ops: Ops, body: Any, product: Any, g: dict[str, Any], z0: float) -> dict[str, float]:
    """Give `product` the body of geometry `g`; returns planned quantities (metres)."""
    t = g["type"]
    if t == "wall":
        th = _num(g["thickness"], "wall thickness", True)
        h = _num(g["height"], "wall height", True)
        poly = wall_polygon(g["path"], th)
        _extruded(ops, body, product, poly, z0 + _num(g.get("base", 0), "wall base"), h)
        return {"Length": path_length(g["path"]), "Height": h, "Width": th, "Volume": poly.area * h}
    if t == "extrusion":
        h = _num(g["height"], "extrusion height", True)
        poly = polygon(g["outline"], g.get("holes") or [])
        _extruded(ops, body, product, poly, z0 + _num(g.get("base", 0), "extrusion base"), h)
        return {"Area": poly.area, "Height": h, "Volume": poly.area * h}
    if t == "box":
        lo, hi = [list(map(float, g["min"])), list(map(float, g["max"]))]
        if not all(b > a for a, b in zip(lo, hi)):
            raise FormError("a box needs max > min on every axis")
        poly = box(lo[0], lo[1], hi[0], hi[1])
        _extruded(ops, body, product, poly, z0 + lo[2], hi[2] - lo[2])
        return {"Volume": poly.area * (hi[2] - lo[2])}
    if t in ("revolution", "dome"):
        c = tuple(map(float, g["center"]))
        if t == "dome":
            radius = _num(g["radius"], "dome radius", True)
            rise = _num(g.get("rise", radius), "dome rise", True)
            prof = dome_profile(radius, rise, _num(g["thickness"], "dome thickness", True))
            angle, start = 360.0, 0.0
        else:
            prof = outline_points(g["profile"])
            angle = _num(g.get("angle", 360), "revolution angle", True)
            start = _num(g.get("startAngle", 0), "revolution start angle")
        verts, faces = revolve_mesh(prof, c, z0 + _num(g.get("base", 0), "base"), angle, start)  # type: ignore[arg-type]
        _mesh_rep(ops, body, product, verts, faces, t)
        return {}
    if t == "loft":
        secs = [(z0 + _num(s["z"], "loft section z"), outline_points(s["outline"])) for s in g["sections"]]
        if any(b[0] <= a[0] for a, b in zip(secs, secs[1:])):
            raise FormError("loft sections must rise strictly")
        verts, faces = loft_mesh(secs)
        _mesh_rep(ops, body, product, verts, faces, "loft")
        return {}
    raise FormError(f"unknown geometry type {t!r}")


def build_form(raw: dict[str, Any]) -> Built:
    b = raw.get("building") or {}
    f = api.project.create_file(version="IFC4")
    ops = Ops(f)
    name = str(raw.get("name", "Building"))[:120]
    project = ops(api.root.create_entity, ifc_class="IfcProject", name=name)
    ops(api.unit.assign_unit, units=[ops(api.unit.add_si_unit, unit_type=u) for u in ("LENGTHUNIT", "AREAUNIT", "VOLUMEUNIT")])
    model = ops(api.context.add_context, context_type="Model")
    body = ops(api.context.add_context, context_type="Model", context_identifier="Body", target_view="MODEL_VIEW", parent=model)
    site = ops(api.root.create_entity, ifc_class="IfcSite", name=str((raw.get("site") or {}).get("name", "Site"))[:120])
    building = ops(api.root.create_entity, ifc_class="IfcBuilding", name=str(b.get("name", name))[:120])
    ops(api.aggregate.assign_object, relating_object=project, products=[site])
    ops(api.aggregate.assign_object, relating_object=site, products=[building])
    built = Built(file=f, operations=ops.log)

    mats: dict[str, Any] = {}

    def material(product: Any, mname: str) -> None:
        if mname not in mats:
            mats[mname] = ops(api.material.add_material, name=mname[:80])
        ops(api.material.assign_material, products=[product], type="IfcMaterial", material=mats[mname])

    levels: dict[str, dict[str, Any]] = {}
    storey: dict[str, Any] = {}
    for lv in b.get("levels") or []:
        levels[lv["id"]] = lv
        st = ops(api.root.create_entity, ifc_class="IfcBuildingStorey", name=str(lv["name"])[:80])
        ops(api.attribute.edit_attributes, product=st, attributes={"Elevation": _num(lv.get("elevation", 0), "level elevation")})
        ops(api.aggregate.assign_object, relating_object=building, products=[st])
        _source(ops, st, SpecId=lv["id"])
        storey[lv["id"]] = st
    if not levels:
        raise FormError("a building needs at least one level")

    def z_of(level: str) -> float:
        if level not in levels:
            raise FormError(f"unknown level {level!r}")
        return float(levels[level].get("elevation", 0))

    entity: dict[str, Any] = {}
    elements: dict[str, dict[str, Any]] = {}
    for el in b.get("elements") or []:
        role = el["role"]
        if role not in ROLE_CLASS:
            raise FormError(f"element {el['id']}: unknown role {role!r}")
        cls, ptype = ROLE_CLASS[role]
        g = el["geometry"]
        if role == "roof" and g["type"] == "dome":
            ptype = "DOME_ROOF"
        z0 = z_of(el["level"])
        product = ops(api.root.create_entity, ifc_class=cls, name=str(el.get("name") or el["id"])[:120], predefined_type=ptype)
        try:
            q = _shape(ops, body, product, g, z0)
        except FormError as e:
            raise FormError(f"element {el['id']} ({g['type']}): {e}") from e
        ops(api.spatial.assign_container, relating_structure=storey[el["level"]], products=[product])
        material(product, str(el.get("material") or DEFAULT_MATERIAL[role]))
        if role == "wall" and q:
            _qto(ops, product, "Qto_WallBaseQuantities", Length=q["Length"], Height=q["Height"], Width=q["Width"])
        _source(ops, product, SpecId=el["id"], Kind="form", Geometry=g["type"])
        entity[el["id"]] = product
        elements[el["id"]] = el
        for k, cut in enumerate(el.get("cuts") or []):
            void = ops(api.root.create_entity, ifc_class="IfcOpeningElement", name=f"Cut {el['id']} {k + 1}")
            try:
                _shape(ops, body, void, cut, z0)
            except FormError as e:
                raise FormError(f"element {el['id']} cut {k + 1}: {e}") from e
            ops(api.feature.add_feature, feature=void, element=product)
            _source(ops, void, SpecId=f"{el['id']}#cut{k + 1}", Kind="cut")

    for o in b.get("openings") or []:
        host = elements.get(o["host"])
        if host is None or host["geometry"]["type"] != "wall":
            raise FormError(f"opening {o['id']}: its host must be a wall element")
        g = host["geometry"]
        t = float(g["thickness"])
        w, h = _num(o["width"], "opening width", True), _num(o["height"], "opening height", True)
        sill = _num(o.get("sill", 0.9 if o["kind"] == "window" else 0), "opening sill")
        d = _num(o["distance"], "opening distance")
        if d - w / 2 < -1e-9 or d + w / 2 > path_length(g["path"]) + 1e-9:
            raise FormError(f"opening {o['id']}: it does not fit along its wall")
        (px, py), (ux, uy) = point_along(g["path"], d)
        lx, ly = -uy, ux
        sx, sy = px - ux * w / 2, py - uy * w / 2
        z = z_of(host["level"]) + float(g.get("base", 0)) + sill
        opening = ops(api.root.create_entity, ifc_class="IfcOpeningElement", name=f"Opening {o['id']}")
        rep = ops(api.geometry.add_wall_representation, context=body, length=w, height=h, thickness=t * 3)
        ops(api.geometry.assign_representation, product=opening, representation=rep)
        ops(api.geometry.edit_object_placement, product=opening, matrix=ifcopenshell.util.placement.a2p([sx - lx * 1.5 * t, sy - ly * 1.5 * t, z], [0, 0, 1], [ux, uy, 0]))
        ops(api.feature.add_feature, feature=opening, element=entity[o["host"]])
        _source(ops, opening, SpecId=o["id"], Kind="form-opening")
        cls = "IfcDoor" if o["kind"] == "door" else "IfcWindow"
        fill = ops(api.root.create_entity, ifc_class=cls, name=f"{o['kind'].title()} {o['id']}", predefined_type=o["kind"].upper())
        if o["kind"] == "door":
            f_rep = ops(
                api.geometry.add_door_representation,
                context=body,
                overall_height=h,
                overall_width=w,
                lining_properties={"LiningDepth": t, "LiningThickness": 0.05, "CasingThickness": 0.0, "CasingDepth": 0.0, "ThresholdThickness": 0.0, "ThresholdDepth": 0.0, "LiningToPanelOffsetY": t / 2},
                panel_properties={"PanelDepth": 0.04},
            )
        else:
            f_rep = ops(api.geometry.add_window_representation, context=body, overall_height=h, overall_width=w)
        ops(api.geometry.assign_representation, product=fill, representation=f_rep)
        ops(api.attribute.edit_attributes, product=fill, attributes={"OverallHeight": h, "OverallWidth": w})
        ops(api.geometry.edit_object_placement, product=fill, matrix=ifcopenshell.util.placement.a2p([sx - lx * t / 2, sy - ly * t / 2, z], [0, 0, 1], [ux, uy, 0]))
        ops(api.feature.add_filling, opening=opening, element=fill)
        ops(api.spatial.assign_container, relating_structure=storey[host["level"]], products=[fill])
        material(fill, DEFAULT_MATERIAL[o["kind"]])
        _source(ops, fill, SpecId=o["id"], Host=o["host"])

    for sp in b.get("spaces") or []:
        lv = levels.get(sp["level"])
        if lv is None:
            raise FormError(f"space {sp['id']}: unknown level {sp['level']!r}")
        poly: Polygon = polygon(sp["outline"], sp.get("holes") or [])
        h = _num(sp.get("height", lv["height"]), "space height", True)
        space = ops(api.root.create_entity, ifc_class="IfcSpace", name=str(sp["name"])[:80], predefined_type="INTERNAL")
        ops(api.attribute.edit_attributes, product=space, attributes={"LongName": sp.get("type", "other")})
        ops(api.aggregate.assign_object, relating_object=storey[sp["level"]], products=[space])
        _extruded(ops, body, space, poly, z_of(sp["level"]), h)
        _qto(ops, space, "Qto_SpaceBaseQuantities", NetFloorArea=poly.area, Height=h)
        _source(ops, space, SpecId=sp["id"], RoomType=sp.get("type", "other"))
        built.planned_space_areas[sp["id"]] = poly.area

    stair_mat = None
    for st in b.get("stairs") or []:
        lo, hi = levels.get(st["from"]), levels.get(st["to"])
        if lo is None or hi is None:
            raise FormError(f"stair {st['id']}: unknown level")
        s = Stair(id=st["id"], from_storey=st["from"], to_storey=st["to"], x=float(st["x"]), y=float(st["y"]), width=float(st["width"]), length=float(st["length"]), direction=st["direction"])
        if stair_mat is None:
            stair_mat = ops(api.material.add_material, name=DEFAULT_MATERIAL["stair"])
        _stair(ops, body, s, float(lo.get("elevation", 0)), float(hi.get("elevation", 0)), storey[st["from"]], stair_mat)
    return built

