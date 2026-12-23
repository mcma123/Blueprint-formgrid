# infrastructure/compose

`docker-compose.yml` runs Convex (self-hosted), SeaweedFS (S3), the agent, the CAD worker and
the web app on one host.

**Status: written, not yet run.** The Phase 1 development machine has no Docker, so this file
has not been started end to end. Phase 6 verifies it on the VPS. The same services run today
without Docker (see `docs/deployment/README.md`, "Local stack").

Before first start: copy `seaweedfs-s3.json.example` to `seaweedfs-s3.json` with real keys
(git-ignored), and fill `.env` from `.env.example`. After Convex is up, set the deployment
variables (`WORKER_SECRET`, `AGENT_URL=http://agent:3400`, `AGENT_SECRET`, `STORAGE_BACKEND=s3`,
`S3_*`) with `npx convex env set`. Put the reverse proxy (DokPloy/Traefik) in front of `web`,
`convex` (3210/3211) and `seaweedfs` (8333, for signed-URL downloads only). The agent and the
worker are never exposed (§21).
