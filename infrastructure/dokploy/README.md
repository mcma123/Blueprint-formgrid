# infrastructure/dokploy

`docker-compose.yml`: the production stack for DokPloy on the 4 vCPU / 16 GB VPS (Traefik HTTPS
labels on `dokploy-network`, no host ports, limits, health checks, read-only workers, optional
Neo4j `graph` profile). Steps: `docs/deployment/vps.md`. Static checks: `pnpm check:deploy`.
Status: prepared and checked; not yet deployed.
