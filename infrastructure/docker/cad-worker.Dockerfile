# CAD worker: Node service + the pinned SolidCraft engine (ADR-002). CPU rendering only.
# Build (repo root): docker build -f infrastructure/docker/cad-worker.Dockerfile -t formgrid/cad-worker .
# Linux runtime verified natively (WSL Ubuntu 24.04, 2026-12-25): the engine needs only libc/libm/
# libgcc (glibc ≥ 2.35; bookworm has 2.36) and writes nothing outside the job folder and the
# command-registry cache, so the container runs with a read-only root and /tmp on tmpfs.
FROM node:24-bookworm-slim
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=1 SOLIDCRAFT_GPU=cpu COREPACK_ENABLE_DOWNLOAD_PROMPT=0 \
    SOLIDCRAFT_WHEEL_SHA256=f7a75d3d2060f8989b6a8f64dbe094762aaf683b73f6cc34320a1e4d726c260e
RUN apt-get update && apt-get install -y --no-install-recommends python3 python3-venv ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && corepack enable && corepack prepare pnpm@10.17.1 --activate
RUN useradd --system --uid 10001 --home /home/formgrid --create-home formgrid
WORKDIR /repo
COPY . .
RUN pnpm install --frozen-lockfile
USER formgrid
# The pinned engine wheel, hash-checked (PyPI sha256 for solidcraft-0.69.1-py3-none-any.whl);
# its first run fetches the native CLI (164 MB) into ~/.cache/solidcraft/cli/0.69.1.
RUN python3 -m venv /home/formgrid/sc \
    && printf 'solidcraft==0.69.1 --hash=sha256:%s\n' "$SOLIDCRAFT_WHEEL_SHA256" > /tmp/req.txt \
    && /home/formgrid/sc/bin/pip install --no-cache-dir --require-hashes -r /tmp/req.txt \
    && /home/formgrid/sc/bin/solidcraft --version | grep -q "solidcraft-cli 0.69.1"
ENV SOLIDCRAFT_CLI=/home/formgrid/.cache/solidcraft/cli/0.69.1/solidcraft-cli \
    CAD_WORK_ROOT=/work CAD_CACHE_DIR=/tmp/formgrid-cache WORKER_HEALTH_FILE=/tmp/worker-alive
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
    CMD ["node", "infrastructure/docker/healthcheck-worker.mjs"]
CMD ["node_modules/.bin/tsx", "apps/cad-worker/src/main.ts"]
