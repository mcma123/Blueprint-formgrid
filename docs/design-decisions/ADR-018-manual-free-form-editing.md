# ADR-018: Manual editing of free-form designs

**Status:** accepted (2026-12-29)

## Context

Phase 9 made the agent draft free-form designs by default. Manual editing (Phase 8) covered only
fixed part types and room-layout buildings. Users who liked a draft therefore had no way to
continue by hand, and the Edit button was hidden for buildings.

## Decision

- **One "Edit design" button** for every design, routed by kind:
  - fixed-type parts and assemblies: Phase 8 handles;
  - free-form parts: a step editor with a 3D preview;
  - room-layout buildings: the room plan editor plus **Make free-form**;
  - free-form buildings: the free-form building editor.
- **Same contract as Phase 8.** Edits are pending previews with undo and redo. Apply sends one
  batch through the backend's own validation, and the engine rebuilds and measures a new revision.
- **Free-form parts:** a new canvas edit `{ op: "form", operations }` replaces the part's steps.
  - `applyCanvasEdits` checks it with the resolver.
  - Free-form parts are always rebuilt when their steps differ (`diffSpecifications` previously saw
    no flat parameters and reported "no change").
- **Free-form buildings:** `modifyBuilding` now accepts both versions.
  - 1.0 may become 2.0 ("Make free-form"); 2.0 stays 2.0.
  - The edit operations are pure functions (`form-building-edit.ts`).
  - Validation issues are mapped to the item at fault.
- **Make free-form** (`buildingToForm`) reproduces what the worker builds for 1.0 with exact
  rectilinear regions:
  - footprint rings become ring walls;
  - interior runs are lengthened by half their thickness, like `WallLine.extended`;
  - room net outlines are the rectangle minus the wall bodies and stair voids. Spaces gained
    optional `holes` for those voids;
  - slab and roof regions are the rooms grown by half the exterior wall (plus the roof overhang),
    which is exactly a mitred buffer of a union of rectangles.
- **Openings must not span a corner** of their wall. Smooth joints, such as the two arcs of a
  circle, are allowed. New openings go in the middle of the wall's longest piece.

## Consequences

- Any agent draft can be continued by hand, and agent and hand edits alternate on the same
  revision history.
- Converted buildings measure the same room areas, extent, openings and material volume as the
  room-based original (`apps/bim-worker/tests/test_convert.py`, golden files in
  `fixtures/buildings-converted`).
- The 3D preview of a free-form part is drawn by the browser (three.js primitives, extrude, lathe),
  labelled as not built. Only the engine's rebuild is authoritative.
