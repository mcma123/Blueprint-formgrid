"""Phase 0 smoke test: IfcOpenShell can build, serialise, re-read and mesh a minimal IFC4 model.

Mirrors docs/engine-integration/ifcopenshell/spikes/single_room.py with assertions.
"""
from pathlib import Path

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
import pytest
from shapely.geometry import Polygon

L, W, H, T = 5.0, 4.0, 2.7, 0.2  # metres


@pytest.fixture(scope="module")
def room_ifc(tmp_path_factory: pytest.TempPathFactory) -> Path:
    f = ifcopenshell.api.project.create_file(version="IFC4")
    project = ifcopenshell.api.root.create_entity(f, ifc_class="IfcProject", name="smoke")
    ifcopenshell.api.unit.assign_unit(f)
    model = ifcopenshell.api.context.add_context(f, context_type="Model")
    body = ifcopenshell.api.context.add_context(
        f, context_type="Model", context_identifier="Body", target_view="MODEL_VIEW", parent=model)
    site = ifcopenshell.api.root.create_entity(f, ifc_class="IfcSite", name="Site")
    building = ifcopenshell.api.root.create_entity(f, ifc_class="IfcBuilding", name="Building")
    storey = ifcopenshell.api.root.create_entity(f, ifc_class="IfcBuildingStorey", name="GF")
    ifcopenshell.api.aggregate.assign_object(f, relating_object=project, products=[site])
    ifcopenshell.api.aggregate.assign_object(f, relating_object=site, products=[building])
    ifcopenshell.api.aggregate.assign_object(f, relating_object=building, products=[storey])
    corners = [(0.0, 0.0), (L, 0.0), (L, W), (0.0, W)]
    walls = []
    for i in range(4):
        wall = ifcopenshell.api.root.create_entity(f, ifc_class="IfcWall", name=f"Wall {i + 1}")
        rep = ifcopenshell.api.geometry.create_2pt_wall(
            f, element=wall, context=body, p1=corners[i], p2=corners[(i + 1) % 4],
            elevation=0.0, height=H, thickness=T)
        ifcopenshell.api.geometry.assign_representation(f, product=wall, representation=rep)
        ifcopenshell.api.spatial.assign_container(f, relating_structure=storey, products=[wall])
        walls.append(wall)
    opening = ifcopenshell.api.root.create_entity(f, ifc_class="IfcOpeningElement")
    o_rep = ifcopenshell.api.geometry.add_wall_representation(
        f, context=body, length=0.9, height=2.1, thickness=T * 3)
    ifcopenshell.api.geometry.assign_representation(f, product=opening, representation=o_rep)
    ifcopenshell.api.geometry.edit_object_placement(
        f, product=opening,
        matrix=ifcopenshell.util.placement.a2p([2.0, -T * 1.5, 0.0], [0, 0, 1], [1, 0, 0]))
    ifcopenshell.api.feature.add_feature(f, feature=opening, element=walls[0])
    space = ifcopenshell.api.root.create_entity(f, ifc_class="IfcSpace", name="Room 1")
    ifcopenshell.api.aggregate.assign_object(f, relating_object=storey, products=[space])
    out = tmp_path_factory.mktemp("ifc") / "room.ifc"
    f.write(str(out))
    return out


def test_spatial_hierarchy_round_trips(room_ifc: Path) -> None:
    g = ifcopenshell.open(str(room_ifc))
    assert g.schema == "IFC4"
    for cls, n in {"IfcProject": 1, "IfcSite": 1, "IfcBuilding": 1, "IfcBuildingStorey": 1,
                   "IfcWall": 4, "IfcSpace": 1, "IfcOpeningElement": 1}.items():
        assert len(g.by_type(cls)) == n, cls
    storey = g.by_type("IfcBuildingStorey")[0]
    contained = [e for rel in storey.ContainsElements for e in rel.RelatedElements]
    assert {e.Name for e in contained} == {"Wall 1", "Wall 2", "Wall 3", "Wall 4"}


def test_opening_voids_its_host_wall(room_ifc: Path) -> None:
    g = ifcopenshell.open(str(room_ifc))
    settings = ifcopenshell.geom.settings()
    volumes = {w.Name: ifcopenshell.util.shape.get_volume(
        ifcopenshell.geom.create_shape(settings, w).geometry) for w in g.by_type("IfcWall")}
    assert volumes["Wall 3"] == pytest.approx(L * T * H, abs=1e-6)
    assert volumes["Wall 1"] == pytest.approx(L * T * H - 0.9 * 2.1 * T, abs=1e-6)
    rel = g.by_type("IfcRelVoidsElement")[0]
    assert rel.RelatingBuildingElement.Name == "Wall 1"


def test_floor_area_with_shapely() -> None:
    inner = Polygon([(T / 2, T / 2), (L - T / 2, T / 2), (L - T / 2, W - T / 2), (T / 2, W - T / 2)])
    assert inner.area == pytest.approx((L - T) * (W - T))
