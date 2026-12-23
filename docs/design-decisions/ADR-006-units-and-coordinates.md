# ADR-006: Units and coordinate conventions

- Status: Accepted (2026-12-22)
- Implemented in: `packages/design-schema/src/units.ts` (tested)

## Decision

- Mechanical canonical unit: **millimetre** (SolidCraft's design unit; points `[x,y,z]` in mm, angles in degrees).
- Architectural canonical unit: **metre** (IFC project unit). Architectural specs may be written in m or mm only.
- Supported input units: mm, cm, m, in (25.4 mm exact), ft (304.8 mm exact).
- Every conversion goes through `toMillimetres` / `fromMillimetres` / `convertLength`. Non-finite values throw.
- Measured-vs-requested comparisons use `lengthsEqual` with a default 0.001 mm tolerance (overridable per validation requirement).
- Coordinate system: right-handed, **Z-up** in specs and engines; viewer conversion per ADR-005.
- Dimensions given as bare numbers in a spec must be > 0. Signed values use `{ kind: "offset" }`.
