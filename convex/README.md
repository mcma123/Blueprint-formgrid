# convex/

Convex backend: application state, permissions, revisions and job status (ADR-001).

| Module                                          | Purpose                                                                  |
| ----------------------------------------------- | ------------------------------------------------------------------------ |
| `schema.ts`                                     | Phase 1 data model (§15)                                                 |
| `auth.ts`, `auth.config.ts`, `convex.config.ts` | Convex Auth 2.1, username + password                                     |
| `permissions.ts`                                | Every public function authorises through here (owner-only in Phase 1)    |
| `projects.ts`, `messages.ts`                    | Projects and the design conversation                                     |
| `agent.ts`                                      | Calls the agent service, re-validates its structured output, queues jobs |
| `specifications.ts`                             | Manual (no-AI) parameter path, same validation gate                      |
| `designJobs.ts`, `worker.ts`                    | Job lifecycle; worker API authenticated by `WORKER_SECRET`               |
| `revisions.ts`, `artifacts.ts`                  | Revisions, signed download URLs, verified attachment uploads             |

Deployment environment variables: `WORKER_SECRET`, `AGENT_URL`, `AGENT_SECRET`,
`STORAGE_BACKEND` (+ `LOCAL_STORAGE_URL`/`STORAGE_SIGNING_SECRET` or the `S3_*` set),
`SIGNED_URL_TTL_SECONDS`.
