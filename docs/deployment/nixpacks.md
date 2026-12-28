# Deploying FORMGRID on DokPloy with Nixpacks

Nixpacks builds **one app per DokPloy Application**, so FORMGRID is four Applications from the same
GitHub repository (`Blueprint-formgrid`, branch `main`), plus file storage. The backend stays on
Convex cloud (`https://cheery-possum-752.convex.cloud`). For each Application: **Build Type →
Nixpacks**, then put the settings below in its **Environment** tab.

| Application | Config it uses                                                 | Port (Domains tab) | Domain       |
| ----------- | -------------------------------------------------------------- | ------------------ | ------------ |
| web         | `nixpacks.toml` (repo root, picked up automatically)           | 8080               | `APP_HOST`   |
| agent       | `NIXPACKS_CONFIG_FILE=infrastructure/nixpacks/agent.toml`      | 3400               | `AGENT_HOST` |
| cad-worker  | `NIXPACKS_CONFIG_FILE=infrastructure/nixpacks/cad-worker.toml` | none               | none         |
| bim-worker  | `NIXPACKS_CONFIG_FILE=infrastructure/nixpacks/bim-worker.toml` | none               | none         |

## Environment per Application

**web**

```
VITE_CONVEX_URL=https://cheery-possum-752.convex.cloud
PORT=8080
```

**agent** (Convex cloud calls it at `https://$AGENT_HOST`; every request needs the bearer secret)

```
NIXPACKS_CONFIG_FILE=infrastructure/nixpacks/agent.toml
AGENT_SECRET=<same as on the Convex deployment>
AGENT_MODEL=openrouter/deepseek/deepseek-v4.1-flash-1214
OPENROUTER_API_KEY=<your key>
```

**cad-worker** and **bim-worker** (they only dial out; no domain)

```
NIXPACKS_CONFIG_FILE=infrastructure/nixpacks/cad-worker.toml   (or bim-worker.toml)
CONVEX_URL=https://cheery-possum-752.convex.cloud
WORKER_SECRET=<same as on the Convex deployment>
STORAGE_BACKEND=s3
S3_ENDPOINT=https://$FILES_HOST
S3_REGION=us-east-1
S3_BUCKET=formgrid
S3_ACCESS_KEY_ID=<storage key>
S3_SECRET_ACCESS_KEY=<storage secret>
```

The CAD worker's build downloads the SolidCraft engine (164 MB) once; the BIM worker's build
installs IfcOpenShell and its pinned libraries. Both use a uv-managed Python 3.12; the install
steps were run on Ubuntu 24.04 (2026-12-28) with the same commands.

## File storage

Nixpacks cannot build SeaweedFS. Either:

- **DokPloy Application → Source: Docker**, image `chrislusf/seaweedfs:4.59`, command
  `server -s3 -s3.config=/etc/seaweedfs/s3.json -dir=/data`, a volume on `/data`, a file mount
  `/etc/seaweedfs/s3.json` (content: `infrastructure/compose/seaweedfs-s3.json.example` with your
  keys), domain `FILES_HOST` on port 8333 (pulling an image needs no Dockerfile); or
- any S3-compatible service (Cloudflare R2, Backblaze B2, AWS S3): use its endpoint and keys.

## Point Convex cloud at the VPS

```
npx convex env set AGENT_URL https://$AGENT_HOST
npx convex env set STORAGE_BACKEND s3
npx convex env set S3_ENDPOINT https://$FILES_HOST
npx convex env set S3_BUCKET formgrid
npx convex env set S3_REGION us-east-1
npx convex env set S3_ACCESS_KEY_ID <storage key>
npx convex env set S3_SECRET_ACCESS_KEY <storage secret>
npx convex env set APP_URL https://$APP_HOST
npx convex env remove LOCAL_STORAGE_URL
```

## Notes

- Nixpacks offers Node up to 23; the configs pin Node 22 (the code needs >= 22.13).
- The Docker route (`infrastructure/dokploy/`) is unchanged and ignores these files.
