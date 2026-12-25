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

## Phase 3 findings (IfcOpenShell 0.9.0.post1, verified 2026-12-25)

- `unit.assign_unit(f)` with no arguments assigns **millimetres** (its docstring calls this a testing
  convenience). FORMGRID assigns METRE / SQUARE_METRE / CUBIC_METRE explicitly with `unit.add_si_unit`.
- `geometry.create_2pt_wall(p1, p2, thickness)` puts the **whole thickness to the left** of p1→p2
  (probe: (0,0)→(5,0) with 0.2 m gives y ∈ [0, 0.2]). The builder shifts the line right by t/2 so
  walls are centred on room centrelines.
- `geometry.add_door_representation` defaults include a 25 mm casing and a panel offset that stick
  out of the opening and the wall face. Setting `LiningDepth` = wall thickness, casing and threshold
  to 0 and `LiningToPanelOffsetY` = t/2 makes the door fit its opening exactly.
- API functions are wrapped (`wrap_usecase`): `__module__` is `ifcopenshell.api` and `__name__` is
  `<module>.<function>`, so the recorded operation names are the full official names.
- Floating-point sums (4.2 + 3.4 = 7.6000000000000005 m) break shared edges: lengths are snapped to
  1 nm on conversion, or neighbouring rooms lose the wall between them (regression test).
- `ifcopenshell.geom.iterator` with `use-world-coords` returns openings already subtracted from walls;
  opening solids are measured separately with `create_shape`.
- `ifcopenshell.validate.validate(path, json_logger())` reports no schema errors for the reference
  buildings; That Open `web-ifc` 0.0.81 (MPL-2.0) opens the same files, finds every wall, space,
  door, window and void relation, and tessellates them with its own kernel.
