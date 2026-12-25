"""IFC import (Phase 4, 4.9.1): read any IFC file with IfcOpenShell and report what is in it.

The file is untrusted: it is opened read-only, never executed, and nothing it says is taken as
validated. The report is measured from IfcOpenShell's geometry kernel (space areas from their
footprints, element counts per storey, schema issues from ifcopenshell.validate) and a GLB
preview is written. An imported building is never "validated": it needs engineering review.
"""
from __future__ import annotations

import hashlib
import json
from collections import Counter
from pathlib import Path
from typing import Any

import ifcopenshell
import ifcopenshell.util.placement

from .glb import write_glb
from .measure import PHYSICAL, _length_unit, _schema_issues, meshes

MAX_BYTES = 100 * 1024 * 1024


def _sha(p: Path) -> str:
    return hashlib.sha256(p.read_bytes()).hexdigest()


def import_ifc(src: Path, out: Path) -> dict[str, Any]:
    src, out = src.resolve(), out.resolve()
    work = src.parent
    if work not in out.parents and out != work:
        return {"ok": False, "error": {"code": "BAD_PATH", "message": "the output directory must be inside the job's working directory"}}
    if src.stat().st_size > MAX_BYTES:
        return {"ok": False, "error": {"code": "TOO_LARGE", "message": "the IFC file is larger than 100 MB"}}
    head = src.open("rb").read(64).decode("ascii", "replace")
    if not head.startswith("ISO-10303-21"):
        return {"ok": False, "error": {"code": "NOT_IFC", "message": "the file is not an IFC (STEP physical file) file"}}
    out.mkdir(parents=True, exist_ok=True)
    f = ifcopenshell.open(str(src))
    ms = meshes(f)

    storeys = []
    for s in f.by_type("IfcBuildingStorey"):
        elev = s.Elevation
        if elev is None and s.ObjectPlacement is not None:
            elev = float(ifcopenshell.util.placement.get_local_placement(s.ObjectPlacement)[2][3])
        storeys.append({"name": s.Name or s.GlobalId, "elevation": elev})
    storeys.sort(key=lambda s: (s["elevation"] is None, s["elevation"] or 0.0))

    spaces = []
    for m in ms:
        if m.ifc_class != "IfcSpace":
            continue
        fp = m.footprint()
        spaces.append({"name": m.name, "longName": m.element.LongName, "storey": m.storey, "areaM2": round(fp.area, 4)})

    counts = Counter(m.ifc_class for m in ms if m.ifc_class.startswith(PHYSICAL) or m.ifc_class in PHYSICAL)
    per_storey: dict[str, Counter[str]] = {}
    for m in ms:
        if m.ifc_class == "IfcSpace" or m.ifc_class.startswith("IfcOpening"):
            continue
        per_storey.setdefault(m.storey or "(not contained)", Counter())[m.ifc_class] += 1

    issues = _schema_issues(str(src))
    glb = out / "preview.glb"
    preview = [m for m in ms if not m.ifc_class.startswith("IfcOpening") and m.ifc_class != "IfcSpace"]
    if preview:
        write_glb(preview, str(glb))
    findings = [
        {
            "check": "importedModel",
            "severity": "warning",
            "message": "imported IFC: measured by IfcOpenShell, but there is no FORMGRID specification for it, so an engineer must review it",
        }
    ]
    findings.append(
        {"check": "schema", "severity": "warning", "message": f"{len(issues)} schema issue(s): " + "; ".join(issues[:5])}
        if issues
        else {"check": "schema", "severity": "info", "message": "ifcopenshell.validate found no schema errors"}
    )
    if not preview:
        findings.append({"check": "geometry", "severity": "error", "message": "the file has no element with body geometry"})
    report = {
        "schema": f.schema,
        "lengthUnit": _length_unit(f),
        "projects": [p.Name for p in f.by_type("IfcProject")],
        "storeys": storeys,
        "spaces": spaces,
        "totalSpaceAreaM2": round(sum(s["areaM2"] for s in spaces), 4),
        "elementCounts": dict(sorted(counts.items())),
        "perStorey": {k: dict(sorted(v.items())) for k, v in per_storey.items()},
        "schemaIssues": issues,
        "findings": findings,
        "status": "validation_failed" if any(x["severity"] == "error" for x in findings) else "requires_engineering_review",
    }
    (out / "import-report.json").write_text(json.dumps(report, indent=2), encoding="utf-8")
    files = [{"kind": "report", "path": str(out / "import-report.json"), "sha256": _sha(out / "import-report.json")}]
    if preview:
        files.append({"kind": "glb", "path": str(glb), "sha256": _sha(glb)})
    return {"ok": True, "report": report, "files": files}
