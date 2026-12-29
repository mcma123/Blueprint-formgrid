"""Measure a written IFC file through IfcOpenShell's geometry kernel.

Everything here is read back from the serialised file (not from the build step's memory), so
the numbers describe the authoritative model: areas from IfcSpace geometry, opening extents
from the opening solids, schema conformance from ifcopenshell.validate. Pass/fail decisions
are made by packages/geometry-validation (TypeScript) from this report.
"""
from __future__ import annotations

import logging
from dataclasses import dataclass
from itertools import combinations
from typing import Any

import ifcopenshell
import ifcopenshell.geom
import ifcopenshell.util.element
import ifcopenshell.util.placement
import ifcopenshell.validate
import numpy as np
from shapely.geometry import Polygon
from shapely.ops import unary_union

PHYSICAL = (
    "IfcWall",
    "IfcSlab",
    "IfcRoof",
    "IfcDoor",
    "IfcWindow",
    "IfcColumn",
    "IfcBeam",
    "IfcStair",
    # Free-form buildings (schemaVersion 2.0)
    "IfcMember",
    "IfcPlate",
    "IfcCovering",
    "IfcRailing",
    "IfcBuildingElementProxy",
)
TOL = 1e-4  # metres


@dataclass
class Mesh:
    element: Any
    ifc_class: str
    name: str
    storey: str
    spec_id: str | None
    verts: np.ndarray  # (n, 3) metres, world
    faces: np.ndarray  # (m, 3)

    def footprint(self) -> Polygon:
        tris = [Polygon(self.verts[f][:, :2]) for f in self.faces]
        return unary_union([t for t in tris if t.area > 1e-12])

    def volume(self) -> float:
        v = self.verts[self.faces]
        return float(abs(np.einsum("ij,ij->i", v[:, 0], np.cross(v[:, 1], v[:, 2])).sum()) / 6.0)


def _settings() -> ifcopenshell.geom.settings:
    s = ifcopenshell.geom.settings()
    s.set("use-world-coords", True)
    return s


def _mesh(f: ifcopenshell.file, element: Any, shape: Any) -> Mesh:
    container = ifcopenshell.util.element.get_container(element) or ifcopenshell.util.element.get_aggregate(element)
    src = ifcopenshell.util.element.get_pset(element, "FORMGRID_Source") or {}
    return Mesh(
        element=element,
        ifc_class=element.is_a(),
        name=element.Name or element.GlobalId,
        storey=container.Name if container is not None else "",
        spec_id=src.get("SpecId"),
        verts=np.array(shape.geometry.verts, dtype=float).reshape(-1, 3),
        faces=np.array(shape.geometry.faces, dtype=int).reshape(-1, 3),
    )


def meshes(f: ifcopenshell.file) -> list[Mesh]:
    """All products with body geometry (openings are subtracted from their walls here)."""
    out: list[Mesh] = []
    it = ifcopenshell.geom.iterator(_settings(), f)
    if it.initialize():
        while True:
            shape = it.get()
            out.append(_mesh(f, f.by_id(shape.id), shape))
            if not it.next():
                break
    return out


def _axis(element: Any) -> np.ndarray:
    m = ifcopenshell.util.placement.get_local_placement(element.ObjectPlacement)
    return np.array(m[:3, 0], dtype=float)


def _interval(verts: np.ndarray, axis: np.ndarray) -> tuple[float, float]:
    p = verts @ axis
    return float(p.min()), float(p.max())


def _inside(inner: tuple[float, float], outer: tuple[float, float]) -> bool:
    return inner[0] >= outer[0] - TOL and inner[1] <= outer[1] + TOL


def _length_unit(f: ifcopenshell.file) -> str:
    for u in f.by_type("IfcSIUnit"):
        if u.UnitType == "LENGTHUNIT":
            return f"{u.Prefix or ''}{u.Name}"
    return "unknown"


def _schema_issues(path: str) -> list[str]:
    logger = ifcopenshell.validate.json_logger()
    ifcopenshell.validate.validate(path, logger)
    issues = []
    for s in logger.statements:
        level = s.get("level", "")
        if str(level).lower() in ("error", "critical") or level == logging.ERROR:
            issues.append(str(s.get("message", s))[:300])
    return issues


def measure(path: str) -> tuple[dict[str, Any], list[Mesh]]:
    f = ifcopenshell.open(path)
    ms = meshes(f)
    by_id = {m.element.id(): m for m in ms}
    s = _settings()

    spaces = []
    for m in ms:
        if m.ifc_class != "IfcSpace":
            continue
        fp = m.footprint()
        qto = ifcopenshell.util.element.get_pset(m.element, "Qto_SpaceBaseQuantities") or {}
        zs = m.verts[:, 2]
        spaces.append(
            {
                "globalId": m.element.GlobalId,
                "specId": m.spec_id,
                "name": m.name,
                "type": m.element.LongName,
                "storey": m.storey,
                "netAreaM2": round(fp.area, 6),
                "qtoNetFloorAreaM2": qto.get("NetFloorArea"),
                "heightM": round(float(zs.max() - zs.min()), 6),
                "outline": [[round(x, 4), round(y, 4)] for x, y in list(fp.exterior.coords)[:-1]] if fp.geom_type == "Polygon" else [],
                "_poly": fp,
            }
        )
    overlaps = []
    for a, b in combinations(spaces, 2):
        if a["storey"] != b["storey"]:
            continue
        area = a["_poly"].intersection(b["_poly"]).area
        if area > 1e-6:
            overlaps.append({"a": a["specId"], "b": b["specId"], "areaM2": round(area, 6)})
    for sp in spaces:
        del sp["_poly"]

    openings = []
    for rel in f.by_type("IfcRelVoidsElement"):
        wall, op = rel.RelatingBuildingElement, rel.RelatedOpeningElement
        wall_mesh = by_id.get(wall.id())
        kind = (ifcopenshell.util.element.get_pset(op, "FORMGRID_Source") or {}).get("Kind")
        if kind == "cut":
            # A free-form cut shapes its host (concave form, oculus); it hosts nothing.
            openings.append({"opening": op.Name, "host": wall.Name, "cut": True, "fillings": [], "hostedAlongWall": True, "hostedVertically": True})
            continue
        op_shape = ifcopenshell.geom.create_shape(s, op)
        op_verts = np.array(op_shape.geometry.verts, dtype=float).reshape(-1, 3)
        fills = [r.RelatedBuildingElement for r in op.HasFillings or []]
        entry: dict[str, Any] = {
            "opening": op.Name,
            "host": wall.Name,
            "fillings": [],
            "hostedAlongWall": False,
            "hostedVertically": False,
        }
        if wall_mesh is not None and wall.is_a("IfcSlab"):
            # A floor void: inside the slab in plan, and cutting through its whole depth.
            xs, ys = (0, 1)
            o_min, o_max = op_verts.min(axis=0), op_verts.max(axis=0)
            s_min, s_max = wall_mesh.verts.min(axis=0), wall_mesh.verts.max(axis=0)
            entry.update(
                {
                    "hostedAlongWall": bool(all(o_min[i] >= s_min[i] - TOL and o_max[i] <= s_max[i] + TOL for i in (xs, ys))),
                    "hostedVertically": bool(o_min[2] <= s_min[2] + TOL and o_max[2] >= s_max[2] - TOL),
                    "widthM": round(float(o_max[0] - o_min[0]), 6),
                    "heightM": round(float(o_max[1] - o_min[1]), 6),
                }
            )
        elif wall_mesh is not None:
            # Free-form walls may curve: measure along the opening's own run (tangent there).
            axis = _axis(op) if kind == "form-opening" else _axis(wall)
            z = np.array([0.0, 0.0, 1.0])
            w_run, o_run = _interval(wall_mesh.verts, axis), _interval(op_verts, axis)
            w_z, o_z = _interval(wall_mesh.verts, z), _interval(op_verts, z)
            entry.update(
                {
                    "hostedAlongWall": _inside(o_run, w_run),
                    "hostedVertically": _inside(o_z, w_z),
                    "openingRunM": [round(x, 4) for x in o_run],
                    "wallRunM": [round(x, 4) for x in w_run],
                    "openingZM": [round(x, 4) for x in o_z],
                    "wallZM": [round(x, 4) for x in w_z],
                    "widthM": round(o_run[1] - o_run[0], 6),
                    "heightM": round(o_z[1] - o_z[0], 6),
                }
            )
            for fill in fills:
                fm = by_id.get(fill.id())
                if fm is None:
                    entry["fillings"].append({"name": fill.Name, "ifcClass": fill.is_a(), "withinOpening": False})
                    continue
                f_run, f_z = _interval(fm.verts, axis), _interval(fm.verts, z)
                entry["fillings"].append(
                    {
                        "name": fill.Name,
                        "ifcClass": fill.is_a(),
                        "specId": fm.spec_id,
                        "withinOpening": _inside(f_run, o_run) and _inside(f_z, o_z),
                    }
                )
        openings.append(entry)

    physical = [m for m in ms if m.ifc_class in PHYSICAL]
    allv = np.vstack([m.verts for m in physical]) if physical else np.zeros((1, 3))
    counts: dict[str, int] = {}
    for cls in (*PHYSICAL, "IfcSpace", "IfcOpeningElement", "IfcBuildingStorey", "IfcBuilding", "IfcSite", "IfcProject"):
        counts[cls] = len(f.by_type(cls))
    materials = {}
    for m in physical:
        mat = ifcopenshell.util.element.get_material(m.element)
        materials[m.name] = mat.Name if mat is not None and hasattr(mat, "Name") else None

    report = {
        "ifcSchema": f.schema,
        "ifcopenshellVersion": ifcopenshell.version,
        "lengthUnit": _length_unit(f),
        "storeys": [
            {"name": st.Name, "elevationM": st.Elevation, "specId": (ifcopenshell.util.element.get_pset(st, "FORMGRID_Source") or {}).get("SpecId")}
            for st in f.by_type("IfcBuildingStorey")
        ],
        "counts": counts,
        "spaces": spaces,
        "overlaps": overlaps,
        "openings": openings,
        "materials": materials,
        "elements": [
            {
                "name": m.name,
                "ifcClass": m.ifc_class,
                "globalId": m.element.GlobalId,
                "storey": m.storey,
                "specId": m.spec_id,
                "volumeM3": round(m.volume(), 6),
            }
            for m in physical
        ],
        "stairs": [
            {
                "specId": m.spec_id,
                "name": m.name,
                "storey": m.storey,
                "zMinM": round(float(m.verts[:, 2].min()), 6),
                "zMaxM": round(float(m.verts[:, 2].max()), 6),
                "risers": (ifcopenshell.util.element.get_pset(m.element, "FORMGRID_Source") or {}).get("Risers"),
            }
            for m in physical
            if m.ifc_class == "IfcStair"
        ],
        "bboxMinM": [round(float(x), 6) for x in allv.min(axis=0)],
        "bboxMaxM": [round(float(x), 6) for x in allv.max(axis=0)],
        "physicalVolumeM3": round(sum(m.volume() for m in physical), 6),
        "schemaIssues": _schema_issues(path),
    }
    return report, ms
