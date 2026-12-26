# ADR-010: Execution adapter, imports and layout optimisation (Phase 4)

Status: accepted (2026-12-25)

## Context

Phase 4 asked for a generic way to run worker tools on other compute (§18), import of existing
CAD/BIM files (§20) and constraint optimisation (§11, OR-Tools). Windmill, Apify and a remote
compute host are not available on this machine; nothing may be claimed that is not verified.

## Decisions

1. **`@formgrid/execution`.** One `ExecutionBackend` interface. `LocalProcessBackend` spawns a
   named tool (allowlisted by name, scrubbed environment, timeout). `HttpComputeBackend` posts the
   task and its input files to a compute service and takes back the output folder, every file
   checked against its SHA-256 and confined to the job folder; https is required except on
   loopback, and the service needs a bearer token (≥ 16 characters, constant-time compare).
   `createComputeServer` is that service. `FORMGRID_COMPUTE_URL` + `FORMGRID_COMPUTE_TOKEN`
   switch the BIM worker to it; unset, everything runs locally as before. Windmill or Apify would
   be further backends behind the same interface; neither is configured, so neither is claimed.
2. **CAD import** is a typed session method (`importFile`), like save and export, never an
   allowlisted command: `file.insert_step` (STEP, IGES; engine reader, flattened) and
   `file.insert_mesh` (STL, OBJ; millimetres). An import has no specification, so its best status
   is `requires_engineering_review`; measurements and exports are still verified.
3. **IFC import** reads the untrusted file with IfcOpenShell (signature and size checked, output
   confined to the job folder) and reports storeys, spaces with measured areas, element counts
   and schema issues, plus a GLB preview. Also capped at "requires engineering review".
4. **Layout optimisation** uses OR-Tools CP-SAT (Apache-2.0, pinned 9.15.6755): rooms on a
   100 mm grid inside a footprint, no overlaps (NoOverlap2D), minimum area/side, maximum aspect,
   requested adjacencies sharing ≥ `minShared` of wall; maximises floor area used. Every answer
   is re-checked with shapely; a failed check is an error, never a result. Infeasible requests
   are reported as infeasible.

5. **Importing an attachment as a part** (studio "Import as part", `imports.fromAttachment`): the
   part specification gets an `imported` component whose `source` names the attachment (format,
   artifact id, storage key). Every build checks that the source is a ready attachment of the same
   project, and the CAD worker refuses keys outside the project's attachments, so no
   specification — manual or agent-written — can reach another project's files. STEP/IGES/STL/OBJ
   go through the engine importers; a 2D DXF outline goes into a sketch as text
   (`sketch.insert_dxf`, no file path) and is extruded by the thickness the user enters. Mesh
   imports (STL/OBJ) produce GLB/STL/OBJ/3MF but not STEP/IGES, which need solid faces. The agent
   cannot draft imported parts and says the button exists instead of claiming to read files.

## Not done (kept open)

- Imported parts inside assemblies (an import is built on its own for now).
- The optimiser is not yet called by the architectural agent; the deterministic layout rules
  (ADR-008) still lay out programmes.
