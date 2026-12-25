# ADR-003: BIM engine integration (IfcOpenShell)

- Status: Accepted (2026-12-22)
- Evidence: `docs/engine-integration/ifcopenshell/README.md`

## Decision

1. **IFC (IFC4) is the authoritative building model.** Floor plans, elevations, schedules and browser meshes are derived from it, never the reverse.
2. A separate **Python worker** (`apps/bim-worker`, Python 3.12, `uv`) uses `ifcopenshell==0.9.0.post1` via the documented `ifcopenshell.api.<module>.<function>` calls only. It is called from TypeScript through `packages/bim-adapter` via the job queue.
3. Units: IFC project length unit is the **metre**, assigned explicitly with `unit.add_si_unit` (LENGTHUNIT, AREAUNIT, VOLUMEUNIT, no prefix). The spec may use mm, cm or m; conversion happens only through `toMetres` in `@formgrid/design-schema` and `to_m` in the worker (ADR-006).
   > Corrected 2026-12-25: this point said metres were the `assign_unit` default. They are not: its no-argument default is millimetres ("for testing purposes"), which is why Phase 3 assigns units explicitly.
4. Planar validation (areas, overlaps, openings in host walls) uses **Shapely**. Layout optimisation uses **OR-Tools CP-SAT** (Phase 4).
5. Bonsai (GPL) is a reference only.

## Consequences

- LGPL is satisfied by keeping IfcOpenShell an unmodified, separately installed library in its own process.
- Wall joins, space geometry and world-coordinate extraction are known Phase 3 work.
