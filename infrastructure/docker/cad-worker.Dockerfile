# CAD worker: Node service + the pinned SolidCraft engine (ADR-002). CPU rendering only.
FROM node:24-bookworm-slim
ENV PNPM_HOME=/pnpm PATH=/pnpm:/home/formgrid/.local/bin:$PATH CI=1 SOLIDCRAFT_GPU=cpu
RUN apt-get update && apt-get install -y --no-install-recommends python3 python3-venv ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && corepack enable && corepack prepare pnpm@10.17.1 --activate
RUN useradd --system --uid 10001 --home /home/formgrid --create-home formgrid
WORKDIR /repo
COPY . .
RUN pnpm install --frozen-lockfile && chown -R formgrid /repo
USER formgrid
# Install the pinned engine and let the wheel fetch its native CLI into ~/.cache/solidcraft.
RUN python3 -m venv /home/formgrid/sc && /home/formgrid/sc/bin/pip install --no-cache-dir solidcraft==0.69.1 \
    && /home/formgrid/sc/bin/solidcraft --version
ENV CAD_WORK_ROOT=/work CAD_CACHE_DIR=/home/formgrid/.cache/formgrid
CMD ["node_modules/.bin/tsx", "apps/cad-worker/src/main.ts"]
