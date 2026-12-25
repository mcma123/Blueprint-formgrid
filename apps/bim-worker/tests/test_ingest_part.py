"""Train mode, part drawings (7.2.5): engine-made drawings of reference parts are read back.
The numbers are given as the dimension values a reader would see (the real values)."""
from __future__ import annotations

import json
from pathlib import Path

import pytest

import gzip
import shutil

from formgrid_bim.ingest_part import ingest_part_dxf, render_dxf_png

FX = Path(__file__).resolve().parents[3] / "packages" / "recreate" / "fixtures" / "parts"


def unpack(name: str, tmp: Path) -> Path:
    """The engine-made drawings are stored gzipped (glyph-outline text makes them ~2 MB)."""
    out = tmp / f"{name}.dxf"
    with gzip.open(FX / f"{name}.dxf.gz", "rb") as src, out.open("wb") as dst:
        shutil.copyfileobj(src, dst)
    return out


def values(spec: dict) -> list[str]:
    return [str(v) for v in spec["components"][0]["parameters"].values()]


@pytest.mark.parametrize("name,shape", [("plate", "plate"), ("box", "box"), ("cylinder", "cylinder"), ("tube", "tube"), ("shaft", "shaft")])
def test_part_drawings(tmp_path: Path, name: str, shape: str) -> None:
    dxf = unpack(name, tmp_path)
    spec = json.loads((FX / f"{name}.spec.json").read_text(encoding="utf-8"))
    p = ingest_part_dxf(str(dxf), {"dimensions": [{"text": v} for v in values(spec)]})
    assert p["shape"] == shape, p
    s = p["scale"]["paperPerMm"]
    real = {k: (v / s if isinstance(v, float) else v) for k, v in p["measured"].items()}
    params = spec["components"][0]["parameters"]
    if shape in ("plate", "box"):
        assert real["length"] == pytest.approx(params["length"], rel=0.005)
        assert real["width"] == pytest.approx(params["width"], rel=0.005)
        assert real["height"] == pytest.approx(params.get("thickness", params.get("height")), rel=0.01)
    if shape == "plate":
        h = {k: v / s for k, v in p["measured"]["holes"].items()}
        assert h == pytest.approx({"diameter": params["holeDiameter"], "spacingX": params["holeSpacingX"], "spacingY": params["holeSpacingY"]}, rel=0.005)
    if shape == "cylinder":
        assert real["diameter"] == pytest.approx(params["diameter"], rel=0.005)
        assert real["height"] == pytest.approx(params["height"], rel=0.005)
    if shape == "tube":
        assert real["outerDiameter"] == pytest.approx(params["outerDiameter"], rel=0.005)
        assert real["innerDiameter"] == pytest.approx(params["innerDiameter"], rel=0.005)
    if shape == "shaft":
        steps = [v for st in p["measured"]["steps"] for v in (st["diameter"] / s, st["length"] / s)]
        assert steps == pytest.approx([params["diameter1"], params["length1"], params["diameter2"], params["length2"]], rel=0.01)


def test_render_for_reading(tmp_path: Path) -> None:
    dxf = unpack("plate", tmp_path)
    r = render_dxf_png(str(dxf), str(tmp_path / "p.png"))
    assert r["width"] > 1000 and (tmp_path / "p.png").read_bytes()[:4] == b"\x89PNG"
