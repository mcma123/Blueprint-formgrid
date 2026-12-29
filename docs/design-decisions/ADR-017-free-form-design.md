# ADR-017: Free-form design — the agent authors the geometry

**Status:** accepted (2026-12-29)

## Context

The agents could only fill in fixed templates. The architect agent wrote a room programme that code
laid out as rectangles under a flat roof, and the mechanical agent picked one of eight part types.
Asked for "a cylindrical concave building with a dome", the agent refused. Neither engine had that
limit: SolidCraft has sketches with arcs and splines, revolve, loft, sweep, sphere, cone, torus,
shell, fillet and booleans; IfcOpenShell 0.9 has profiles with arcs, extrusions, meshes and
booleans. The platform exists to bring the user's own design to life, not to pick from layouts.

## Decision

1. **Free-form building specification, schemaVersion 2.0** (`building-form.ts`). The author places
   every element: walls along paths of lines and three-point arcs, extruded outlines, revolved
   profiles, domes, lofts, boxes, and cuts. Spaces, openings along a wall's centreline, and stairs
   are included. Version 1.0 (rooms) is unchanged and still produced by the room-programme
   shortcut.
2. **Free-form part type `form`** (`form-part.ts`). Ordered solid operations build ONE body:
   primitives, extrude on an explicit plane, revolve, loft and sweep, each added, cut or
   intersected; then shell, fillet and chamfer.
3. **The model still never writes engine commands or IFC.** It writes the declarative spec,
   delivered as JSON text inside the structured output, because providers handle deep unions in
   structured output unreliably. Code parses it strictly (zod plus geometric checks), sends any
   problems back to the model with its previous draft (up to 3 calls per turn), and only then
   translates:
   - into allowlisted SolidCraft commands, each validated against the engine's schema
     (`formTranslator.ts`);
   - into official IfcOpenShell API calls (`form_build.py`).
4. **Validation stays measured and honest.**
   - Buildings: every authored element has a body; spaces measure their exact areas (arcs
     included); openings sit in their hosts; the built extent lies within the authored envelope.
   - Parts: one closed body, extent within the envelope of the added material, positive volume.
   - No analytic volume is claimed where none exists.
5. **Render and converse.**
   - Build reports carry the measured size and each element's volume.
   - A failed agent build is repaired automatically up to 3 times along the chain.
   - A successful one gets ONE review turn. In it the agent reads the report and either tells the
     user what was built, asking whether it matches, or corrects it.
   - A review's own builds are not reviewed again, so a request costs at most one extra turn.

## Verified conventions (SolidCraft 0.69.1, 2026-12-29)

- An explicit sketch plane `{origin, x_dir, y_dir}` maps sketch (u, v) to `origin + u·x_dir + v·y_dir`,
  and extrudes along `x_dir × y_dir`.
- `operation: join | cut | intersect` with `targets: [body]` works for box, cylinder, sphere, cone,
  torus, extrude, revolve and loft.
- `solid.torus` lies flat (axis Z).
- A revolve about `{type: "sketch_axis", axis: "y"}` turns about the sketch's vertical axis
  through its origin.

## Consequences

- Any form the engines can express can be designed through the chat; the fixed types and room
  layouts remain as fast shortcuts.
- Curved IFC geometry is tessellated: within 2 mm for plan curves and 5 mm for revolved and lofted
  surfaces. Tolerances in validation reflect this.
- The Phase 8 canvas handles and plan editor apply to 1.0 buildings and the fixed part types;
  free-form designs are edited through the chat.
- Outputs are design concepts, geometry-validated only: not structurally certified or
  construction-ready.
