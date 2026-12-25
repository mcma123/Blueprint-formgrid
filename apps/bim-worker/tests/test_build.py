"""Phase 3 reference tests: the IFC is built with ifcopenshell.api, written, re-opened and
measured; expected values are hand-calculated from the centreline convention."""
from __future__ import annotations

import copy
import json
import struct
from pathlib import Path

import ifcopenshell
import pytest

from formgrid_bim.cli import run_build
from formgrid_bim.spec import SpecError, parse

FIXTURES = Path(__file__).resolve().parents[3] / "packages" / "design-schema" / "fixtures" / "buildings"


def load(name: str) -> dict:
    return json.loads((FIXTURES / name).read_text(encoding="utf-8"))


def run(tmp_path: Path, spec: dict) -> tuple[dict, Path]:
    (tmp_path / "spec.json").write_text(json.dumps(spec), encoding="utf-8")
    out = tmp_path / "out"
    result = run_build(tmp_path / "spec.json", out, revision=1)
    assert result["ok"]
    return json.loads((out / "report.json").read_text(encoding="utf-8")), out


def test_single_rectangular_room(tmp_path: Path) -> None:
    r, out = run(tmp_path, load("single-room.json"))
    assert r["ifcSchema"] == "IFC4" and r["lengthUnit"] == "METRE"
    assert r["schemaIssues"] == []
    assert r["counts"]["IfcWall"] == 4 and r["counts"]["IfcSpace"] == 1
    assert r["counts"]["IfcSlab"] == 1 and r["counts"]["IfcRoof"] == 1
    (space,) = r["spaces"]
    # 5.0 x 4.0 to centrelines, 200 mm exterior walls: (5.0 - 0.2) x (4.0 - 0.2)
    assert space["netAreaM2"] == pytest.approx(4.8 * 3.8, abs=1e-6)
    assert space["qtoNetFloorAreaM2"] == pytest.approx(18.24, abs=1e-6)
    assert space["heightM"] == pytest.approx(2.7, abs=1e-9)
    # Outer faces: centreline +- 0.1; slab 0.2 below, roof 0.25 above 2.7.
    assert r["bboxMinM"] == pytest.approx([-0.1, -0.1, -0.2], abs=1e-9)
    assert r["bboxMaxM"] == pytest.approx([5.1, 4.1, 2.95], abs=1e-9)
    # Re-open the written IFC independently: semantic structure is there.
    f = ifcopenshell.open(str(out / "building.ifc"))
    storey = f.by_type("IfcBuildingStorey")[0]
    contained = {e.is_a() for rel in storey.ContainsElements for e in rel.RelatedElements}
    assert {"IfcWall", "IfcSlab", "IfcRoof"} <= contained
    assert any(e.is_a("IfcSpace") for rel in storey.IsDecomposedBy for e in rel.RelatedObjects)


def test_single_storey_with_openings(tmp_path: Path) -> None:
    r, _ = run(tmp_path, load("single-storey-openings.json"))
    assert r["schemaIssues"] == []
    assert r["counts"]["IfcDoor"] == 2 and r["counts"]["IfcWindow"] == 3
    assert r["counts"]["IfcOpeningElement"] == 5
    for o in r["openings"]:
        assert o["hostedAlongWall"] and o["hostedVertically"], o
        assert len(o["fillings"]) == 1 and o["fillings"][0]["withinOpening"], o
    by = {s["specId"]: s["netAreaM2"] for s in r["spaces"]}
    # studio: west/north/south exterior (0.1), east interior (0.05)
    assert by["studio"] == pytest.approx((6.0 - 0.1 - 0.05) * (4.0 - 0.2), abs=1e-6)
    assert by["bath"] == pytest.approx((2.4 - 0.05 - 0.1) * (4.0 - 0.2), abs=1e-6)
    w1 = next(o for o in r["openings"] if o["opening"] == "Opening W1")
    assert w1["widthM"] == pytest.approx(2.4, abs=1e-9) and w1["openingZM"] == pytest.approx([0.7, 2.1], abs=1e-9)
    assert r["overlaps"] == []


def test_three_bedroom_house(tmp_path: Path) -> None:
    r, out = run(tmp_path, load("three-bedroom-house.json"))
    assert r["schemaIssues"] == []
    assert r["counts"]["IfcSpace"] == 8 and r["counts"]["IfcBeam"] == 1
    walls = r["walls"]["gf"]
    assert sum(w["exterior"] for w in walls) == 4  # rectangular footprint
    by = {s["specId"]: s for s in r["spaces"]}
    # garage: south/west exterior (0.115), north/east interior (0.055)
    assert by["garage"]["netAreaM2"] == pytest.approx((6.4 - 0.17) * (6.0 - 0.17), abs=1e-6)
    for sid, planned in r["plannedSpaceAreasM2"].items():
        assert by[sid]["netAreaM2"] == pytest.approx(planned, abs=1e-6)
    assert all(o["hostedAlongWall"] and all(f["withinOpening"] for f in o["fillings"]) for o in r["openings"])
    plan = (out / "plan-gf.svg").read_text(encoding="utf-8")
    for name in ("Double garage", "Bedroom 1", "Bathroom", "36.32 m²", "15630", "11730"):
        assert name in plan
    assert "South elevation" in (out / "elevations.svg").read_text(encoding="utf-8")


def test_glb_uses_the_viewer_frame(tmp_path: Path) -> None:
    _, out = run(tmp_path, load("single-storey-openings.json"))
    b = (out / "model.glb").read_bytes()
    magic, version, total = struct.unpack("<III", b[:12])
    assert magic == 0x46546C67 and version == 2 and total == len(b)
    n = struct.unpack("<I", b[12:16])[0]
    g = json.loads(b[20 : 20 + n])
    root = g["nodes"][0]
    assert root["scale"] == [0.001] * 3 and root["rotation"][0] == pytest.approx(-0.70710678)
    names = [nd["name"] for nd in g["nodes"] if "mesh" in nd]
    assert len(names) == len(set(names)) and "Door D1" in names and "Window W3" in names
    pos = g["accessors"][0]
    assert max(pos["max"]) > 1000  # millimetres


def test_units_are_converted_explicitly(tmp_path: Path) -> None:
    mm = load("single-room.json")
    m = copy.deepcopy(mm)
    m["units"] = "m"
    b = m["building"]
    b["walls"] = {"exteriorThickness": 0.2, "interiorThickness": 0.1}
    b["slab"] = {"thickness": 0.2}
    b["roof"] = {"kind": "flat", "thickness": 0.25}
    st = b["storeys"][0]
    st["height"] = 2.7
    st["rooms"][0].update({"width": 5, "depth": 4})
    assert parse(m).storeys[0].rooms[0].width == parse(mm).storeys[0].rooms[0].width == 5.0
    (tmp_path / "m").mkdir()
    r, _ = run(tmp_path / "m", m)
    assert r["spaces"][0]["netAreaM2"] == pytest.approx(18.24, abs=1e-6)


def test_rejects_disconnected_rooms(tmp_path: Path) -> None:
    spec = load("single-room.json")
    spec["building"]["storeys"][0]["rooms"].append(
        {"id": "shed", "name": "Shed", "type": "storage", "x": 9000, "y": 0, "width": 2000, "depth": 2000}
    )
    with pytest.raises(SpecError, match="connected footprint"):
        run(tmp_path, spec)


def test_rejects_opening_off_the_wall(tmp_path: Path) -> None:
    spec = load("single-room.json")
    spec["building"]["storeys"][0]["openings"] = [
        {"id": "D9", "kind": "door", "room": "room", "side": "south", "offset": 4500, "width": 900, "height": 2100}
    ]
    with pytest.raises(SpecError, match="does not lie on a wall"):
        run(tmp_path, spec)


def test_columns_are_ifc_columns(tmp_path: Path) -> None:
    spec = load("single-room.json")
    spec["building"]["storeys"][0]["structure"] = {"columns": [{"id": "C1", "x": 2500, "y": 2000, "size": 300}]}
    r, _ = run(tmp_path, spec)
    col = next(e for e in r["elements"] if e["ifcClass"] == "IfcColumn")
    assert col["volumeM3"] == pytest.approx(0.3 * 0.3 * 2.7, abs=1e-6)


def test_output_must_stay_in_the_job_directory(tmp_path: Path) -> None:
    (tmp_path / "job").mkdir()
    (tmp_path / "job" / "spec.json").write_text(json.dumps(load("single-room.json")), encoding="utf-8")
    with pytest.raises(SpecError, match="inside the job"):
        run_build(tmp_path / "job" / "spec.json", tmp_path / "elsewhere", revision=1)


def test_shared_edges_meet_despite_float_sums(tmp_path: Path) -> None:
    """4200 + 3400 mm is 7.6000000000000005 m in floating point; the wall between the two
    rooms must still exist (regression: generated layouts lost it)."""
    spec = load("single-room.json")
    spec["building"]["storeys"][0]["rooms"] = [
        {"id": "a", "name": "A", "type": "bedroom", "x": 4200, "y": 0, "width": 3400, "depth": 4000},
        {"id": "b", "name": "B", "type": "bedroom", "x": 7600, "y": 0, "width": 3400, "depth": 4000},
    ]
    r, _ = run(tmp_path, spec)
    walls = r["walls"]["gf"]
    assert sum(w["exterior"] for w in walls) == 4 and sum(not w["exterior"] for w in walls) == 1
    by = {s["specId"]: s["netAreaM2"] for s in r["spaces"]}
    assert by["a"] == pytest.approx((3.4 - 0.1 - 0.05) * 3.8, abs=1e-6)


def test_two_storey_house_with_stair(tmp_path: Path) -> None:
    """Phase 4: two storeys stacked exactly, a straight IfcStair between them, a void in the
    upper slab, and the void taken out of the upper room's floor area."""
    r, out = run(tmp_path, load("two-storey-house.json"))
    assert r["schemaIssues"] == []
    assert r["counts"]["IfcBuildingStorey"] == 2 and r["counts"]["IfcStair"] == 1
    assert [s["elevationM"] for s in r["storeys"]] == [0.0, 2.9]
    (stair,) = r["stairs"]
    assert stair["zMinM"] == pytest.approx(0.0, abs=1e-9) and stair["zMaxM"] == pytest.approx(2.9, abs=1e-9)
    assert stair["risers"] == 16  # 2.9 m / 16 = 181 mm <= 190 mm
    void = next(o for o in r["openings"] if o["opening"] == "Stair void S1")
    assert void["host"] == "Floor slab First floor" and void["hostedAlongWall"] and void["hostedVertically"]
    by = {s["specId"]: s["netAreaM2"] for s in r["spaces"]}
    assert by["stair_1"] == pytest.approx(by["stair"] - 1.0 * 4.0, abs=1e-6)
    assert r["bboxMaxM"][2] == pytest.approx(2.9 + 2.7 + 0.25, abs=1e-9)
    assert (out / "plan-l1.svg").read_text(encoding="utf-8").count("VOID") == 1
