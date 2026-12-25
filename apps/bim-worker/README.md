# formgrid-bim-worker

Building jobs (Phase 3, ADR-008). IFC is the authoritative building model (ADR-003).

- `src/formgrid_bim/` (Python 3.12, IfcOpenShell 0.9.0.post1, Shapely): builds the IFC with
  `ifcopenshell.api`, re-opens and measures it, derives the GLB, floor plans, elevations and section.
  Entry point: `python -I -m formgrid_bim build --spec <job>/spec.json --out <job>/out --revision N`.
- `runner/` (TypeScript): claims `ifcopenshell` jobs from Convex, runs the Python engine through
  `@formgrid/bim-adapter`, validates with `@formgrid/geometry-validation`, uploads, completes the job.

```sh
cd apps/bim-worker
uv sync            # pinned engine into .venv
uv run pytest -q   # reference buildings, hand-checked areas
# from the repo root, with the local stack running:
CONVEX_URL=http://127.0.0.1:3210 npx tsx apps/bim-worker/runner/main.ts
```
