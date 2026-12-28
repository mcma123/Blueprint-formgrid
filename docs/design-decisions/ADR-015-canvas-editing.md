# ADR-015: Editing on the canvas

Status: accepted (2026-12-28), Phase 8.

## Context

Until Phase 8 a design changed only through the AI chat or the forms (`ParametersPanel`,
`BuildingForm`). Technical users asked to edit directly: drag the 3D part's sizes, type a dimension
on the model, move parts of an assembly, change quantities, and reshape the floor plan.

## Decision

**Edits are proposals; the engine stays the authority.** Dragging or typing on the canvas only
changes a pending copy of the specification. The 3D view draws a dashed outline labelled
"Preview — not built"; the plan editor marks pending changes the same way. Nothing on screen
pretends to be geometry until the user presses **Apply & rebuild**. The batch then goes to the
backend. It is checked like every other change, and the CAD or BIM engine builds and measures a
new revision.

**Live outline, then Apply** (the owner's choice). Several edits are collected with undo and redo
(Ctrl+Z / Ctrl+Y) and rebuilt once, rather than rebuilding on every mouse release.

**Same gates as every other source.**
- `specifications.applyCanvasEdits` (parts and assemblies) takes typed edits: `param`,
  `placement` (position, quarter-turn rotation) and `quantity`. It needs edit rights, refuses
  edits made against an older revision (`INVALID_STATE`, the pending edits stay in the browser),
  applies them with `applyComponentEdits` (`packages/design-schema/src/edit.ts`) and runs
  `checkSpecification` before `enqueueBuild`.
- `specifications.modifyBuilding` takes the edited building specification, refuses stale or
  unchanged plans, and validates with `parseBuildingSpecification`, exactly like the building
  form.
- The browser runs the same checks for live feedback: `previewSpec` for parts,
  `validateBuildingEdit` for plans. The backend never trusts them.

**Handles come from measured geometry.** A handle's position comes from the engine's measured
box of the part (the whole part, or that part in the assembly), never from a guess about how the
engine builds a shape. A size gets a drag handle only when the measured box shows how it grows:
from its start, or about its centre. Otherwise, and for rotated parts, the value can still be
typed in the edit panel. Drags snap to 1 mm (0.1 mm with Shift); the plan snaps to a selectable
grid (default 50 mm).

**Floor plan from the specification, not the drawing.** The plan editor draws the
specification's rectangles and openings, not the IFC-derived sheet. That is what is edited, and
the sheets, room schedule and quantities are rebuilt from the new IFC. Building quantities stay
measured and are never typed.

**Quantity means count.** In an assembly the CAD adapter builds one body per part and quantity
is a bill-of-materials count, so quantities are edited in the BOM for assemblies only. A single
part always builds one piece, so no quantity control is shown there.

## Consequences

- Every canvas change appears in History as a normal revision, with a requirement entry
  describing the edits ("Edited on the canvas: …" or "Edited on the plan: …").
- Viewers and reviewers see no edit controls; the backend refuses them anyway.
- Not covered: dragging hole positions (hole sizes and spacing are typed), editing stairs in the
  plan (building form), and free rotation (quarter turns only, as the schema allows).

## Verification

- Unit tests: `packages/design-schema/test/building-edit.test.ts` and the canvas cases in
  `edit.test.ts`.
- Backend: `tests/convex/canvas.test.ts`.
- Live, against the real engines: `UI_ONLY=canvas tsx infrastructure/scripts/ui-snapshots.ts`
  (21 checks). It drags a handle and types a length, which the engine measures at 130 mm. It moves
  an assembly part by 10 mm and changes a quantity. On the plan it drags a wall, is refused on an
  overlap and adds a window: the IFC's studio area grows and the window count rises by one.
