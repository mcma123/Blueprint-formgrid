# @formgrid/cad-worker

Local job runner (ADR-004): claims `designJobs` from Convex with `WORKER_SECRET`, builds the
spec with the real SolidCraft engine through `@formgrid/cad-adapter` in
`<CAD_WORK_ROOT>/<projectId>/<jobId>`, uploads `.sc`/GLB/STEP via signed URLs, reports
progress, honours cancellation at stage boundaries, retries only infrastructure failures
(max 2 attempts) and deletes its scratch folder afterwards.

Run: `pnpm --filter @formgrid/cad-worker dev` with `CONVEX_URL`, `WORKER_SECRET` and storage env.
`CAD_CONCURRENCY` (default 1) sets parallel loops.
