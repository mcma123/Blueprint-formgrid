# BIM worker: Node runner + the Python IfcOpenShell engine (ADR-003, ADR-008, ADR-010).
# Build (repo root): docker build -f infrastructure/docker/bim-worker.Dockerfile -t formgrid/bim-worker .
# The same steps (frozen pnpm install, uv 0.8.5 `uv sync --frozen`) were run natively on Linux
# (WSL Ubuntu 24.04, 2026-12-25): 21 Python tests and 10 adapter tests passed.
FROM node:24-bookworm-slim
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=1 COREPACK_ENABLE_DOWNLOAD_PROMPT=0 \
    UV_PYTHON_DOWNLOADS=automatic UV_PYTHON_INSTALL_DIR=/opt/uv-python
COPY --from=ghcr.io/astral-sh/uv:0.8.5 /uv /usr/local/bin/uv
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && corepack enable && corepack prepare pnpm@10.17.1 --activate
RUN useradd --system --uid 10001 --home /home/formgrid --create-home formgrid
WORKDIR /repo
COPY . .
RUN pnpm install --frozen-lockfile
# Pinned engine from apps/bim-worker/uv.lock (ifcopenshell 0.9.0.post1, shapely 2.2.0,
# ortools 9.15.6755) on a uv-managed Python 3.12 (bookworm ships 3.11).
RUN cd apps/bim-worker && uv sync --frozen --no-dev \
    && .venv/bin/python -I -m formgrid_bim version
USER formgrid
ENV BIM_WORK_ROOT=/work BIM_PYTHON=/repo/apps/bim-worker/.venv/bin/python \
    PYTHONDONTWRITEBYTECODE=1 WORKER_HEALTH_FILE=/tmp/worker-alive
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
    CMD ["node", "infrastructure/docker/healthcheck-worker.mjs"]
CMD ["node_modules/.bin/tsx", "apps/bim-worker/runner/main.ts"]
