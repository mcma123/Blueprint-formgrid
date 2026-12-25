import { BimWorker, bimConfigFromEnv } from "./worker.js";

/** Local BIM job runner (ADR-004). One loop by default: IfcOpenShell builds are CPU-bound. */
const cfg = bimConfigFromEnv(process.env);
const concurrency = Math.max(1, Math.min(2, Number(process.env.BIM_CONCURRENCY ?? 1)));
const workers = Array.from(
  { length: concurrency },
  (_, i) => new BimWorker({ ...cfg, workerId: `${cfg.workerId}-${i + 1}` }),
);
for (const w of workers) await w.init();
const stop = () => workers.forEach((w) => w.stop());
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
await Promise.all(workers.map((w) => w.runForever()));
