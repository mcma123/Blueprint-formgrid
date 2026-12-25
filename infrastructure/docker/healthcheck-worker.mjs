// Worker container health check (6.3.5): healthy while the poll loop has touched
// WORKER_HEALTH_FILE within the last 120 s. A job can take a while, but the loop touches the
// file before each claim, and the longest allowed job (CAD call timeout × steps) is checked by
// the worker's own timeouts; 120 s without a touch means the loop is stuck.
import { readFileSync } from "node:fs";
try {
  const at = Number(readFileSync(process.env.WORKER_HEALTH_FILE ?? "/tmp/worker-alive", "utf8"));
  process.exit(Date.now() - at < 120_000 ? 0 : 1);
} catch {
  process.exit(1);
}
