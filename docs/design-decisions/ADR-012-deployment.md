# ADR-012: Deployment on one VPS with DokPloy (Phase 6)

Status: accepted (2026-12-25)

## Decisions

1. **One Compose app** in DokPloy: self-hosted Convex, SeaweedFS (S3), agent, CAD worker, BIM
   worker, web. Traefik (DokPloy) terminates HTTPS for four hosts only: web, Convex API, Convex
   site, file downloads. Workers and the agent are never routed and publish no ports.
2. **Pinned everything**: SolidCraft wheel by SHA-256, uv 0.8.5, pnpm 10.17.1, lockfiles frozen;
   Convex, SeaweedFS and Neo4j images must be given an explicit tag (`${…:?}`), never `latest`.
3. **Least privilege**: uid 10001, read-only root, no capabilities, `no-new-privileges`, tmpfs
   `/tmp`; the engines write only to the job volume (measured on Linux).
4. **Sizing from measurements** (docs/deployment/operations.md): two CAD loops (p95 halves,
   ~1.8 cores, ~350 MB), one BIM loop; container limits with headroom on 16 GB.
5. **Health**: HTTP checks for web/agent/api/Convex; a heartbeat file for the workers.
6. **Backups**: nightly Convex export (with file storage) + object sync with a checksum manifest
   and retention, plus DokPloy volume backups; restore drill documented and run once.
7. **Verification without Docker**: `pnpm check:deploy` (static), the image steps replayed on
   Linux, and the full stack run natively on Linux with every smoke test, a load test and a
   restore drill. Container builds, nginx, Traefik and DokPloy are verified only on the VPS.
