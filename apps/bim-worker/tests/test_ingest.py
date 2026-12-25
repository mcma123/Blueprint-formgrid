"""Train mode ingest (7.1.2, 7.1.5): drawings rendered from the reference buildings are read
back; every room's inside-wall rectangle must equal the IFC builder's net space exactly."""
from __future__ import annotations

import json
from pathlib import Path

import pytest

from formgrid_bim.cli import run_build
from formgrid_bim.ingest import dimension_value_m, ingest
from formgrid_bim.layout import net_space, walls_for
from formgrid_bim.plan_render import render_dxf, render_svg
from formgrid_bim.spec import parse

FIX = Path(__file__).resolve().parents[3] / "packages" / "design-schema" / "fixtures" / "buildings"


def net_rects(b):
    st = b.storeys[0]
    walls = walls_for(st, b.exterior_wall, b.interior_wall)
    return {r.name: net_space(r, walls).bounds for r in st.rooms}


@pytest.mark.parametrize("fixture", ["single-room.json", "single-storey-openings.json", "three-bedroom-house.json"])
def test_dxf_round_trip(tmp_path: Path, fixture: str) -> None:
    b = parse(json.loads((FIX / fixture).read_text(encoding="utf-8")))
    render_dxf(b, str(tmp_path / "p.dxf"))
    r = ingest(str(tmp_path / "p.dxf"), "dxf")
    assert r["ok"], r
    plan = r["plan"]
    assert plan["metresPerUnit"] == 0.001 and plan["drawingUnit"] == "mm"
    rooms = {x["label"]: x for x in plan["storeys"][0]["rooms"]}
    expected = net_rects(b)
    assert set(rooms) == set(expected)
    for name, (x0, y0, x1, y1) in expected.items():
        assert rooms[name]["rect"] == pytest.approx([x0 * 1000, y0 * 1000, x1 * 1000, y1 * 1000], abs=1e-6)
    assert len(plan["storeys"][0]["openings"]) == len(b.storeys[0].openings)
    widths = sorted(round(o["width"]) for o in plan["storeys"][0]["openings"])
    assert widths == sorted(round(o.width * 1000) for o in b.storeys[0].openings)
    assert all(d["valueM"] is not None for d in plan["dimensions"])


def test_svg_round_trip_needs_scale(tmp_path: Path) -> None:
    b = parse(json.loads((FIX / "single-storey-openings.json").read_text(encoding="utf-8")))
    render_svg(b, str(tmp_path / "p.svg"), px_per_m=40)
    r = ingest(str(tmp_path / "p.svg"), "svg")
    assert r["ok"], r
    plan = r["plan"]
    assert plan["metresPerUnit"] is None
    rooms = {x["label"]: x for x in plan["storeys"][0]["rooms"]}
    expected = net_rects(b)
    for name, (x0, y0, x1, y1) in expected.items():
        rx0, ry0, rx1, ry1 = rooms[name]["rect"]
        assert (rx1 - rx0) / 40 == pytest.approx(x1 - x0, abs=0.002)
        assert (ry1 - ry0) / 40 == pytest.approx(y1 - y0, abs=0.002)
    ratios = [d["valueM"] / d["lengthUnits"] for d in plan["dimensions"] if d["lengthUnits"]]
    assert ratios and all(abs(x - 1 / 40) < 1e-4 for x in ratios)
    assert len(plan["storeys"][0]["openings"]) == len(b.storeys[0].openings)


def test_ifc_ingest(tmp_path: Path) -> None:
    spec = tmp_path / "spec.json"
    spec.write_text((FIX / "single-storey-openings.json").read_text(encoding="utf-8"), encoding="utf-8")
    built = run_build(spec, tmp_path / "out", revision=1)
    ifc = tmp_path / "out" / next(f["path"] for f in built["files"] if f["kind"] == "ifc")
    r = ingest(str(ifc), "ifc")
    assert r["ok"], r
    st = r["plan"]["storeys"][0]
    b = parse(json.loads(spec.read_text(encoding="utf-8")))
    expected = net_rects(b)
    rooms = {x["label"]: x for x in st["rooms"]}
    for name, rect in expected.items():
        key = next(k for k in rooms if name in k or k in name)
        assert rooms[key]["rect"] == pytest.approx(list(rect), abs=1e-6)
    assert len(st["openings"]) == len(b.storeys[0].openings)


def test_rejects_hostile_svg(tmp_path: Path) -> None:
    p = tmp_path / "x.svg"
    p.write_text('<?xml version="1.0"?><!DOCTYPE svg [<!ENTITY a "aaaa">]><svg>&a;</svg>', encoding="utf-8")
    r = ingest(str(p), "svg")
    assert not r["ok"] and r["error"]["code"] == "UNREADABLE"


def test_dimension_text() -> None:
    assert dimension_value_m("3900") == pytest.approx(3.9)
    assert dimension_value_m("3 900") == pytest.approx(3.9)
    assert dimension_value_m("3.9 m") == pytest.approx(3.9)
    assert dimension_value_m("390cm") == pytest.approx(3.9)
    assert dimension_value_m("Kitchen") is None
    assert dimension_value_m("12") is None


@pytest.mark.parametrize("fixture", ["single-storey-openings.json", "three-bedroom-house.json"])
def test_raster_geometry_from_pixels(tmp_path: Path, fixture: str) -> None:
    """A noisy 'scan': rooms come from the pixels, labels and dimension meaning from hints
    (here the ground truth; in the app a vision model). Room sizes within ~1.5 px."""
    from formgrid_bim.plan_render import render_png

    b = parse(json.loads((FIX / fixture).read_text(encoding="utf-8")))
    truth = render_png(b, str(tmp_path / "p.png"), px_per_m=50)
    hints = {"labels": truth["labels"], "dimensions": truth["dimensions"], "openings": []}
    r = ingest(str(tmp_path / "p.png"), "png", hints)
    assert r["ok"], r
    plan = r["plan"]
    rooms = {x["label"]: x for x in plan["storeys"][0]["rooms"]}
    expected = net_rects(b)
    assert set(rooms) == set(expected), plan["issues"]
    for name, (x0, y0, x1, y1) in expected.items():
        rx0, ry0, rx1, ry1 = rooms[name]["rect"]
        assert (rx1 - rx0) == pytest.approx((x1 - x0) * 50, abs=2.0)
        assert (ry1 - ry0) == pytest.approx((y1 - y0) * 50, abs=2.0)
    assert len(plan["storeys"][0]["openings"]) == len(b.storeys[0].openings)
    ratios = [d["valueM"] / d["lengthUnits"] for d in plan["dimensions"] if d["lengthUnits"]]
    assert ratios and max(abs(x * 50 - 1) for x in ratios) < 0.03


def test_vector_pdf_plan_with_title_block_scale(tmp_path: Path) -> None:
    from formgrid_bim.plan_render import render_pdf

    b = parse(json.loads((FIX / "three-bedroom-house.json").read_text(encoding="utf-8")))
    render_pdf(b, str(tmp_path / "p.pdf"), scale=100)
    r = ingest(str(tmp_path / "p.pdf"), "pdf")
    assert r["ok"], r
    plan = r["plan"]
    assert plan["scaleNote"]["text"] == "SCALE 1:100"
    mpu = plan["scaleNote"]["metresPerUnit"]
    rooms = {x["label"]: x for x in plan["storeys"][0]["rooms"]}
    expected = net_rects(b)
    assert set(rooms) == set(expected), plan["issues"]
    for name, (x0, y0, x1, y1) in expected.items():
        rx0, ry0, rx1, ry1 = rooms[name]["rect"]
        assert (rx1 - rx0) * mpu == pytest.approx(x1 - x0, abs=0.002)
        assert (ry1 - ry0) * mpu == pytest.approx(y1 - y0, abs=0.002)
    ratios = [d["valueM"] / d["lengthUnits"] for d in plan["dimensions"] if d["lengthUnits"]]
    assert ratios and all(abs(x / mpu - 1) < 0.01 for x in ratios)
    ops = plan["storeys"][0]["openings"]
    assert sorted(o["kind"] for o in ops) == sorted(o.kind for o in b.storeys[0].openings)
    assert sorted(round(o["width"] * mpu * 1000) for o in ops) == sorted(round(o.width * 1000) for o in b.storeys[0].openings)


def test_scanned_pdf_hands_the_image_to_the_raster_path(tmp_path: Path) -> None:
    import base64

    from formgrid_bim.plan_render import render_scanned_pdf

    b = parse(json.loads((FIX / "single-storey-openings.json").read_text(encoding="utf-8")))
    truth = render_scanned_pdf(b, str(tmp_path / "s.pdf"))
    r = ingest(str(tmp_path / "s.pdf"), "pdf")
    assert r["ok"] and "raster" in r and r["raster"]["mediaType"] == "image/jpeg"
    (tmp_path / "page.jpg").write_bytes(base64.b64decode(r["raster"]["data"]))
    hints = {"labels": truth["labels"], "dimensions": truth["dimensions"], "openings": []}
    r2 = ingest(str(tmp_path / "page.jpg"), "jpg", hints)
    assert r2["ok"]
    assert {x["label"] for x in r2["plan"]["storeys"][0]["rooms"]} == {"Studio", "Shower room"}
