# infrastructure/docker

| File                            | Image                                                                         |
| ------------------------------- | ----------------------------------------------------------------------------- |
| `node-service.Dockerfile`       | agent / api (`--build-arg APP=agent` or `APP=api`), uid 10001                 |
| `cad-worker.Dockerfile`         | CAD worker + SolidCraft 0.69.1 (hash-checked wheel), CPU only, read-only root |
| `bim-worker.Dockerfile`         | BIM worker + IfcOpenShell/OR-Tools from `uv.lock` (uv 0.8.5)                  |
| `web.Dockerfile` + `nginx.conf` | static web build on unprivileged nginx, security headers                      |
| `healthcheck-worker.mjs`        | worker health check (poll loop / job progress within 120 s)                   |

Status: build steps replayed natively on Linux and the services run and tested there
(`docs/deployment/README.md`); not yet built with Docker (no Docker on the build machine).
