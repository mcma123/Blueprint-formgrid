# Operations: logs, health, resources, limits

## Logs

Every service writes one JSON object per line: `{ts, level, service, msg, …fields}`
(`@formgrid/shared` logger; credential-like fields and API-key-shaped strings are redacted).
Docker rotates them (`json-file`, 10 MB × 5). Convex function logs and alert state changes are
in the Convex logs; alerts, worker heartbeats, job metrics and grouped errors are on `/app/ops`.

## Health checks and restarts

| Service                | Check                                                                                                                                                                                          |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| web                    | `GET /healthz` (nginx)                                                                                                                                                                         |
| agent, api             | `GET /health`                                                                                                                                                                                  |
| convex                 | `GET /version` (as in the Convex self-hosted compose)                                                                                                                                          |
| cad-worker, bim-worker | `infrastructure/docker/healthcheck-worker.mjs`: the poll loop or a job's progress touched `WORKER_HEALTH_FILE` within 120 s (verified on Linux: healthy while running, unhealthy when missing) |

All services `restart: unless-stopped`. Workers also report heartbeats to Convex; the
`worker_down` alert fires after 2 min of silence.

## MCP and exposure

SolidCraft's MCP server is a child process of the CAD worker on stdin/stdout: it listens on no
port. Workers have no published or routed ports (they only dial out to Convex and storage); the
agent is reachable only on the internal network with a bearer secret. Traefik routes exactly four
HTTPS hosts: web, Convex API, Convex site, file downloads. `pnpm check:deploy` enforces this.

## Measured resources (2026-12-25, native Linux, WSL Ubuntu 24.04, 4 vCPU / 3 GB)

Same code and engines as the images, run with `infrastructure/scripts/measure-resources.ts`
during `pnpm load:test` (mixed parts and buildings):

| Process                     | Peak memory | CPU                                 |
| --------------------------- | ----------- | ----------------------------------- |
| SolidCraft engine, 1 loop   | 178 MB      | ~1 core while a job runs            |
| SolidCraft engines, 2 loops | 351 MB      | ~1.8 cores                          |
| IfcOpenShell python         | 77–101 MB   | bursts of 1.4–1.7 cores             |
| cad-worker node             | 222 MB      | < 0.1 core                          |
| bim-worker node             | 163 MB      | < 0.1 core                          |
| agent node                  | 301 MB      | < 0.1 core (model calls are remote) |
| Convex backend              | 613 MB      | ~0.3 core                           |
| Whole host                  | 2.1 GB      |                                     |

| Load                                     | CAD loops | Result                                                                           |
| ---------------------------------------- | --------- | -------------------------------------------------------------------------------- |
| 16 jobs at once (12 parts, 4 buildings)  | 1         | all completed; parts p95 end-to-end 36.6 s; 0.39 jobs/s                          |
| 16 jobs at once                          | 2         | all completed; parts p95 17.3 s; 0.73 jobs/s                                     |
| 40 jobs at once (30 parts, 10 buildings) | 2         | all completed, none failed; parts p95 47.1 s; 0.77 jobs/s; memory flat at 2.1 GB |

Limits chosen from these (VPS has 16 GB, so all leave headroom): convex 1 CPU / 3 GB,
cad-worker 2 CPU / 3 GB with 2 loops, bim-worker 1 CPU / 2 GB with 1 loop, agent 0.5 / 768 MB,
seaweedfs 0.5 / 1 GB, web 0.25 / 128 MB. Re-measure on the VPS with `docker stats` and
`pnpm load:test`; model-backed jobs (agent turns) are limited by the provider, not the VPS.

## Concurrency

Per-user limits (Phase 5): 30 messages/min, 20 jobs/10 min. Worker loops: CAD 2, BIM 1 —
more loops than cores only lengthens every job.
