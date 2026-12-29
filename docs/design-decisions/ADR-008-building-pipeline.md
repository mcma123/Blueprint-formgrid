# ADR-008: Building pipeline (Phase 3)

> Update 2026-12-29: rectangular rooms remain the 1.0 schema and the quick-layout shortcut; free-form buildings (curves, domes, any element) are schemaVersion 2.0, see ADR-017.

- Status: Accepted (2026-12-25)
- Builds on: ADR-003 (IfcOpenShell), ADR-004 (jobs), ADR-005 (rendering), ADR-006 (units)
- Evidence: `apps/bim-worker/tests/test_build.py`, `packages/bim-adapter/test/bim.integration.test.ts`,
  `pnpm smoke:bim` and `infrastructure/scripts/ui-snapshots.ts` (live runs, 2026-12-25)

## Decision

1. **The building specification is the input; the IFC is the authority.** `@formgrid/design-schema`
   (`building.ts`) defines a single-storey building as rectangular rooms dimensioned to wall
   centrelines, openings on room sides, wall/slab/roof thicknesses and materials. The backend
   validates it (overlaps, connected footprint, openings within their side and storey, no two
   openings on one wall overlapping) before any job is queued.
2. **IFC built only through `ifcopenshell.api`** (`apps/bim-worker/src/formgrid_bim/build.py`).
   Walls are derived (exterior on the footprint boundary, interior on shared room edges, centred);
   spaces get extruded footprints (room minus the half-walls around it) and
   `Qto_SpaceBaseQuantities`; openings void their host wall (`IfcRelVoidsElement`) and are filled by
   an `IfcDoor`/`IfcWindow` (`IfcRelFillsElement`); slab, flat roof, optional columns and beams,
   one `IfcMaterial` per element, a `FORMGRID_Source` property set tracing each element to the spec.
   Every API call is recorded and stored as the revision's operation log.
3. **Everything else is derived from the written IFC.** The worker re-opens the file and measures it
   through IfcOpenShell's geometry kernel: space areas from IfcSpace geometry, opening and filling
   extents from their solids, schema conformance from `ifcopenshell.validate`. Plans (horizontal cut
   at 1.0 m), four elevations (projections drawn back to front) and section A–A (vertical cut) are
   SVG sheets computed from the element solids; the GLB for the viewer is written from the same
   meshes.
4. **Deterministic validation** (`@formgrid/geometry-validation` `validateBuilding`) compares the
   measurements with expectations computed from the spec by independent rectangle arithmetic
   (`expectedBuildingAreas`, `buildingExpectation`): areas within max(0.001 m², 0.1 %), openings in
   host walls and filled at the specified size, built extent equal to the envelope incl. overhang,
   IFC4 with no schema errors, metres, required objects, materials, file signatures.
5. **Jobs are routed by engine.** `designJobs.engine` is `solidcraft` or `ifcopenshell`; a worker
   claims only its engines (`claimJob({ engines })`, default `solidcraft`). `completeBimJob` stores
   the revision (IFC as the native file) through the same `saveRevision` path as CAD, including
   rollback of failed validation.
6. **A building change is a rebuild.** The IFC is regenerated from the edited spec (deterministic),
   so the history shows `rebuild`, identical specs are refused (`NO_CHANGE`), restore reuses the
   identical files.
7. **The architectural agent produces a room programme, not a plan.** The model extracts rooms and
   target areas; `programmeLayouts` (deterministic code) lays out a public band, a hall and a private
   band, places doors, windows, the front and garage doors, and offers three alternatives. The model
   never places walls or writes IFC.
8. **Browser:** the existing GLB viewer (ADR-005) with storey isolation; plans/elevations/section shown
   as the worker's SVG sheets; room schedule and element properties from the measured building summary.
   That Open's `web-ifc` is used in tests as an independent third-party IFC parser, not in the UI.

## Consequences

- One viewer for parts and buildings; no IFC parsing in the browser (smaller bundle, no WASM hosting).
  A full IFC viewer (That Open components) remains possible later because the IFC is always stored.
- Single storey only; multi-storey, stairs and pitched roofs are Phase 4 and are rejected with a clear
  message until then.
- Proposal cards (approve a diff first) exist for part edits only; building edits from the agent are
  queued directly as rebuilds and stay restorable.

## Addendum (Phase 4, 2026-12-25): storeys, stairs and quantities

- **Storeys stack exactly:** an upper storey sits at the storey below + its clear height + the slab, and
  every upper room must lie over the storey below (checked by the backend before any job). Up to 4
  storeys in the schema; the room-programme layout produces 1 or 2.
- **Stairs are straight flights between consecutive storeys**, inside one room on each storey, with
  risers ≤ 190 mm, goings ≥ 220 mm and width ≥ 0.8 m (deterministic rules in `building.ts`). The worker
  builds an `IfcStair` (stepped solid) on the lower storey and an `IfcOpeningElement` voiding the
  upper slab; the void is taken out of the upper room's floor area on both sides of the check.
- **Roofs** cover every part of a storey with nothing above it (eaves included).
- **Two-storey layout:** ground floor = public band + hall + a 2.4 m stair room; upper floor = stair
  room over itself, landing over the hall, upstairs rooms over the public band, so the upper footprint
  always lies within the ground floor.
- **Quantities / BOM** (`@formgrid/file-export`, `bom.forRevision`): generated on the server from the
  revision's measurements; every value carries its provenance; manufacturer, part number, supplier,
  price and availability are never filled without a sourcing step and stay "not sourced".
