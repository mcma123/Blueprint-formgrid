# infrastructure/compose

`docker-compose.yml` runs Convex (self-hosted), SeaweedFS (S3), the agent, both workers and the
web app on one machine, every port on 127.0.0.1. Profiles: `local-storage` (the dev object store
`api` instead of S3) and `graph` (Neo4j). Production is `infrastructure/dokploy/docker-compose.yml`.

**Status:** statically checked (`pnpm check:deploy`); not yet run under Docker. The same services
were run natively on Linux and passed every smoke test (`docs/deployment/README.md`).

Before first start: copy `seaweedfs-s3.json.example` to `seaweedfs-s3.json` with real keys
(git-ignored), fill `.env` from `.env.example`, then set the Convex deployment variables with
`npx convex env set` (`docs/deployment/vps.md`, step 3).
