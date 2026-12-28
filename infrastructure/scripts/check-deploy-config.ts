/**
 * Static checks of the deployment files (Phase 6), runnable without Docker (CI and locally):
 * Compose files parse; every build points at an existing Dockerfile; production publishes no
 * host ports and sets no container_name; every Traefik router is HTTPS (websecure +
 * letsencrypt) with a unique name; workers and the agent are never routed; every service has a
 * restart policy, log rotation and CPU/memory limits; workers run read-only without capabilities;
 * Dockerfiles drop to a non-root user and pin their engines; every ${VAR} is documented in
 * .env.example. Usage: pnpm check:deploy
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";

const root = process.cwd();
let failures = 0;
const check = (ok: boolean, label: string, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail ? `  (${detail})` : ""}`);
  if (!ok) failures++;
};

type Service = {
  image?: string;
  build?: { context: string; dockerfile: string };
  ports?: string[];
  expose?: string[];
  container_name?: string;
  restart?: string;
  logging?: { options?: { "max-size"?: string } };
  deploy?: { resources?: { limits?: { cpus?: string; memory?: string } } };
  labels?: string[];
  read_only?: boolean;
  cap_drop?: string[];
  healthcheck?: unknown;
  profiles?: string[];
  user?: string;
};

const envExample = readFileSync(join(root, ".env.example"), "utf8");
const documented = new Set([...envExample.matchAll(/^([A-Z][A-Z0-9_]*)=/gm)].map((m) => m[1]));
const WORKERS = ["agent", "cad-worker", "bim-worker"];

for (const [file, prod] of [
  ["infrastructure/dokploy/docker-compose.yml", true],
  ["infrastructure/dokploy/docker-compose.cloud.yml", true],
  ["infrastructure/compose/docker-compose.yml", false],
] as const) {
  // With Convex cloud the backend runs elsewhere and must call the agent over the internet, so
  // that variant (only) routes the agent; it stays HTTPS-only and bearer-protected.
  const cloud = file.endsWith(".cloud.yml");
  const text = readFileSync(join(root, file), "utf8");
  let doc: { services: Record<string, Service> };
  try {
    doc = parse(text, { merge: true });
  } catch (e) {
    check(false, `${file} parses`, String(e));
    continue;
  }
  check(Boolean(doc?.services), `${file} parses`, `${Object.keys(doc.services).length} services`);
  const dir = join(root, file, "..");
  for (const [name, s] of Object.entries(doc.services)) {
    const tag = `${file.split("/")[1]}${cloud ? "-cloud" : ""}:${name}`;
    if (s.build) {
      const df = join(dir, s.build.context, s.build.dockerfile);
      check(existsSync(df), `${tag} builds from an existing Dockerfile`, s.build.dockerfile);
    } else {
      const pinned = !!s.image && (/^\$\{[A-Z0-9_]+:\?/.test(s.image) || /:[\w.-]+$/.test(s.image));
      check(
        pinned && !/:latest$/.test(s.image!),
        `${tag} image is pinned or must be set explicitly`,
        s.image,
      );
    }
    check(!s.container_name, `${tag} sets no container_name`);
    check(s.restart === "unless-stopped", `${tag} restarts unless stopped`);
    check(!!s.logging?.options?.["max-size"], `${tag} rotates its logs`);
    const lim = s.deploy?.resources?.limits;
    check(
      !!lim?.cpus && !!lim?.memory,
      `${tag} has CPU and memory limits`,
      lim ? `${lim.cpus} CPU, ${lim.memory}` : "",
    );
    if (prod) check(!s.ports, `${tag} publishes no host port`);
    else
      for (const p of s.ports ?? [])
        check(p.startsWith("127.0.0.1:"), `${tag} binds ${p} to loopback only`);
    const labels = s.labels ?? [];
    const routed = labels.includes("traefik.enable=true");
    if (WORKERS.includes(name)) {
      if (cloud && name === "agent")
        check(routed && !s.ports, `${tag} is routed only through Traefik (HTTPS, bearer secret)`);
      else check(!routed && !s.ports, `${tag} is never exposed (dials out / internal only)`);
      check(
        s.read_only === true && (s.cap_drop ?? []).includes("ALL"),
        `${tag} runs read-only with no capabilities`,
      );
    }
    if (routed) {
      const routers = new Set(
        labels.map((l) => /^traefik\.http\.routers\.([^.]+)\./.exec(l)?.[1]).filter(Boolean),
      );
      for (const r of routers) {
        check(
          labels.includes(`traefik.http.routers.${r}.entrypoints=websecure`) &&
            labels.includes(`traefik.http.routers.${r}.tls.certResolver=letsencrypt`),
          `${tag} router ${r} is HTTPS only`,
        );
      }
    }
    if (["cad-worker", "bim-worker", "agent", "web", "convex"].includes(name) && !s.profiles)
      check(
        !!s.healthcheck ||
          (s.build &&
            /HEALTHCHECK/.test(
              readFileSync(join(dir, s.build.context, s.build.dockerfile), "utf8"),
            )),
        `${tag} has a health check`,
      );
  }
  if (prod) {
    const routers = Object.values(doc.services).flatMap((s) =>
      (s.labels ?? [])
        .map((l) => /^traefik\.http\.routers\.([^.]+)\.rule/.exec(l)?.[1])
        .filter(Boolean),
    );
    check(
      new Set(routers).size === routers.length,
      `${file}: router names are unique`,
      routers.join(", "),
    );
  }
  const vars = [...text.matchAll(/\$\{([A-Z][A-Z0-9_]*)/g)].map((m) => m[1]!);
  const missing = [...new Set(vars)].filter((v) => !documented.has(v));
  check(
    missing.length === 0,
    `${file}: every variable is documented in .env.example`,
    missing.join(", "),
  );
}

for (const f of ["cad-worker", "bim-worker", "node-service"]) {
  const t = readFileSync(join(root, "infrastructure/docker", `${f}.Dockerfile`), "utf8");
  check(
    /^USER formgrid$/m.test(t) && /useradd --system --uid 10001/.test(t),
    `${f}.Dockerfile runs as the unprivileged uid 10001`,
  );
  check(
    /pnpm install --frozen-lockfile/.test(t) && /pnpm@10\.17\.1/.test(t),
    `${f}.Dockerfile installs from the lockfile with pinned pnpm`,
  );
}
const cad = readFileSync(join(root, "infrastructure/docker/cad-worker.Dockerfile"), "utf8");
check(
  /solidcraft==0\.69\.1 --hash=sha256/.test(cad) &&
    /SOLIDCRAFT_WHEEL_SHA256=[0-9a-f]{64}/.test(cad),
  "SolidCraft pinned to 0.69.1 and hash-checked",
);
const bim = readFileSync(join(root, "infrastructure/docker/bim-worker.Dockerfile"), "utf8");
check(
  /uv:0\.8\.5/.test(bim) && /uv sync --frozen --no-dev/.test(bim),
  "BIM engine installed from uv.lock with pinned uv",
);
const ignore = readFileSync(join(root, ".dockerignore"), "utf8");
for (const p of [".env", ".env.*", "*env*.txt", ".data", "**/node_modules", "**/.venv"])
  check(ignore.split(/\r?\n/).includes(p), `.dockerignore excludes ${p}`);

console.log(failures ? `${failures} CHECK(S) FAILED` : "ALL DEPLOYMENT CONFIG CHECKS PASSED");
process.exit(failures ? 1 : 0);
