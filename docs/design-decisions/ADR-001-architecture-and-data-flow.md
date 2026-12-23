# ADR-001: Overall architecture and data flow

- Status: Accepted (2026-12-22)
- Context: §6.2 requires that the AI reasons, a geometry engine constructs and a validator verifies, with long CAD work kept out of requests and mutations.

## Decision

```
Web (React/Vite) ──reactive queries──▶ Convex (state, auth, permissions, revisions, job status)
      │                                   │ actions enqueue jobs / receive progress
      │ prompts                           ▼
      └────────────▶ Agent service (Mastra) ──typed tools──▶ Job API ──▶ Windmill queue
                        │ produces design SPEC (zod-validated)              │
                        ▼                                                   ▼
                 @formgrid/design-schema               cad-worker (TS) ─▶ solidcraft-cli (MCP stdio / CLI)
                                                       bim-worker (Py) ─▶ IfcOpenShell
                                                              │ measure → geometry-validation
                                                              ▼
                                               S3 (SeaweedFS) artifacts + Convex metadata
```

1. **Convex** is the system of record for app data: projects, revisions, conversations, jobs, artifact metadata and permissions. Clients update reactively.
2. **The agent never runs geometry.** It turns prompts into a `DesignSpecification`, plans, and calls FORMGRID tools that create jobs.
3. **Workers** own all engine processes. One engine process per job, with a per-project working directory.
4. **Artifacts** (`.sc`, `.ifc`, STEP, GLB, SVG, PNG) live in S3-compatible storage under `projects/<projectId>/revisions/<revisionId>/…`, with a content hash. They are served only through short-lived signed URLs, never Convex bearer URLs.
5. **Validation** is deterministic code (`geometry-validation`) fed by engine measurements. The LLM only explains the results.
6. Optional modules (Neo4j, Apify) sit behind feature flags that are off by default.

## Consequences

- Engines can be swapped behind `cad-adapter` / `bim-adapter` without touching UI or agents.
- An extra service hop for every design change is accepted in exchange for isolation and reproducibility.
