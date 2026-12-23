import { CadWorker, configFromEnv } from "./worker.js";

/** Local job runner (ADR-004). Concurrency = number of loops; keep it at 1–2 on the 4 vCPU VPS. */
const cfg = configFromEnv(process.env);
const concurrency = Math.max(1, Math.min(4, Number(process.env.CAD_CONCURRENCY ?? 1)));
const workers = Array.from(
  { length: concurrency },
  (_, i) => new CadWorker({ ...cfg, workerId: `${cfg.workerId}-${i + 1}` }),
);
for (const w of workers) await w.init();
const stop = () => workers.forEach((w) => w.stop());
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
await Promise.all(workers.map((w) => w.runForever()));
