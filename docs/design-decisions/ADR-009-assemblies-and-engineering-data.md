# ADR-009: Assemblies and engineering data (Phase 4)

- Status: Accepted (2026-12-25)
- Evidence: `packages/cad-adapter/test/assembly.integration.test.ts` (real engine), `pnpm smoke:assembly`
  (live, incl. the conveyor prompt 3 of 3 runs), `tests/convex/assemblies.test.ts`

## Decision

1. **Assemblies reuse the verified part recipes.** A spec with 2–12 components builds each part inside
   its own SolidCraft component (`component.create`), then moves the occurrence (`occurrence.move`: an
   optional quarter turn about X/Y/Z, then a translation; `move_grounded` for the first, grounded part).
2. **Each part is validated where it ended up** (closed body, volume, placed bounding box predicted by
   `placeBox`), and `inspect.interference` must report no unintended overlap (touching is allowed). An
   overlapping assembly is stored for inspection but never becomes current.
3. **Assemblies are rebuilt on change** (no in-place diff), as are parts with rounded corners
   (`cornerRadius`, a `solid.fillet` on point-picked vertical edges, exact analytic volume).
4. **Joints and motion are not modelled yet**: the engine has them (`joint.create` …) but they need
   joint origins tied to geometry; parts are placed, not jointed.
5. **Engineering data is derived, never invented.** Per revision the backend records `components` and
   `relationships`; change impact follows the relationships; the project document (Markdown) and the
   optional knowledge graph (Cypher, MERGE on stable keys) are generated from stored data. Supplier
   fields come only from listings a person entered with a source URL; the BOM shows who and when.
6. **Exports added only after verification:** IGES, OBJ and 3MF (engine export tool, signature-checked);
   the JSON specification is downloadable. No import path is offered yet.
