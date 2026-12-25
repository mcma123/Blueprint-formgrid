/**
 * Resource measurement on a Linux host (6.4.1, 6.3.3): samples `ps` every 2 s and reports, per
 * service, the peak and mean resident memory and CPU. Engine processes (solidcraft-cli, the
 * IfcOpenShell python, the Convex backend) are counted separately from their Node workers.
 * Used to size the container limits; on the VPS `docker stats` gives the same per container.
 * Usage: DURATION_S=120 OUT=.data/resources.json tsx infrastructure/scripts/measure-resources.ts
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

const DURATION_S = Number(process.env.DURATION_S ?? 60);
const GROUPS: [string, RegExp][] = [
  ["solidcraft-cli (CAD engine)", /solidcraft-cli/],
  ["IfcOpenShell python (BIM engine)", /formgrid_bim/],
  ["cad-worker (node)", /apps\/cad-worker\/src\/main\.ts/],
  ["bim-worker (node)", /apps\/bim-worker\/runner\/main\.ts/],
  ["agent (node)", /apps\/agent\/src\/main\.ts/],
  ["api (node)", /apps\/api\/src\/main\.ts/],
  ["convex backend", /convex-local-backend|convex-backend/],
];
type Stat = { peakMb: number; sumMb: number; peakCpu: number; sumCpu: number; samples: number };
const stats = new Map<string, Stat>(
  GROUPS.map(([g]) => [g, { peakMb: 0, sumMb: 0, peakCpu: 0, sumCpu: 0, samples: 0 }]),
);
const host = { peakUsedMb: 0 };

const end = Date.now() + DURATION_S * 1000;
while (Date.now() < end) {
  const rows = execFileSync("ps", ["-eo", "rss=,pcpu=,args="], { encoding: "utf8" }).split("\n");
  const now = new Map<string, { mb: number; cpu: number }>();
  for (const line of rows) {
    const m = /^\s*(\d+)\s+([\d.]+)\s+(.*)$/.exec(line);
    if (!m) continue;
    const g = GROUPS.find(([, re]) => re.test(m[3]!))?.[0];
    if (!g) continue;
    const cur = now.get(g) ?? { mb: 0, cpu: 0 };
    cur.mb += Number(m[1]) / 1024;
    cur.cpu += Number(m[2]);
    now.set(g, cur);
  }
  for (const [g, v] of now) {
    const s = stats.get(g)!;
    s.peakMb = Math.max(s.peakMb, v.mb);
    s.peakCpu = Math.max(s.peakCpu, v.cpu);
    s.sumMb += v.mb;
    s.sumCpu += v.cpu;
    s.samples++;
  }
  const mem = execFileSync("free", ["-m"], { encoding: "utf8" }).split("\n")[1]!.split(/\s+/);
  host.peakUsedMb = Math.max(host.peakUsedMb, Number(mem[2]));
  await new Promise((r) => setTimeout(r, 2000));
}
const report = [...stats].map(([group, s]) => ({
  group,
  peakMb: Math.round(s.peakMb),
  meanMb: s.samples ? Math.round(s.sumMb / s.samples) : 0,
  peakCpuPct: Math.round(s.peakCpu),
  meanCpuPct: s.samples ? Math.round(s.sumCpu / s.samples) : 0,
}));
console.table(report);
console.log(`host: peak memory used ${host.peakUsedMb} MB; ${DURATION_S} s sampled`);
if (process.env.OUT) {
  mkdirSync(dirname(process.env.OUT), { recursive: true });
  writeFileSync(
    process.env.OUT,
    JSON.stringify({ at: new Date().toISOString(), durationS: DURATION_S, host, report }, null, 2),
  );
}
