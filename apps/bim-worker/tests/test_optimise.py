"""OR-Tools layout optimisation (4.7.2): every solver answer is re-checked with shapely."""
from __future__ import annotations

from formgrid_bim.optimise import optimise_layout, verify_layout

REQ = {
    "width": 10.0,
    "depth": 8.0,
    "rooms": [
        {"name": "Living", "minArea": 20, "minSide": 3.6},
        {"name": "Kitchen", "minArea": 9, "minSide": 2.7},
        {"name": "Bed 1", "minArea": 12, "minSide": 3.0},
        {"name": "Bath", "minArea": 4, "minSide": 1.8, "maxAspect": 2.5},
    ],
    "adjacent": [["Living", "Kitchen"], ["Bed 1", "Bath"]],
}


def test_layout_meets_every_constraint() -> None:
    r = optimise_layout(REQ)
    assert r["ok"] and r["feasible"]
    assert all(c["ok"] for c in r["checks"]), r["checks"]
    assert not [c for c in r["checks"] if c["check"] == "overlap"]
    assert r["usedAreaM2"] <= r["footprintAreaM2"] + 1e-9
    assert r["usedAreaM2"] >= sum(x["minArea"] for x in REQ["rooms"])


def test_optimal_fills_the_footprint_when_it_can() -> None:
    r = optimise_layout({"width": 6.0, "depth": 4.0, "rooms": [{"name": "A", "minArea": 8, "minSide": 2}, {"name": "B", "minArea": 8, "minSide": 2}]})
    assert r["feasible"] and r["optimal"]
    assert abs(r["usedAreaM2"] - 24.0) < 1e-9


def test_infeasible_is_reported_not_faked() -> None:
    r = optimise_layout({"width": 4.0, "depth": 4.0, "rooms": [{"name": "A", "minArea": 10}, {"name": "B", "minArea": 10}]})
    assert r["ok"] and r["feasible"] is False


def test_verifier_catches_a_bad_layout() -> None:
    bad = [{"name": "Living", "x": 0, "y": 0, "width": 5, "depth": 5}, {"name": "Kitchen", "x": 4, "y": 0, "width": 3, "depth": 3}]
    req = {"width": 10, "depth": 8, "rooms": [{"name": "Living", "minArea": 20}, {"name": "Kitchen", "minArea": 9}], "adjacent": []}
    assert any(c["check"] == "overlap" and not c["ok"] for c in verify_layout(req, bad))
