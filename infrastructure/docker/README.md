# infrastructure/docker

| File                            | Image                                                    |
| ------------------------------- | -------------------------------------------------------- |
| `node-service.Dockerfile`       | agent / api (`--build-arg APP=agent`), runs as uid 10001 |
| `cad-worker.Dockerfile`         | CAD worker + pinned SolidCraft 0.69.1, CPU rendering     |
| `web.Dockerfile` + `nginx.conf` | static web build on unprivileged nginx                   |

Not yet built on a Docker host (no Docker on the Phase 1 machine). Verified in Phase 6.
