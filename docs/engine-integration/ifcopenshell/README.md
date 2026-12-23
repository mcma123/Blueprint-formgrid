# IfcOpenShell: Phase 0 verification report

Verified on 2026-12-22.

| Item      | Value                                                                              |
| --------- | ---------------------------------------------------------------------------------- |
| Package   | `ifcopenshell==0.9.0.post1` (PyPI), Python 3.12                                    |
| Licence   | **LGPL-3.0-or-later** (PyPI metadata)                                              |
| Companion | `shapely==2.2.0` (BSD-3-Clause), pulled in by IfcOpenShell; used for planar checks |
| Spike     | [`spikes/single_room.py`](spikes/single_room.py)                                   |
| Tests     | `apps/bim-worker/tests/test_ifc_smoke.py` (3 passing)                              |

## Verified API calls (they ran without error)

Module-function form `ifcopenshell.api.<module>.<function>(file, ...)`:

- `project.create_file(version="IFC4")`, `root.create_entity(f, ifc_class=...)`
- `unit.assign_unit(f)` (defaults to metre-based SI units)
- `context.add_context(f, context_type="Model")`, plus a `Body` / `MODEL_VIEW` sub-context
- `aggregate.assign_object(f, relating_object=..., products=[...])` for Project › Site › Building › Storey, and Storey › Space
- `spatial.assign_container(f, relating_structure=storey, products=[wall])`
- `geometry.create_2pt_wall(f, element, context, p1, p2, elevation, height, thickness)` + `geometry.assign_representation`
- `geometry.add_wall_representation(...)` + `geometry.edit_object_placement(...)` for an opening body
- `feature.add_feature(f, feature=opening, element=wall)` creates `IfcRelVoidsElement`
- `ifcopenshell.geom.create_shape(settings, element)` + `ifcopenshell.util.shape.get_vertices/get_volume` to extract meshes

## Results

- IFC4 written and re-read. Entity counts as expected (1 project, site, building and storey, 4 walls, 1 space, 1 opening, 1 voids relation).
- The opening really cuts the wall: Wall 1 volume = **2.322 m³** = 2.7 − (0.9 × 2.1 × 0.2).
- Net floor area via Shapely = 18.24 m² = (5 − 0.2) × (4 − 0.2).

## Notes for Phase 3

- `create_shape` with default settings returns **local** coordinates. Use world-coordinate settings for viewer and plan extraction.
- Centre-line walls overlap at the corners (walls 2 and 4 are full length). Wall joins/connections need `IfcRelConnectsPathElements` handling or trimmed lengths.
- `IfcSpace` has no geometry yet. Phase 3 adds space boundaries/representation so areas come from the model, not from input numbers.
- IfcOpenShell is LGPL: we use it unmodified as a separate Python worker process, which keeps the obligations simple (see `docs/design-decisions/licences.md`).
