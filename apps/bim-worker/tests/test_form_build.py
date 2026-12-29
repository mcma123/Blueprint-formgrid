"""Free-form buildings (schemaVersion 2.0): built with IfcOpenShell, measured back from the file."""
from __future__ import annotations

import json
import math
from pathlib import Path

import pytest

from formgrid_bim.cli import run_build
from formgrid_bim.form_geom import FormError, arc3, dome_profile, flatten, path_length
from formgrid_bim.measure import measure


def circle_path(r: float, cx: float = 0.0, cy: float = 0.0) -> dict:
    return {
        "start": [cx + r, cy],
        "segments": [
            {"type": "arc", "through": [cx, cy + r], "to": [cx - r, cy]},
            {"type": "arc", "through": [cx, cy - r], "to": [cx + r, cy]},
        ],
    }


def spec(elements: list, openings: list | None = None, spaces: list | None = None) -> dict:
    return {
        "schemaVersion": "2.0",
        "projectType": "architectural",
        "name": "Rotunda",
        "units": "m",
        "building": {
            "levels": [{"id": "L0", "name": "Ground", "elevation": 0, "height": 4}],
            "elements": elements,
            "openings": openings or [],
            "spaces": spaces or [],
            "stairs": [],
        },
    }


def build(tmp_path: Path, s: dict) -> dict:
    (tmp_path / "spec.json").write_text(json.dumps(s), encoding="utf-8")
    r = run_build(tmp_path / "spec.json", tmp_path / "out", 1)
    assert r["ok"]
    return json.loads((tmp_path / "out" / "report.json").read_text(encoding="utf-8"))


def vol(report: dict, spec_id: str) -> float:
    return next(e["volumeM3"] for e in report["elements"] if e["specId"] == spec_id)


def test_arc_geometry() -> None:
    cx, cy, r, a0, sweep = arc3((1, 0), (0, 1), (-1, 0))
    assert (round(cx, 9), round(cy, 9), round(r, 9)) == (0, 0, 1)
    assert sweep == pytest.approx(math.pi)
    assert arc3((1, 0), (0, -1), (-1, 0))[4] == pytest.approx(-math.pi)
    assert path_length(circle_path(2)) == pytest.approx(4 * math.pi, rel=1e-5)
    with pytest.raises(FormError):
        arc3((0, 0), (1, 0), (2, 0))
    pts = flatten(circle_path(5))
    assert max(abs(math.hypot(x, y) - 5) for x, y in pts) < 1e-9


def test_curved_wall_volume(tmp_path: Path) -> None:
    # A quarter-circle wall, centreline radius 6 m, 0.3 m thick, 3 m high.
    wall = {
        "id": "W1",
        "role": "wall",
        "level": "L0",
        "geometry": {
            "type": "wall",
            "path": {"start": [6, 0], "segments": [{"type": "arc", "through": [6 * math.cos(math.pi / 4), 6 * math.sin(math.pi / 4)], "to": [0, 6]}]},
            "thickness": 0.3,
            "height": 3,
        },
    }
    r = build(tmp_path, spec([wall]))
    expected = math.pi * (6.15**2 - 5.85**2) * 3 / 4
    assert vol(r, "W1") == pytest.approx(expected, rel=0.01)
    assert r["schemaIssues"] == []


def test_dome_shell_volume_and_oculus(tmp_path: Path) -> None:
    dome = {"id": "D1", "role": "roof", "level": "L0", "geometry": {"type": "dome", "center": [0, 0], "base": 0, "radius": 5, "rise": 5, "thickness": 0.2}}
    r = build(tmp_path, spec([dome]))
    hemi = 2 / 3 * math.pi * (5**3 - 4.8**3)
    assert vol(r, "D1") == pytest.approx(hemi, rel=0.02)
    assert r["bboxMaxM"][2] == pytest.approx(5, abs=0.01)

    cut = {**dome, "cuts": [{"type": "extrusion", "outline": {"shape": "circle", "center": [0, 0], "radius": 1}, "base": 4, "height": 2}]}
    r2 = build(tmp_path / "cut", spec([cut])) if (tmp_path / "cut").mkdir() is None else None
    assert r2 is not None and vol(r2, "D1") < vol(r, "D1") - 0.1
    assert r2["bboxMaxM"][2] < 4.99  # the oculus removed the crown


def test_window_in_curved_wall_leaves_a_void(tmp_path: Path) -> None:
    wall = {"id": "W", "role": "wall", "level": "L0", "geometry": {"type": "wall", "path": circle_path(6), "thickness": 0.3, "height": 4}}
    solid = build(tmp_path, spec([wall]))
    (tmp_path / "w").mkdir()
    with_window = build(tmp_path / "w", spec([wall], [{"id": "O1", "kind": "window", "host": "W", "distance": 5, "width": 1.2, "height": 1.5, "sill": 0.9}]))
    assert vol(with_window, "W") == pytest.approx(vol(solid, "W") - 1.2 * 1.5 * 0.3, rel=0.05)
    op = next(o for o in with_window["openings"] if o["opening"] == "Opening O1")
    assert op["hostedAlongWall"] and op["hostedVertically"]
    assert op["fillings"] and op["fillings"][0]["withinOpening"]


def test_cylindrical_concave_building_with_dome(tmp_path: Path) -> None:
    """The user's example: a round drum whose facade curves inward, under a dome."""
    concave = {
        "start": [8.15, 0],
        "segments": [
            {"type": "arc", "through": [7.2, 2], "to": [8.15, 4]},
            {"type": "line", "to": [7.85, 4]},
            {"type": "arc", "through": [6.9, 2], "to": [7.85, 0]},
            {"type": "line", "to": [8.15, 0]},
        ],
        "shape": "path",
    }
    elements = [
        {"id": "S0", "role": "slab", "level": "L0", "geometry": {"type": "extrusion", "outline": {"shape": "circle", "center": [0, 0], "radius": 8.15}, "base": -0.2, "height": 0.2}},
        {"id": "F1", "role": "wall", "level": "L0", "name": "Concave facade", "geometry": {"type": "revolution", "center": [0, 0], "profile": concave}},
        {"id": "R1", "role": "roof", "level": "L0", "geometry": {"type": "dome", "center": [0, 0], "base": 4, "radius": 8.15, "rise": 5, "thickness": 0.15}, "cuts": [{"type": "extrusion", "outline": {"shape": "circle", "center": [0, 0], "radius": 1}, "base": 8, "height": 2}]},
        {"id": "C1", "role": "column", "level": "L0", "geometry": {"type": "extrusion", "outline": {"shape": "circle", "center": [0, 0], "radius": 0.3}, "height": 4}},
    ]
    spaces = [{"id": "H", "name": "Hall", "type": "hall", "level": "L0", "outline": {"shape": "circle", "center": [0, 0], "radius": 6.8}}]
    r = build(tmp_path, spec(elements, spaces=spaces))
    assert r["schemaIssues"] == []
    assert {e["specId"] for e in r["elements"]} == {"S0", "F1", "R1", "C1"}
    assert 8.8 < r["bboxMaxM"][2] < 9.0  # dome crown at 9 m, opened by the oculus
    assert r["spaces"][0]["netAreaM2"] == pytest.approx(math.pi * 6.8**2, rel=0.002)
    assert all(e["volumeM3"] > 0 for e in r["elements"])
    files = sorted(p.name for p in (tmp_path / "out").iterdir())
    assert {"building.ifc", "model.glb", "plan-L0.svg", "elevations.svg", "section.svg"} <= set(files)


def test_dome_profile_rejects_bad_sizes() -> None:
    with pytest.raises(FormError):
        dome_profile(5, 1, 2)


def test_bad_outline_is_a_spec_error(tmp_path: Path) -> None:
    bow = {"shape": "path", "start": [0, 0], "segments": [{"type": "line", "to": [2, 2]}, {"type": "line", "to": [2, 0]}, {"type": "line", "to": [0, 2]}, {"type": "line", "to": [0, 0]}]}
    (tmp_path / "spec.json").write_text(json.dumps(spec([{"id": "X", "role": "slab", "level": "L0", "geometry": {"type": "extrusion", "outline": bow, "height": 1}}])), encoding="utf-8")
    from formgrid_bim.spec import SpecError

    with pytest.raises(SpecError, match="crosses itself"):
        run_build(tmp_path / "spec.json", tmp_path / "out", 1)
