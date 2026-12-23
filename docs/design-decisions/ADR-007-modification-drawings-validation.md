# ADR-007: In-place modification, engine drawings and whole-design validation

- Status: Accepted (2026-12-23)
- Implemented in: `packages/design-schema/src/edit.ts`, `packages/cad-adapter/src/{pipeline,drawing,materials}.ts`,
  `packages/geometry-validation/src/design.ts`, `convex/{revisions,proposals,validation}.ts`, `convex/lib/{build,repair}.ts`
- Verified by: `packages/cad-adapter/test/modify.integration.test.ts` (real SolidCraft 0.69.1),
  `tests/convex/revisions.test.ts`, `infrastructure/scripts/e2e-smoke.ts` (live stack)

## Context

Phase 2 (§23) needs changes to operate on the existing revision (§12), reproducible revisions with
restore (§5.8), geometry-derived drawings (§14.2) and deterministic validation (§13). The Phase 2
spike against the installed engine established what SolidCraft can do (see the engine notes).

## Decisions

### 1. A change is a diff, applied to the parent's native file

`diffSpecifications(parent, next)` (design-schema) compares the two resolved recipes in the flat
parameter vocabulary and groups every key into a feature group (`body`, `shell`, `holes`, `vents`).
The CAD adapter's `modifyFromSpec` then:

1. opens the parent revision's `.sc` (downloaded through a signed URL into the job's work dir);
2. deletes removed feature groups with `timeline.delete` and their parameters with `parameters.delete`;
3. sets changed values with `set_parameter` (positions are parameter expressions, so holes and
   slots follow);
4. adds new groups as one validated `batch` of the translator's commands for those groups only;
5. replaces a group whose **count** changes (vent slots), because the feature count changes.

Each revision stores its **feature map** (group → engine feature id and name). For revisions made
before Phase 2 the map is reconstructed from the deterministic recipe and refused if the engine's
timeline length disagrees. A change of part type is **not** a modification: the backend plans it
as an explicit `rebuild` (still a child revision) and the UI says so.

Each revision stores both `operations` (what ran for it, e.g. `open → set_parameter`) and
`commands` (the full recipe that replays it from an empty design).

### 2. Pending changes before the engine runs

With a revision present, an agent specification becomes a `proposedChanges` row with the backend's
diff, applied only by the user. Applying re-validates the spec. A proposal whose base revision is
no longer current is marked `superseded` at the moment the current revision moves (in
`completeJob` and `restore`; marking it inside a throwing mutation would be rolled back).
Panel edits (`modifyParameters`) show the same diff live (computed with the same design-schema
code) and carry `baseRevisionId` to refuse stale edits.

### 3. Rollback and the bounded repair loop

- A revision that **fails validation** is stored (for inspection) but never becomes current; the
  last good revision stays live. A failed job changes nothing.
- An agent-originated job that fails for a design reason (`ENGINE_ERROR`, `TRANSLATION_FAILED`,
  `MODIFICATION_UNSUPPORTED`, `VALIDATION_FAILED`, …) gives the agent **one** repair turn that sees
  the failure in the conversation (`MAX_REPAIR_ATTEMPTS = 1`). The repair turn's own jobs are not
  repaired again; the user gets an explicit stop message. Infrastructure failures (timeouts,
  crashes) are not sent to the agent; the job's own bounded retries cover them.
- With a revision present the repair turn produces a proposal, so nothing is applied without the
  user.

### 4. Drawings come from the engine, per revision

The drawing is made by SolidCraft's drawing module for every revision (never reused from the
parent, never drawn in the browser): ISO A3, first-angle, front/side/top views with hidden lines
dashed, dimensions from the model's features (`drawing.dimension.from_model`), section A–A, a
hole note with **engine-measured** centres (`body_topology`), title block (part number, revision,
material, mass, "Created by FORMGRID (generated)", "Approved by" left empty) and a revision row.
The sheet layout is computed from the engine's own view boundaries (`drawing.view.inspect`): the
largest standard scale at which section A–A fits the free quadrant without touching another view,
the border or the title block. `drawing.check` runs on every sheet; its findings become
validation findings. Exports: SVG (white and blueprint paper), PDF, DXF, each verified.

### 5. Whole-design validation and states

`validateDesign` (geometry-validation) adds to the Phase 1 measurement checks: failed features,
engine parameters read back in mm with the specified values (unit mismatches), required objects,
constraints (thickness, min/max dimension, bounding box = design boundary, clearance), component
interference (single-part: not applicable, stated), export signatures (GLB, STEP, STL triangle
count, PDF, SVG, DXF, native), the engine drawing check, and material/mass.

States: any error → **Validation failed**; otherwise any warning (a check that cannot be decided
deterministically, an unknown material, a drawing problem) → **Requires engineering review**;
otherwise **Geometry validated**. **Professionally reviewed** is shown but cannot be set: it needs
real review records (Phase 5).

The validation agent (`/v1/explain`) only explains findings and proposes fixes; its text is stored
next to the unchanged result, labelled advisory.

### 6. Materials and mass

Mass comes only from an engine library material (`material.assign`, density from `material.list`
of the installed engine). A spec material that is not in the library is reported, never
approximated. No material → no mass.

### 7. Restore and duplicate

Restore creates a **new** revision that reinstates an earlier revision's state and references the
same immutable files (identical checksums); it is refused for failed revisions, for the current
revision and while a build runs. Duplicate creates a new project that the engine **rebuilds** from
the revision's specification (re-measured, not trusted).

## Consequences

- Revision numbers are reserved when a job is claimed (the drawing's title block needs it), so a
  failed build can leave a gap in the numbering. The history shows what happened to each number.
- The browser's measurement tool picks points on the exported mesh; the engine's measurements in
  the properties panel remain the reference, and the UI says so. The viewer's section plane is a
  display clip, also labelled as such; engine section views are in the drawing.
