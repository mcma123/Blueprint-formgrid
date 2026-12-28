# TypeScript services: agent (Mastra) and api (dev object store; production uses S3).
# Build (repo root):
#   docker build -f infrastructure/docker/node-service.Dockerfile --build-arg APP=agent -t formgrid/agent .
#   docker build -f infrastructure/docker/node-service.Dockerfile --build-arg APP=api -t formgrid/api .
FROM node:24-bookworm-slim
ARG APP
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=1 COREPACK_ENABLE_DOWNLOAD_PROMPT=0 APP=${APP} NODE_ENV=production
RUN test -n "$APP" && corepack enable && corepack prepare pnpm@10.17.1 --activate
RUN useradd --system --uid 10001 --home /home/formgrid --create-home formgrid
WORKDIR /repo
COPY . .
# NODE_ENV=production (set above for the service) would make pnpm skip devDependencies such as tsx.
RUN NODE_ENV=development pnpm install --frozen-lockfile
# Unprivileged service account (§21); the code is root-owned and read-only to it.
USER formgrid
CMD ["sh", "-c", "exec node_modules/.bin/tsx apps/${APP}/src/main.ts"]
