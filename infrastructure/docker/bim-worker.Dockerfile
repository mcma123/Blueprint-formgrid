# BIM worker: Node runner + the Python IfcOpenShell engine (ADR-003, ADR-008). Written, not yet run (Phase 6).
FROM node:24-bookworm-slim
ENV PNPM_HOME=/pnpm PATH=/pnpm:/home/formgrid/.local/bin:$PATH CI=1 UV_PYTHON_DOWNLOADS=automatic
# uv pinned to the version the worker was verified with (uv 0.8.5).
COPY --from=ghcr.io/astral-sh/uv:0.8.5 /uv /usr/local/bin/uv
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && corepack enable && corepack prepare pnpm@10.17.1 --activate
RUN useradd --system --uid 10001 --home /home/formgrid --create-home formgrid
WORKDIR /repo
COPY . .
RUN pnpm install --frozen-lockfile && chown -R formgrid /repo
USER formgrid
# Pinned engine from apps/bim-worker/uv.lock (ifcopenshell 0.9.0.post1, shapely 2.2.0), Python 3.12.
RUN cd apps/bim-worker && uv sync --frozen --no-dev && .venv/bin/python -I -m formgrid_bim version
ENV BIM_WORK_ROOT=/work BIM_PYTHON=/repo/apps/bim-worker/.venv/bin/python
CMD ["node_modules/.bin/tsx", "apps/bim-worker/runner/main.ts"]
