"""Command line used by the TypeScript worker (packages/bim-adapter).

    python -I -m formgrid_bim build --spec <dir>/spec.json --out <dir>/out --revision 3

Writes building.ifc (authoritative), then re-opens it and derives model.glb, plan-<storey>.svg,
elevations.svg, section.svg and report.json. Prints one JSON line: {"ok": true, ...} or
{"ok": false, "error": {"code", "message"}}. Paths must stay inside the --out directory's
parent (the job's working directory); nothing else is read or written.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import sys
import time
import traceback
from pathlib import Path

from .build import build
from .drawings import SheetInfo, elevations, floor_plan, section
from .glb import write_glb
from .measure import measure
from .spec import SpecError, parse


def _sha(p: Path) -> str:
    return hashlib.sha256(p.read_bytes()).hexdigest()


def run_build(spec_path: Path, out: Path, revision: int) -> dict:
    work = spec_path.resolve().parent
    out = out.resolve()
    if work not in out.parents and out != work:
        raise SpecError("the output directory must be inside the job's working directory")
    out.mkdir(parents=True, exist_ok=True)
    raw = json.loads(spec_path.read_text(encoding="utf-8"))
    t0 = time.perf_counter()
    form = isinstance(raw, dict) and raw.get("schemaVersion") == "2.0"
    if form:
        from .form_build import build_form
        from .form_geom import FormError

        try:
            built = build_form(raw)
        except FormError as e:
            raise SpecError(str(e)) from e
        b = None
        levels = [(lv["id"], str(lv["name"]), float(lv.get("elevation", 0)), float(lv["height"])) for lv in raw["building"]["levels"]]
        project_name = str(raw.get("name", "Building"))[:120]
    else:
        b = parse(raw)
        built = build(b)
        levels = [(s.id, s.name, s.elevation, s.height) for s in b.storeys]
        project_name = b.project_name
    ifc_path = out / "building.ifc"
    built.file.write(str(ifc_path))
    t_build = time.perf_counter() - t0

    report, ms = measure(str(ifc_path))
    info = SheetInfo(project=project_name, revision=revision, source=f"building.ifc · IfcOpenShell {report['ifcopenshellVersion']}")
    files = [{"kind": "ifc", "path": "building.ifc"}]
    write_glb(ms, str(out / "model.glb"))
    files.append({"kind": "glb", "path": "model.glb"})
    drawings = {"plans": []}
    for sid, sname, elev, height in levels:
        name = f"plan-{sid}.svg"
        meta = floor_plan(ms, sname, elev, height, report["spaces"], info, str(out / name))
        drawings["plans"].append({"storey": sname, "storeyId": sid, "file": name, **meta})
        files.append({"kind": "plan_svg", "path": name})
    drawings["elevations"] = elevations(ms, info, str(out / "elevations.svg"))
    files.append({"kind": "elevations_svg", "path": "elevations.svg"})
    drawings["section"] = section(ms, info, str(out / "section.svg"))
    files.append({"kind": "section_svg", "path": "section.svg"})

    report.update(
        {
            "operations": built.operations,
            "plannedSpaceAreasM2": {k: round(v, 6) for k, v in built.planned_space_areas.items()},
            "walls": {
                sid: [
                    {"name": w.name, "exterior": w.exterior, "thicknessM": w.thickness, "lengthM": round(w.length, 6), "p1": w.p1, "p2": w.p2}
                    for w in ws
                ]
                for sid, ws in built.walls.items()
            },
            "drawings": drawings,
            "timingsS": {"build": round(t_build, 3), "total": round(time.perf_counter() - t0, 3)},
        }
    )
    (out / "report.json").write_text(json.dumps(report, indent=1), encoding="utf-8")
    for f in files:
        p = out / f["path"]
        f.update({"bytes": p.stat().st_size, "sha256": _sha(p)})
    return {"ok": True, "files": files, "report": "report.json"}


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="formgrid_bim")
    sub = ap.add_subparsers(dest="cmd", required=True)
    b = sub.add_parser("build")
    b.add_argument("--spec", required=True, type=Path)
    b.add_argument("--out", required=True, type=Path)
    b.add_argument("--revision", type=int, default=1)
    imp = sub.add_parser("import-ifc")
    imp.add_argument("--file", required=True, type=Path)
    imp.add_argument("--out", required=True, type=Path)
    ing = sub.add_parser("ingest")
    ing.add_argument("--file", required=True, type=Path)
    ing.add_argument("--kind", required=True, choices=["dxf", "svg", "ifc", "png", "jpg", "jpeg", "pdf"])
    ing.add_argument("--hints", type=Path, help="vision-model reading of a raster plan (JSON)")
    ip = sub.add_parser("ingest-part")
    ip.add_argument("--file", required=True, type=Path)
    ip.add_argument("--hints", type=Path)
    rd = sub.add_parser("render-drawing")
    rd.add_argument("--file", required=True, type=Path)
    rd.add_argument("--out", required=True, type=Path)
    rp = sub.add_parser("render-plan")
    rp.add_argument("--spec", required=True, type=Path)
    rp.add_argument("--dxf", type=Path)
    rp.add_argument("--svg", type=Path)
    rp.add_argument("--png", type=Path)
    rp.add_argument("--pdf", type=Path)
    rp.add_argument("--scanned-pdf", type=Path)
    rp.add_argument("--truth", type=Path, help="write the raster ground truth (labels, dimensions)")
    rp.add_argument("--storey", type=int, default=0)
    opt = sub.add_parser("optimise-layout")
    opt.add_argument("--request", required=True, type=Path)
    sub.add_parser("version")
    args = ap.parse_args(argv)
    if args.cmd == "version":
        import ifcopenshell

        print(json.dumps({"ok": True, "ifcopenshell": ifcopenshell.version, "python": sys.version.split()[0]}))
        return 0
    try:
        if args.cmd == "ingest":
            from .ingest import ingest

            hints = json.loads(args.hints.read_text(encoding="utf-8")) if args.hints else None
            r = ingest(str(args.file), args.kind, hints)
            print(json.dumps(r))
            return 0 if r["ok"] else 2
        if args.cmd == "ingest-part":
            from .ingest_part import ingest_part_dxf

            hints = json.loads(args.hints.read_text(encoding="utf-8")) if args.hints else None
            try:
                part = ingest_part_dxf(str(args.file), hints)
            except Exception as e:  # untrusted drawing: report, never crash the worker
                print(json.dumps({"ok": False, "error": {"code": "UNREADABLE", "message": f"{type(e).__name__}: {e}"[:300]}}))
                return 2
            print(json.dumps({"ok": True, "plan": part}, default=float))
            return 0
        if args.cmd == "render-drawing":
            from .ingest_part import render_dxf_png

            try:
                size = render_dxf_png(str(args.file), str(args.out))
            except Exception as e:
                print(json.dumps({"ok": False, "error": {"code": "UNREADABLE", "message": f"{type(e).__name__}: {e}"[:300]}}))
                return 2
            print(json.dumps({"ok": True, **size}))
            return 0
        if args.cmd == "render-plan":
            from .plan_render import render_dxf, render_svg
            from .spec import parse as parse_spec

            b = parse_spec(json.loads(args.spec.read_text(encoding="utf-8")))
            if args.dxf:
                render_dxf(b, str(args.dxf), args.storey)
            if args.svg:
                render_svg(b, str(args.svg), args.storey)
            if args.pdf:
                from .plan_render import render_pdf

                render_pdf(b, str(args.pdf), args.storey)
            if args.scanned_pdf:
                from .plan_render import render_scanned_pdf

                render_scanned_pdf(b, str(args.scanned_pdf), args.storey)
            if args.png:
                from .plan_render import render_png

                truth = render_png(b, str(args.png), args.storey)
                if args.truth:
                    args.truth.write_text(json.dumps(truth), encoding="utf-8")
            print(json.dumps({"ok": True}))
            return 0
        if args.cmd == "optimise-layout":
            from .optimise import optimise_layout

            print(json.dumps(optimise_layout(json.loads(args.request.read_text(encoding="utf-8")))))
            return 0
        if args.cmd == "import-ifc":
            from .ifc_import import import_ifc

            r = import_ifc(args.file, args.out)
            print(json.dumps(r))
            return 0 if r["ok"] else 2
        print(json.dumps(run_build(args.spec, args.out, args.revision)))
        return 0
    except SpecError as e:
        print(json.dumps({"ok": False, "error": {"code": "SPEC_INVALID", "message": str(e)}}))
        return 2
    except Exception as e:  # engine failure: report honestly, never as success
        tb = traceback.format_exc(limit=4)
        sys.stderr.write(tb)
        print(json.dumps({"ok": False, "error": {"code": "ENGINE_ERROR", "message": f"{type(e).__name__}: {e}"[:500]}}))
        return 3


if __name__ == "__main__":
    os.environ.setdefault("PYTHONHASHSEED", "0")
    sys.exit(main())
