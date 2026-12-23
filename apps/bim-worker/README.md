# formgrid-bim-worker

Python worker around IfcOpenShell. IFC is the authoritative building model (ADR-003).

Status: Phase 0 smoke test only. Building generation is scheduled for **Phase 3** in `phases checker.md`.

```sh
cd apps/bim-worker
uv sync
uv run pytest -q
```
