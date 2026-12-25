"""Room-layout optimisation with OR-Tools CP-SAT (Phase 4, 4.7.2).

Given a rectangular footprint and rooms with a minimum area, a minimum side and a maximum
aspect ratio, CP-SAT places axis-aligned room rectangles on a 100 mm grid inside the footprint,
without overlaps, with requested adjacencies sharing a wall of at least `minShared` metres, and
maximises the floor area used. The solver's answer is then checked independently with shapely
(inside, no overlap, minimums met, adjacencies shared): an optimiser result is never trusted on
its own word.
"""
from __future__ import annotations

from typing import Any

from ortools.sat.python import cp_model
from shapely.geometry import box

GRID = 0.1  # metres per grid unit
TOL = 1e-6


def _u(m: float) -> int:
    return int(round(m / GRID))


def optimise_layout(req: dict[str, Any], time_limit_s: float = 10.0) -> dict[str, Any]:
    W, D = _u(req["width"]), _u(req["depth"])
    rooms = req["rooms"]
    if not rooms or len(rooms) > 12:
        return {"ok": False, "error": {"code": "SPEC_INVALID", "message": "1 to 12 rooms are needed"}}
    names = [r["name"] for r in rooms]
    if len(set(names)) != len(names):
        return {"ok": False, "error": {"code": "SPEC_INVALID", "message": "room names must be unique"}}
    m = cp_model.CpModel()
    X, Y, Wd, Dp, A, xi, yi = {}, {}, {}, {}, {}, [], []
    for r in rooms:
        n = r["name"]
        lo = max(1, _u(r.get("minSide", 2.4)))
        X[n] = m.new_int_var(0, W, f"x_{n}")
        Y[n] = m.new_int_var(0, D, f"y_{n}")
        Wd[n] = m.new_int_var(lo, W, f"w_{n}")
        Dp[n] = m.new_int_var(lo, D, f"d_{n}")
        m.add(X[n] + Wd[n] <= W)
        m.add(Y[n] + Dp[n] <= D)
        A[n] = m.new_int_var(0, W * D, f"a_{n}")
        m.add_multiplication_equality(A[n], [Wd[n], Dp[n]])
        m.add(A[n] * 100 >= int(round(r["minArea"] / (GRID * GRID) * 100)))
        k = r.get("maxAspect", 2.0)
        m.add(Wd[n] * 100 <= int(k * 100) * Dp[n])
        m.add(Dp[n] * 100 <= int(k * 100) * Wd[n])
        xe = m.new_int_var(0, W, f"xe_{n}")
        ye = m.new_int_var(0, D, f"ye_{n}")
        xi.append(m.new_interval_var(X[n], Wd[n], xe, f"ix_{n}"))
        yi.append(m.new_interval_var(Y[n], Dp[n], ye, f"iy_{n}"))
    m.add_no_overlap_2d(xi, yi)

    shared_min = _u(req.get("minShared", 0.9))
    for a, b in req.get("adjacent", []):
        if a not in X or b not in X:
            return {"ok": False, "error": {"code": "SPEC_INVALID", "message": f"unknown room in adjacency {a}–{b}"}}
        # One of four cases: b right of a, left of a, above a, below a; with an overlap ≥ shared_min.
        cases = [m.new_bool_var(f"adj_{a}_{b}_{i}") for i in range(4)]
        m.add_bool_or(cases)
        for c, (touch, o1, o2, l1, l2) in zip(
            cases,
            [
                (X[a] + Wd[a] == X[b], Y[a], Y[b], Dp[a], Dp[b]),
                (X[b] + Wd[b] == X[a], Y[a], Y[b], Dp[a], Dp[b]),
                (Y[a] + Dp[a] == Y[b], X[a], X[b], Wd[a], Wd[b]),
                (Y[b] + Dp[b] == Y[a], X[a], X[b], Wd[a], Wd[b]),
            ],
        ):
            m.add(touch).only_enforce_if(c)
            # overlap of [o1, o1+l1] and [o2, o2+l2] ≥ shared_min
            m.add(o1 + l1 - o2 >= shared_min).only_enforce_if(c)
            m.add(o2 + l2 - o1 >= shared_min).only_enforce_if(c)
    m.maximize(sum(A.values()))

    solver = cp_model.CpSolver()
    solver.parameters.max_time_in_seconds = time_limit_s
    solver.parameters.num_workers = 4
    solver.parameters.random_seed = 0
    st = solver.solve(m)
    if st not in (cp_model.OPTIMAL, cp_model.FEASIBLE):
        return {"ok": True, "feasible": False, "status": solver.status_name(st), "message": "no layout meets every constraint; relax a room's minimum or enlarge the footprint"}
    placed = [
        {
            "name": n,
            "x": solver.value(X[n]) * GRID,
            "y": solver.value(Y[n]) * GRID,
            "width": solver.value(Wd[n]) * GRID,
            "depth": solver.value(Dp[n]) * GRID,
        }
        for n in names
    ]
    for p in placed:
        p["areaM2"] = round(p["width"] * p["depth"], 4)
        for k in ("x", "y", "width", "depth"):
            p[k] = round(p[k], 4)
    return {
        "ok": True,
        "feasible": True,
        "status": solver.status_name(st),
        "optimal": st == cp_model.OPTIMAL,
        "rooms": placed,
        "usedAreaM2": round(sum(p["areaM2"] for p in placed), 4),
        "footprintAreaM2": round(req["width"] * req["depth"], 4),
        "checks": verify_layout(req, placed),
    }


def verify_layout(req: dict[str, Any], placed: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Independent shapely checks of a layout (never the solver's own word)."""
    out: list[dict[str, Any]] = []
    fp = box(0, 0, req["width"], req["depth"])
    polys = {p["name"]: box(p["x"], p["y"], p["x"] + p["width"], p["y"] + p["depth"]) for p in placed}
    spec = {r["name"]: r for r in req["rooms"]}
    for n, poly in polys.items():
        r = spec[n]
        ok = fp.buffer(TOL).contains(poly) and poly.area + TOL >= r["minArea"]
        side = min(poly.bounds[2] - poly.bounds[0], poly.bounds[3] - poly.bounds[1])
        ok = ok and side + TOL >= r.get("minSide", 2.4)
        out.append({"check": "room", "room": n, "ok": bool(ok), "areaM2": round(poly.area, 4)})
    names = list(polys)
    for i, a in enumerate(names):
        for b in names[i + 1 :]:
            ov = polys[a].intersection(polys[b]).area
            if ov > TOL:
                out.append({"check": "overlap", "rooms": [a, b], "ok": False, "areaM2": ov})
    for a, b in req.get("adjacent", []):
        shared = polys[a].buffer(TOL).intersection(polys[b].buffer(TOL)).length / 2
        out.append({"check": "adjacent", "rooms": [a, b], "ok": bool(shared + 1e-3 >= req.get("minShared", 0.9))})
    return out
