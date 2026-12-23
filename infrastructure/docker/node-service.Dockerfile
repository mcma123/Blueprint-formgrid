# Generic image for the TypeScript services (agent, cad-worker base, api).
# Build from the repository root:  docker build -f infrastructure/docker/node-service.Dockerfile --build-arg APP=agent .
FROM node:24-bookworm-slim AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=1
RUN corepack enable && corepack prepare pnpm@10.17.1 --activate
WORKDIR /repo
COPY . .
RUN pnpm install --frozen-lockfile

FROM base AS runtime
ARG APP
ENV APP=${APP} NODE_ENV=production
# Unprivileged service account (§21).
RUN useradd --system --uid 10001 --home /home/formgrid --create-home formgrid && chown -R formgrid /repo
USER formgrid
WORKDIR /repo
CMD ["sh", "-c", "exec node_modules/.bin/tsx apps/${APP}/src/main.ts"]
