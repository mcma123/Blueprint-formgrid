# Deploying FORMGRID to the VPS with DokPloy

Target: Hostinger VPS, 4 vCPU / 16 GB RAM, Ubuntu, DokPloy installed (it brings Docker and
Traefik). **Status: prepared, not yet deployed.** Every step below either reuses a command that
was run during Phase 6 (see `operations.md`) or is taken from the DokPloy / Convex self-hosting
docs cited inline; anything marked _(confirm on the VPS)_ could not be run without Docker.

## Option A (current): backend on Convex cloud

Use this when the Convex backend runs on Convex cloud (project `formgrid`, deployment
`cheery-possum-752`). The VPS runs the web app, the agent, the CAD/BIM workers and file storage.

1. **DNS:** three A records to the VPS IP: `APP_HOST` (web), `AGENT_HOST` (agent; Convex cloud
   calls it) and `FILES_HOST` (SeaweedFS S3; signed downloads).
2. **DokPloy:** Create Service → **Compose** (not Application: there is no root `Dockerfile`) →
   provider GitHub, repository `Blueprint-formgrid`, branch `main`, **Compose Path**
   `./infrastructure/dokploy/docker-compose.cloud.yml` (Save; the default `./docker-compose.yml`
   gives "Compose file not found").
3. **Environment** (DokPloy → Environment; written to `.env`, never committed):
   - `CONVEX_URL=https://cheery-possum-752.convex.cloud`
   - `WORKER_SECRET`, `AGENT_SECRET`: the same values as on the Convex deployment
     (`npx convex env list --include-values` on your machine).
   - `OPENROUTER_API_KEY`, `AGENT_MODEL=openrouter/deepseek/deepseek-v4.1-flash-1214`
   - `APP_HOST`, `AGENT_HOST`, `FILES_HOST`, `SEAWEEDFS_IMAGE` (a pinned chrislusf/seaweedfs tag)
   - `STORAGE_BACKEND=s3`, `S3_ENDPOINT=http://seaweedfs:8333`, `S3_BUCKET`, `S3_REGION`,
     `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`
4. **File mount:** DokPloy → Advanced → Mounts → File Mount, file path `seaweedfs-s3.json`, content
   from `infrastructure/compose/seaweedfs-s3.json.example` with the same S3 keys. DokPloy keeps it
   in `files/` beside the cloned code; the compose file (two folders down) reads it as
   `../../../files/seaweedfs-s3.json`.
5. **Deploy.** Then point the Convex cloud deployment at the VPS:
   `npx convex env set AGENT_URL https://$AGENT_HOST`, `STORAGE_BACKEND s3`,
   `S3_ENDPOINT https://$FILES_HOST`, the same `S3_BUCKET`/`S3_REGION`/`S3_ACCESS_KEY_ID`/
   `S3_SECRET_ACCESS_KEY`, `APP_URL https://$APP_HOST`; remove `LOCAL_STORAGE_URL`.
6. **Check:** `https://$APP_HOST` loads; `/app/ops` shows both workers alive.

Files stored on the development machine are not copied to the VPS; their download links stop
working once storage points at SeaweedFS.

## Option B: self-hosted Convex on the VPS

## 1. DNS

Four A records to the VPS IP: `APP_HOST` (web), `CONVEX_API_HOST` (Convex API, 3210),
`CONVEX_SITE_HOST` (Convex HTTP actions, 3211), `FILES_HOST` (SeaweedFS S3, signed downloads).
Traefik in DokPloy obtains Let's Encrypt certificates for them (`certResolver=letsencrypt`).

## 2. Create the Compose app in DokPloy

1. New project → Compose → source: this Git repository, compose path
   `infrastructure/dokploy/docker-compose.yml`.
2. Environment: paste the production block of `.env.example` with real values. DokPloy writes
   it to `.env` next to the compose file (DokPloy docs: docker-compose, "Environment"). Required:
   `CONVEX_BACKEND_IMAGE` (a pinned `ghcr.io/convex/convex-backend` revision; the code was verified
   with backend release `precompiled-2026-12-21-26984c6`), `SEAWEEDFS_IMAGE` (pinned tag),
   `CONVEX_INSTANCE_SECRET` (`openssl rand -hex 32`), the four hosts, `WORKER_SECRET`,
   `AGENT_SECRET` (32+ random bytes each), `STORAGE_BACKEND=s3`, `S3_ENDPOINT=http://seaweedfs:8333`
   for the workers, `S3_BUCKET`, `S3_REGION`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, and the
   model key for the agent (`OPENROUTER_API_KEY` or another provider with `AGENT_MODEL`).
   Never commit any of these.
3. File mount: file path `seaweedfs-s3.json` (read by the compose file as
   `../../../files/seaweedfs-s3.json`, since DokPloy keeps mounts in `files/` beside the cloned code)
   from `infrastructure/compose/seaweedfs-s3.json.example` with the same S3 keys.
4. Deploy. DokPloy builds the four images (web, agent, cad-worker, bim-worker) on the VPS.
   The CAD image fetches the 164 MB SolidCraft engine once at build time.

## 3. Convex backend (self-hosted)

From the self-hosting guide (github.com/convex/convex-backend, `self-hosted/README.md`):

1. Generate the admin key: `docker compose exec convex ./generate_admin_key.sh` _(confirm on the
   VPS; the guide names the service `backend`, ours is `convex`)_.
2. On the operator machine set `CONVEX_SELF_HOSTED_URL=https://$CONVEX_API_HOST` and
   `CONVEX_SELF_HOSTED_ADMIN_KEY` (shell or a git-ignored `.env.local`), then push the functions:
   `npx convex deploy`.
3. Deployment settings (same names as development, `docs/deployment/README.md`):
   `npx convex env set WORKER_SECRET …`, `AGENT_SECRET`, `AGENT_URL=http://agent:3400`,
   `STORAGE_BACKEND=s3`, `S3_ENDPOINT=https://$FILES_HOST` (browsers download through this host),
   `S3_BUCKET`, `S3_REGION`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `SIGNED_URL_TTL_SECONDS=300`,
   `OPS_USERNAMES` (operators of `/app/ops` and gallery moderators). Billing (ADR-014, optional):
   `PAYFAST_MODE`, `PAYFAST_MERCHANT_ID`, `PAYFAST_MERCHANT_KEY`, `PAYFAST_PASSPHRASE`,
   `PLAN_PRO_PRICE_ZAR`, `PLAN_TEAM_PRICE_ZAR`, `APP_URL=https://$APP_HOST`. PayFast must reach
   `https://$CONVEX_SITE_HOST/payfast/itn` from the internet.
4. Authentication: this version of Convex Auth signs sessions with the deployment's own keys; a
   fresh deployment needed no extra auth settings (verified on a fresh Linux deployment of the same
   backend release, 2026-12-25). The guide notes the auth CLI setup does not target self-hosted
   deployments; nothing in FORMGRID needs it.

## 4. Verify

From any machine:

```
WEB_URL=https://$APP_HOST CONVEX_URL=https://$CONVEX_API_HOST pnpm smoke:deploy
CONVEX_URL=https://$CONVEX_API_HOST JOBS=16 BIM_EVERY=4 pnpm load:test
```

`smoke:deploy` checks the web container (health, SPA fallback, security headers, immutable
assets, HTTP→HTTPS), a CAD job and a BIM job through the workers, a signed GLB download that
matches its checksum, a tampered link being refused, and that the backend reaches the agent.
Then sign in as an operator and open `/app/ops`: both workers should be alive.

## 5. Operate

- Logs: DokPloy → service → Logs (JSON lines, `operations.md`); `docker stats` for live use.
- Backups: `backup.md` (nightly `infrastructure/scripts/backup.sh`, plus DokPloy volume backups
  of `convex-data` and `seaweed-data`).
- Upgrades of the Convex backend: export first, then follow the guide's upgrade steps
  (`backup.md`, "Upgrading Convex").
