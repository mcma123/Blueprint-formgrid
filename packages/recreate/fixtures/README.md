# Train mode ground truth

Generated from the reference buildings in `packages/design-schema/fixtures/buildings/` by the
BIM worker (`python -m formgrid_bim render-plan`), so every room, opening and dimension is known:

- `*.dxf`: millimetres ($INSUNITS = 4), double-line walls, room labels, door/window blocks, DIMENSIONs.
- `*.svg`: a plan at 40 px/m with millimetre dimension strings (scale must be confirmed).
- `*.png`: a scan-like raster at 50 px/m with blur and noise (vision model + pixel geometry).
- `*.plan.json`: the ingested (extracted) plans used by the TypeScript and Convex tests.

They are our own synthetic drawings; a real scanned plan should be added to the held-out set
once a user supplies one with permission.
