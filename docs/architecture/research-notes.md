# Phase 0 research notes

Facts gathered 2026-12-22 from official docs, package registries (`npm view`, PyPI metadata) and
hands-on runs. "Verified" means it ran on our machine; "Documented" means it was only read in the docs.

## Engines (verified, see docs/engine-integration/)

- **SolidCraft 0.69.1**: MCP + CLI verified end to end. [Report](../engine-integration/solidcraft/README.md)
- **IfcOpenShell 0.9.0.post1**: IFC4 creation, openings, geometry extraction verified. [Report](../engine-integration/ifcopenshell/README.md)

## Mastra (documented; packages verified on npm)

- `@mastra/core` 1.91.0, `@mastra/mcp` 2.13.2, CLI `mastra` 1.44.1. Apache-2.0, except `ee/` folders (Mastra Enterprise License): **do not use `ee/` features.**
- Agents: `new Agent({ id, name, instructions, model: "provider/model", tools })`. Tools: `createTool({ id, description, inputSchema (zod), outputSchema, execute })`.
- Workflows: `createWorkflow(...).then(createStep(...)).commit()` with `.branch()` and `.parallel()`. Run status values: success / failed / suspended / tripwire / paused. Suspension suits clarification questions (§12 step 6).
- `MCPClient({ servers: { name: { command, args } | { url } } })`. We will **not** hand raw SolidCraft MCP tools to the LLM (see ADR-002). Agents get FORMGRID tools that create jobs.
- Peer dependency `zod ^3.25 || ^4`. We use zod 4.6.7. Node ≥ 22.13.
- Structured-output option names: not yet read. Check in Phase 1.11.4.

## Windmill (documented)

- Licence **AGPLv3** for the server. The API clients (`windmill-client` 1.918.0 on npm, `wmill` on PyPI) are Apache-2.0. Running it unmodified as our internal job runner is allowed. Offering Windmill itself to users, or modifying it, triggers AGPL duties. See licences.md.
- Self-host: official `docker-compose.yml` + Caddyfile + `.env`. The default admin credentials **must** be changed.
- Jobs: `POST /api/w/<ws>/jobs/run/p/<path>` (async → job UUID), `run_wait_result/...` (sync), `getJob` to poll. Bearer token.
- Worker groups via `WORKER_GROUP` and tags. Dedicated workers and autoscaling are Enterprise-only, so we don't rely on them.

## Convex (documented)

- `convex` 1.52.0 (Apache-2.0). `defineSchema` / `defineTable` / `v` validators, `.index()`, HTTP actions via `httpRouter`.
- **File storage caveat:** `storage.getUrl()` URLs are bearer URLs that can't be revoked short of deleting the file. Engineering artifacts therefore go to S3 with short-lived signed URLs (ADR-001).
- Self-hosting: `convex-backend` under FSL (Apache-2.0 after two years; no competing product). Convex Cloud is the default for Phase 1. Self-hosting is a later option.
- Convex Auth v2 (`@convex-dev/auth` 2.1.0, Apache-2.0): password, passkeys, OAuth (Apple, Google, GitHub, Discord). Self-hosted support is not stated in the docs.

## Viewers

- That Open: `@thatopen/components` 3.6.1, `@thatopen/components-front` 3.6.2, `@thatopen/fragments` 3.6.2 (MIT). `web-ifc` 0.0.81 (**MPL-2.0**: file-level copyleft, fine when used unmodified).
- `three` 0.188.0, `@react-three/fiber` 9.8.2, `@react-three/drei` 10.7.9 (MIT).
- SolidCraft web embed: same-origin only (see the SolidCraft report).

## Bonsai (documented)

- A Blender add-on for IFC authoring built on IfcOpenShell. Licence **GPL-3.0-or-later**, unlike IfcOpenShell core (LGPL). **Use as a UX and workflow reference only. Never copy or link its code.**

## Optimisation and planar geometry (verified)

- Google OR-Tools `ortools` 9.15.6755 (Apache-2.0). A CP-SAT `NoOverlap` layout of two rooms solved OPTIMAL (span 7 m). Python, so it fits the BIM worker.
- Shapely 2.2.0 (BSD-3-Clause), already a dependency of IfcOpenShell: polygon areas, overlaps, containment for §13 checks.

## Object storage (documented)

- **MinIO community: archived 2026-04-25**, source-only, AGPLv3. **Not chosen.**
- **SeaweedFS** (Apache-2.0) has a full S3 gateway (`:8333`): **chosen** for self-hosting (ADR-001).
- Garage implements S3 too. Its licence wasn't confirmed, so it is not chosen.
- Client: `@aws-sdk/client-s3` + `@aws-sdk/s3-request-presigner` 3.1195.0 (Apache-2.0).

## Toolchain pins

- Node 24 (runtime ≥ 22.13), pnpm 10.17.1, Turborepo 2.11.17, Vitest 5.1.2, ESLint 10.17 + typescript-eslint 8.77.
- **TypeScript pinned to 6.0.3, not 7.x**: typescript-eslint 8.77 supports `typescript >=4.8.4 <6.1.0`.
- Python 3.12 managed with `uv`.
