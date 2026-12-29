"""Binary glTF (GLB) for the browser viewer, derived from the IFC geometry.

Same frame convention as SolidCraft's GLB export, so one viewer handles both: vertices are
CAD millimetres (Z-up) under a root node rotated -90 deg about X (glTF is Y-up) and scaled
0.001 (glTF is metres). One node per IFC element, named after it, with the IFC class, GlobalId,
storey and spec id in `extras`. Spaces and opening solids are not drawn.
"""
from __future__ import annotations

import json
import struct

import numpy as np

from .measure import PHYSICAL, Mesh

COLOURS = {
    "IfcWall": [0.86, 0.88, 0.9, 1.0],
    "IfcSlab": [0.62, 0.65, 0.69, 1.0],
    "IfcRoof": [0.45, 0.49, 0.55, 1.0],
    "IfcDoor": [0.55, 0.45, 0.35, 1.0],
    "IfcWindow": [0.45, 0.70, 0.97, 0.45],
    "IfcColumn": [0.39, 0.45, 0.55, 1.0],
    "IfcBeam": [0.39, 0.45, 0.55, 1.0],
    "IfcStair": [0.72, 0.66, 0.58, 1.0],
    # Free-form buildings (schemaVersion 2.0)
    "IfcMember": [0.39, 0.45, 0.55, 1.0],
    "IfcPlate": [0.45, 0.70, 0.97, 0.45],
    "IfcCovering": [0.80, 0.76, 0.70, 1.0],
    "IfcRailing": [0.39, 0.45, 0.55, 1.0],
    "IfcBuildingElementProxy": [0.70, 0.72, 0.75, 1.0],
}
DEFAULT_COLOUR = [0.70, 0.72, 0.75, 1.0]


def _pad(b: bytes, fill: bytes = b"\x00") -> bytes:
    return b + fill * ((4 - len(b) % 4) % 4)


def write_glb(meshes: list[Mesh], path: str) -> None:
    classes = [c for c in PHYSICAL if any(m.ifc_class == c for m in meshes)]
    materials = [
        {
            "name": c,
            "pbrMetallicRoughness": {"baseColorFactor": COLOURS.get(c, DEFAULT_COLOUR), "metallicFactor": 0.0, "roughnessFactor": 0.8},
            "doubleSided": True,
            **({"alphaMode": "BLEND"} if COLOURS.get(c, DEFAULT_COLOUR)[3] < 1 else {}),
        }
        for c in classes
    ]
    buf = bytearray()
    accessors, views, gl_meshes, nodes = [], [], [], [{"name": "building", "rotation": [-0.7071067811865476, 0, 0, 0.7071067811865476], "scale": [0.001, 0.001, 0.001], "children": []}]
    storey_nodes: dict[str, int] = {}
    used: dict[str, int] = {}
    for m in meshes:
        if m.ifc_class not in COLOURS or len(m.faces) == 0:
            continue
        tri = m.verts[m.faces] * 1000.0  # (t, 3, 3) millimetres, flat shaded: no shared vertices
        n = np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0])
        ln = np.linalg.norm(n, axis=1, keepdims=True)
        n = np.where(ln > 0, n / np.where(ln > 0, ln, 1), 0)
        pos = tri.reshape(-1, 3).astype(np.float32)
        nor = np.repeat(n, 3, axis=0).astype(np.float32)
        acc = []
        for arr, kind in ((pos, "POSITION"), (nor, "NORMAL")):
            off = len(buf)
            buf += _pad(arr.tobytes())
            views.append({"buffer": 0, "byteOffset": off, "byteLength": arr.nbytes, "target": 34962})
            a = {"bufferView": len(views) - 1, "componentType": 5126, "count": len(arr), "type": "VEC3"}
            if kind == "POSITION":
                a["min"] = pos.min(axis=0).tolist()
                a["max"] = pos.max(axis=0).tolist()
            accessors.append(a)
            acc.append(len(accessors) - 1)
        gl_meshes.append({"name": m.name, "primitives": [{"attributes": {"POSITION": acc[0], "NORMAL": acc[1]}, "material": classes.index(m.ifc_class)}]})
        if m.storey not in storey_nodes:
            nodes.append({"name": m.storey or "Storey", "children": [], "extras": {"ifcClass": "IfcBuildingStorey"}})
            storey_nodes[m.storey] = len(nodes) - 1
            nodes[0]["children"].append(len(nodes) - 1)
        name = m.name if m.name not in used else f"{m.name} ({used[m.name] + 1})"
        used[m.name] = used.get(m.name, 0) + 1
        nodes.append(
            {
                "name": name,
                "mesh": len(gl_meshes) - 1,
                "extras": {"ifcClass": m.ifc_class, "globalId": m.element.GlobalId, "storey": m.storey, "specId": m.spec_id},
            }
        )
        nodes[storey_nodes[m.storey]]["children"].append(len(nodes) - 1)
    gltf = {
        "asset": {"version": "2.0", "generator": "FORMGRID bim-worker (IfcOpenShell geometry)"},
        "scene": 0,
        "scenes": [{"name": "building", "nodes": [0]}],
        "nodes": nodes,
        "meshes": gl_meshes,
        "materials": materials,
        "accessors": accessors,
        "bufferViews": views,
        "buffers": [{"byteLength": len(buf)}],
    }
    js = _pad(json.dumps(gltf, separators=(",", ":")).encode(), b" ")
    bin_ = _pad(bytes(buf))
    total = 12 + 8 + len(js) + 8 + len(bin_)
    with open(path, "wb") as fh:
        fh.write(struct.pack("<III", 0x46546C67, 2, total))
        fh.write(struct.pack("<II", len(js), 0x4E4F534A) + js)
        fh.write(struct.pack("<II", len(bin_), 0x004E4942) + bin_)
