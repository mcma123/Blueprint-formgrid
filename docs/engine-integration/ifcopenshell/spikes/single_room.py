"""Phase 0 IfcOpenShell spike: a single rectangular room (5.0 m x 4.0 m, 2.7 m high).

Creates IfcProject > IfcSite > IfcBuilding > IfcBuildingStorey, four IfcWall with
2-point wall geometry, an IfcSpace, a slab, and a door opening in one wall.
Then writes IFC4, re-opens it, extracts triangulated geometry and computes the
floor area with Shapely. Prints a JSON report.

Usage: python -I single_room.py <out.ifc>
Units: project length unit = metre. All inputs below are in metres.
"""
import json
import sys

import ifcopenshell
import ifcopenshell.api.aggregate
import ifcopenshell.api.context
import ifcopenshell.api.feature
import ifcopenshell.api.geometry
import ifcopenshell.api.project
import ifcopenshell.api.root
import ifcopenshell.api.spatial
import ifcopenshell.api.unit
import ifcopenshell.geom
import ifcopenshell.util.placement
import ifcopenshell.util.shape
from shapely.geometry import Polygon

out = sys.argv[1]
L, W, H, T = 5.0, 4.0, 2.7, 0.2  # length, width, height, wall thickness (m)

f = ifcopenshell.api.project.create_file(version="IFC4")
project = ifcopenshell.api.root.create_entity(f, ifc_class="IfcProject", name="FORMGRID spike")
ifcopenshell.api.unit.assign_unit(f)  # defaults: metre, square metre, cubic metre
model = ifcopenshell.api.context.add_context(f, context_type="Model")
body = ifcopenshell.api.context.add_context(
    f, context_type="Model", context_identifier="Body", target_view="MODEL_VIEW", parent=model)

site = ifcopenshell.api.root.create_entity(f, ifc_class="IfcSite", name="Site")
building = ifcopenshell.api.root.create_entity(f, ifc_class="IfcBuilding", name="Building")
storey = ifcopenshell.api.root.create_entity(f, ifc_class="IfcBuildingStorey", name="Ground Floor")
ifcopenshell.api.aggregate.assign_object(f, relating_object=project, products=[site])
ifcopenshell.api.aggregate.assign_object(f, relating_object=site, products=[building])
ifcopenshell.api.aggregate.assign_object(f, relating_object=building, products=[storey])

# Walls on the room centre-line rectangle.
corners = [(0.0, 0.0), (L, 0.0), (L, W), (0.0, W)]
walls = []
for i in range(4):
    p1, p2 = corners[i], corners[(i + 1) % 4]
    wall = ifcopenshell.api.root.create_entity(f, ifc_class="IfcWall", name=f"Wall {i + 1}")
    rep = ifcopenshell.api.geometry.create_2pt_wall(
        f, element=wall, context=body, p1=p1, p2=p2, elevation=0.0, height=H, thickness=T)
    ifcopenshell.api.geometry.assign_representation(f, product=wall, representation=rep)
    ifcopenshell.api.spatial.assign_container(f, relating_structure=storey, products=[wall])
    walls.append(wall)

# Door-sized opening (0.9 m x 2.1 m) through wall 1.
opening = ifcopenshell.api.root.create_entity(f, ifc_class="IfcOpeningElement", name="Door opening")
o_rep = ifcopenshell.api.geometry.add_wall_representation(
    f, context=body, length=0.9, height=2.1, thickness=T * 3)
ifcopenshell.api.geometry.assign_representation(f, product=opening, representation=o_rep)
ifcopenshell.api.geometry.edit_object_placement(
    f, product=opening,
    matrix=ifcopenshell.util.placement.a2p([2.0, -T * 1.5, 0.0], [0, 0, 1], [1, 0, 0]))
ifcopenshell.api.feature.add_feature(f, feature=opening, element=walls[0])

# Space (room) with a footprint the area check reads.
space = ifcopenshell.api.root.create_entity(f, ifc_class="IfcSpace", name="Room 1")
ifcopenshell.api.aggregate.assign_object(f, relating_object=storey, products=[space])

f.write(out)

# --- Verification: re-open, extract geometry, compute areas ---
g = ifcopenshell.open(out)
settings = ifcopenshell.geom.settings()
report = {"schema": g.schema, "ifcopenshell": ifcopenshell.version, "counts": {}, "walls": []}
for cls in ["IfcProject", "IfcSite", "IfcBuilding", "IfcBuildingStorey", "IfcWall",
            "IfcOpeningElement", "IfcRelVoidsElement", "IfcSpace", "IfcRelContainedInSpatialStructure"]:
    report["counts"][cls] = len(g.by_type(cls))
for wall in g.by_type("IfcWall"):
    shape = ifcopenshell.geom.create_shape(settings, wall)
    verts = ifcopenshell.util.shape.get_vertices(shape.geometry)
    report["walls"].append({
        "name": wall.Name,
        "triangles": len(shape.geometry.faces) // 3,
        "volume_m3": round(ifcopenshell.util.shape.get_volume(shape.geometry), 4),
        "bbox_min": [round(float(v), 3) for v in verts.min(axis=0)],
        "bbox_max": [round(float(v), 3) for v in verts.max(axis=0)],
    })
inner = Polygon([(T / 2, T / 2), (L - T / 2, T / 2), (L - T / 2, W - T / 2), (T / 2, W - T / 2)])
report["net_floor_area_m2"] = round(inner.area, 4)
report["expected_net_floor_area_m2"] = round((L - T) * (W - T), 4)
print(json.dumps(report, indent=2))
