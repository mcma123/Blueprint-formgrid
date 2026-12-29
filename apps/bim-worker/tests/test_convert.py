"""Make free-form (Phase 10): a room-based building converted to 2.0 (by design-schema
`buildingToForm`, golden files in fixtures/buildings-converted) builds to the same building:
same room areas, same outer extent, same openings, as the original measured by IfcOpenShell."""
from __future__ import annotations

import json
from pathlib import Path

import pytest

from formgrid_bim.cli import run_build

FIX = Path(__file__).resolve().parents[3] / "packages" / "design-schema" / "fixtures"


def build(tmp: Path, spec: dict) -> dict:
    tmp.mkdir(parents=True, exist_ok=True)
    (tmp / "spec.json").write_text(json.dumps(spec), encoding="utf-8")
    assert run_build(tmp / "spec.json", tmp / "out", 1)["ok"]
    return json.loads((tmp / "out" / "report.json").read_text(encoding="utf-8"))


@pytest.mark.parametrize("name", ["single-storey-openings.json", "three-bedroom-house.json", "two-storey-house.json"])
def test_converted_building_measures_the_same(tmp_path: Path, name: str) -> None:
    v1 = build(tmp_path / "v1", json.loads((FIX / "buildings" / name).read_text(encoding="utf-8")))
    v2 = build(tmp_path / "v2", json.loads((FIX / "buildings-converted" / name).read_text(encoding="utf-8")))
    assert v2["schemaIssues"] == []
    a1 = {s["specId"]: s["netAreaM2"] for s in v1["spaces"]}
    a2 = {s["specId"]: s["netAreaM2"] for s in v2["spaces"]}
    assert a1.keys() == a2.keys()
    for k in a1:
        assert a2[k] == pytest.approx(a1[k], rel=0.005, abs=1e-4), k
    for i in range(3):
        assert v2["bboxMinM"][i] == pytest.approx(v1["bboxMinM"][i], abs=1e-4)
        assert v2["bboxMaxM"][i] == pytest.approx(v1["bboxMaxM"][i], abs=1e-4)
    assert v2["counts"]["IfcDoor"] == v1["counts"]["IfcDoor"]
    assert v2["counts"]["IfcWindow"] == v1["counts"]["IfcWindow"]
    hosted = [o for o in v2["openings"] if not o.get("cut")]
    assert all(o["hostedAlongWall"] and o["hostedVertically"] for o in hosted)
    assert all(f["withinOpening"] for o in hosted for f in o["fillings"])
    # Same material volume: walls, slabs and roofs overlap the same way at their joints.
    def solid(r: dict) -> float:
        return sum(e["volumeM3"] for e in r["elements"] if e["ifcClass"] not in ("IfcDoor", "IfcWindow"))
    assert solid(v2) == pytest.approx(solid(v1), rel=0.03)
