# Static web build served by nginx (unprivileged). VITE_CONVEX_URL is baked in at build time.
FROM node:24-bookworm-slim AS build
ARG VITE_CONVEX_URL
ENV CI=1 VITE_CONVEX_URL=${VITE_CONVEX_URL}
RUN corepack enable && corepack prepare pnpm@10.17.1 --activate
WORKDIR /repo
COPY . .
RUN pnpm install --frozen-lockfile && cd apps/web && ../../node_modules/.bin/vite build

FROM nginxinc/nginx-unprivileged:1.29-alpine
COPY infrastructure/docker/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /repo/apps/web/dist /usr/share/nginx/html
EXPOSE 8080
