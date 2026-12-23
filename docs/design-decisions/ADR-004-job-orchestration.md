# ADR-004: Job orchestration

- Status: Accepted (2026-12-22)

## Decision

1. **Windmill** (self-hosted, unmodified, internal network only) runs long CAD/BIM jobs. It is triggered over its HTTP API (`jobs/run/p/<path>`) with a service token.
2. A thin **job-runner interface** in `packages/shared` (`submit`, `status`, `cancel`) has two implementations: Windmill (production) and a **local in-process queue** (dev and tests, where Docker/Windmill isn't available). Apify or other compute can be added later behind the same interface (§18).
3. Job lifecycle: `queued → running → validating → exporting → completed | failed | cancelled`. Progress is pushed to Convex `designJobs` by the worker through an authenticated Convex HTTP action.
4. **Idempotency key** = hash(projectId, parentRevisionId, normalized request). Duplicates return the existing job.
5. Bounded retries: at most 2 automatic retries, only for infrastructure failures (crash, timeout). Geometry and validation failures are never retried blindly; they go back to the agent's bounded repair loop (Phase 2.8).
6. Concurrency on the 4 vCPU VPS: CAD worker 2, BIM worker 1 (revisit with measurements).

## Consequences

- AGPL duties are avoided by not modifying or exposing Windmill (licences.md).
- The local queue keeps the MVP runnable without Windmill.

## Phase 1 implementation note (2026-12-22)

Windmill needs Docker, which the development machine does not have, so Phase 1 runs the
**local runner** this ADR allows: `apps/cad-worker` polls Convex (`worker.claimJob`) with a
lease (3 min), reports `running → validating → exporting → completed|failed|cancelled`,
de-duplicates by idempotency key, retries infrastructure errors only (max 2 attempts), and
re-queues jobs whose lease expired. The worker API is plain Convex mutations, so a Windmill
script can call the same functions later without changing the backend.
