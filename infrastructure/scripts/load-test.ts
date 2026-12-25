/**
 * Load test (Phase 6 exit gate): N design jobs submitted at once against a running stack.
 * Jobs are spread over throwaway accounts (the per-user limit is 20 jobs / 10 min) and mixed:
 * every BIM_EVERY-th job is a building, the rest are parts with distinct sizes (no dedup).
 * Reports queue wait (created → started), engine time (started → completed), end-to-end
 * time and failures; passes when every job completes and none fails within the time limit.
 * Usage: CONVEX_URL=... JOBS=12 BIM_EVERY=4 TIMEOUT_S=900 pnpm load:test
 */
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { ConvexHttpClient } from "convex/browser";
import { api } from "../../convex/_generated/api.js";
import type { Id } from "../../convex/_generated/dataModel.js";

const url = process.env.CONVEX_URL ?? "http://127.0.0.1:3210";
const JOBS = Number(process.env.JOBS ?? 8);
const BIM_EVERY = Number(process.env.BIM_EVERY ?? 4);
const TIMEOUT_S = Number(process.env.TIMEOUT_S ?? 900);
const PER_USER = 10;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const room = JSON.parse(
  readFileSync("packages/design-schema/fixtures/buildings/single-room.json", "utf8"),
);

async function account() {
  const c = new ConvexHttpClient(url);
  const r = await c.mutation(api.auth.signUpWithUsernamePassword, {
    username: `load_${randomBytes(4).toString("hex")}`,
    password: randomBytes(18).toString("base64url"),
  });
  if (r.status !== "complete") throw new Error("sign-up failed");
  c.setAuth(r.tokens.accessToken);
  return c;
}

const clients = await Promise.all(Array.from({ length: Math.ceil(JOBS / PER_USER) }, account));
const submitted: {
  c: ConvexHttpClient;
  jobId: Id<"designJobs">;
  projectId: Id<"projects">;
  kind: string;
}[] = [];
const t0 = Date.now();
await Promise.all(
  Array.from({ length: JOBS }, async (_, i) => {
    const c = clients[Math.floor(i / PER_USER)]!;
    const bim = BIM_EVERY > 0 && i % BIM_EVERY === BIM_EVERY - 1;
    const projectId = await c.mutation(api.projects.create, {
      name: `load ${i}`,
      category: bim ? "architectural" : "mechanical",
    });
    const { jobId } = bim
      ? await c.mutation(api.specifications.submitBuilding, { projectId, spec: room })
      : await c.mutation(api.specifications.submitManual, {
          projectId,
          componentType: "enclosure",
          parameters: {
            length: 100 + i,
            width: 75,
            height: 35,
            wallThickness: 2.5,
            holeDiameter: 2.7,
            holeSpacingX: 58,
            holeSpacingY: 49,
          },
        });
    submitted.push({ c, jobId, projectId, kind: bim ? "bim" : "cad" });
  }),
);
console.log(`submitted ${JOBS} jobs in ${Date.now() - t0} ms`);

type Done = {
  kind: string;
  status: string;
  queueMs: number;
  runMs: number;
  totalMs: number;
  worker?: string;
};
const done = new Map<string, Done>();
while (done.size < submitted.length && Date.now() - t0 < TIMEOUT_S * 1000) {
  for (const s of submitted) {
    if (done.has(s.jobId)) continue;
    const j = await s.c.query(api.designJobs.get, { jobId: s.jobId });
    if (["completed", "failed", "cancelled"].includes(j.status)) {
      const started = j.startedAt ?? j.createdAt;
      const finished = j.completedAt ?? Date.now();
      done.set(s.jobId, {
        kind: s.kind,
        status: j.status,
        queueMs: started - j.createdAt,
        runMs: finished - started,
        totalMs: finished - j.createdAt,
        ...(j.claimedBy ? { worker: j.claimedBy } : {}),
      });
    }
  }
  await sleep(1500);
}
const wall = (Date.now() - t0) / 1000;
const rows = [...done.values()];
const pct = (xs: number[], p: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]! : NaN;
};
for (const kind of ["cad", "bim"]) {
  const k = rows.filter((r) => r.kind === kind);
  if (!k.length) continue;
  const s = (xs: number[]) =>
    `p50 ${(pct(xs, 50) / 1000).toFixed(1)} s, p95 ${(pct(xs, 95) / 1000).toFixed(1)} s`;
  console.log(
    `${kind}: ${k.length} jobs, ${k.filter((r) => r.status === "completed").length} completed; queue ${s(k.map((r) => r.queueMs))}; engine ${s(k.map((r) => r.runMs))}; end-to-end ${s(k.map((r) => r.totalMs))}; workers ${[...new Set(k.map((r) => r.worker))].join(", ")}`,
  );
}
const failed = rows.filter((r) => r.status !== "completed").length;
const missing = submitted.length - rows.length;
console.log(`throughput ${(rows.length / wall).toFixed(2)} jobs/s over ${wall.toFixed(0)} s`);
for (const s of submitted)
  await s.c.mutation(api.projects.remove, { projectId: s.projectId }).catch(() => undefined);
const ok = failed === 0 && missing === 0;
console.log(
  ok
    ? `LOAD TEST PASSED: ${JOBS} concurrent jobs`
    : `LOAD TEST FAILED: ${failed} failed, ${missing} unfinished`,
);
process.exit(ok ? 0 : 1);
