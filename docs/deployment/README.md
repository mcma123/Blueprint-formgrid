# Deployment and local stack

## Local stack (verified on the Phase 1 machine, no Docker)

Six processes. Secrets live in the git-ignored `.env.local` at the repo root.

| Process                            | Command                                      | Port             |
| ---------------------------------- | -------------------------------------------- | ---------------- |
| Convex (local backend + live push) | `CONVEX_AGENT_MODE=anonymous npx convex dev` | 3210 / 3211      |
| Dev object store                   | `tsx apps/api/src/main.ts`                   | 3300             |
| CAD worker                         | `tsx apps/cad-worker/src/main.ts`            | none (dials out) |
| BIM worker (Phase 3)               | `tsx apps/bim-worker/runner/main.ts`         | none (dials out) |
| Agent                              | `tsx apps/agent/src/main.ts`                 | 3400             |
| Web                                | `pnpm --filter @formgrid/web dev`            | 5180             |

One-time setup:

1. `pnpm install`, then install the engines: `uv tool run --from solidcraft==0.69.1 solidcraft --version`,
   and `cd apps/bim-worker && uv sync` (IfcOpenShell 0.9.0.post1 in `apps/bim-worker/.venv`).
2. Add to `.env.local`: `WORKER_SECRET`, `STORAGE_BACKEND=local`, `STORAGE_SIGNING_SECRET`,
   `LOCAL_STORAGE_URL=http://127.0.0.1:3300`, `AGENT_SECRET` (random, 32+ bytes each), and
   optionally `ANTHROPIC_API_KEY` (or another provider key with `AGENT_MODEL`).
3. Copy them to the Convex deployment: `npx convex env set NAME value` for `WORKER_SECRET`,
   `STORAGE_BACKEND`, `STORAGE_SIGNING_SECRET`, `LOCAL_STORAGE_URL`, `AGENT_SECRET`, and
   `AGENT_URL=http://127.0.0.1:3400`.
4. `apps/web/.env.local`: `VITE_CONVEX_URL=http://127.0.0.1:3210`.
5. Start the storage server with `WEB_ORIGINS=http://127.0.0.1:5180,http://localhost:5180` and
   `LOCAL_STORAGE_DIR=.data/storage`; start the worker with `CONVEX_URL=http://127.0.0.1:3210`.

Verify against the running stack:

- `CONVEX_URL=http://127.0.0.1:3210 pnpm smoke:e2e`: parts (Phase 1–2: build, modify, restore, isolation).
- `CONVEX_URL=http://127.0.0.1:3210 pnpm smoke:agent`: real prompts through the configured model (needs a provider key):
  house prompt → IFC, Pi prompt → part, "10 mm taller", "increase shaft diameter by 15 mm", "add four mounting holes", a clarifying question.
- `CONVEX_URL=http://127.0.0.1:3210 pnpm smoke:bim`: buildings (Phase 3: reference room, openings, house, rebuild, restore, isolation).
- `CONVEX_URL=http://127.0.0.1:3210 npx tsx infrastructure/scripts/ui-snapshots.ts`: drives the installed Chrome/Edge headless
  over DevTools with a throwaway local account, checks the studio (viewer tools, drawings, history, validation,
  architecture mode) and saves screenshots to `.data/ui-snapshots/`. Local hosts only.

## Containers and production (Phase 6)

- Images: `infrastructure/docker/*` (web, node-service for agent/api, cad-worker, bim-worker).
- Local/staging stack: `infrastructure/compose/docker-compose.yml`; production: `infrastructure/dokploy/docker-compose.yml`.
- `pnpm check:deploy`: static checks of both compose files, the Dockerfiles and `.dockerignore` (no Docker needed).
- Deploying: [`vps.md`](vps.md). Backups: [`backup.md`](backup.md). Logs, health, measured resources and limits: [`operations.md`](operations.md).

**What was verified without Docker (2026-12-25):** the images' build steps replayed on Linux (WSL
Ubuntu 24.04): frozen pnpm install, SolidCraft 0.69.1 from its hash-checked wheel (native engine
needs only glibc ≥ 2.35, libm, libgcc), `uv sync --frozen` for IfcOpenShell; 22 real-engine CAD
tests, 21 Python and 10 BIM adapter tests passed. The whole stack then ran natively on Linux
(Convex backend release 26984c6, storage, both workers, agent) and passed `smoke:deploy`
(web checks skipped), `smoke:e2e`, `smoke:bim`, `smoke:collab`, `smoke:assembly`, a 40-job load
test and a backup/restore drill. **Not verified:** building or running the images under Docker,
the nginx web container, Traefik/HTTPS and DokPloy itself — those run on the VPS.
