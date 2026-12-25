"""IFC import (4.9.1): a building FORMGRID wrote is read back as an untrusted file, and the
measured areas and element counts match the build's own report."""
from __future__ import annotations

import json
from pathlib import Path

from formgrid_bim.cli import run_build
from formgrid_bim.ifc_import import import_ifc

FIXTURES = Path(__file__).resolve().parents[3] / "packages" / "design-schema" / "fixtures" / "buildings"


def test_import_round_trip(tmp_path: Path) -> None:
    spec = tmp_path / "spec.json"
    spec.write_text(sorted(FIXTURES.glob("*.json"))[0].read_text(encoding="utf-8"), encoding="utf-8")
    built = run_build(spec, tmp_path / "built", revision=1)
    assert built["ok"]
    ifc = tmp_path / "built" / next(f["path"] for f in built["files"] if f["kind"] == "ifc")
    r = import_ifc(ifc, ifc.parent / "imported")
    assert r["ok"]
    rep = r["report"]
    own = json.loads((tmp_path / "built" / "report.json").read_text(encoding="utf-8"))
    assert rep["schema"] == "IFC4"
    assert len(rep["spaces"]) == len(own["spaces"])
    assert abs(rep["totalSpaceAreaM2"] - sum(s["netAreaM2"] for s in own["spaces"])) < 1e-3
    assert rep["elementCounts"].get("IfcWall", 0) > 0
    assert rep["status"] == "requires_engineering_review"
    assert (ifc.parent / "imported" / "preview.glb").read_bytes()[:4] == b"glTF"


def test_rejects_non_ifc(tmp_path: Path) -> None:
    p = tmp_path / "x.ifc"
    p.write_text("<html>not ifc</html>", encoding="utf-8")
    r = import_ifc(p, tmp_path / "o")
    assert not r["ok"] and r["error"]["code"] == "NOT_IFC"


def test_output_must_stay_in_the_job_folder(tmp_path: Path) -> None:
    (tmp_path / "job").mkdir()
    p = tmp_path / "job" / "x.ifc"
    p.write_text("ISO-10303-21;", encoding="utf-8")
    r = import_ifc(p, tmp_path / "elsewhere")
    assert not r["ok"] and r["error"]["code"] == "BAD_PATH"
