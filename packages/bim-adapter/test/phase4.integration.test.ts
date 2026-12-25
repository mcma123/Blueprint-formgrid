import { mkdtemp, readFile, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { createComputeServer, LocalProcessBackend } from "@formgrid/execution";
import house from "../../design-schema/fixtures/buildings/three-bedroom-house.json" with { type: "json" };
import { locatePython, runBimBuild, runIfcImport, runLayoutOptimisation } from "../src/index.js";

let python: string | null = null;
try {
  python = locatePython();
} catch (e) {
  if (process.env.FORMGRID_REQUIRE_ENGINE) throw e;
}
const engine = python ? describe : describe.skip;

engine("Phase 4: IFC import, OR-Tools layout and remote compute", () => {
  const roots: string[] = [];
  afterAll(async () => {
    for (const r of roots) await rm(r, { recursive: true, force: true });
  });
  const root = async () => {
    const r = await mkdtemp(join(tmpdir(), "fg-bim4-"));
    roots.push(r);
    return r;
  };

  it("imports an IFC (the house it built) and measures the same room areas", async () => {
    const workRoot = await root();
    const built = await runBimBuild({
      spec: house,
      workRoot,
      jobDir: join(workRoot, "b"),
      revision: 1,
      python: python!,
    });
    const ifc = await readFile(built.files.find((f) => f.kind === "ifc")!.path);
    const imp = await runIfcImport({
      workRoot,
      jobDir: join(workRoot, "i"),
      ifcBytes: ifc,
      python: python!,
    });
    const own = built.report.spaces.reduce((a, s) => a + s.netAreaM2, 0);
    expect(imp.report.spaces).toHaveLength(built.report.spaces.length);
    expect(imp.report.totalSpaceAreaM2).toBeCloseTo(own, 3);
    expect(imp.report.status).toBe("requires_engineering_review");
    expect(imp.files.map((f) => f.kind)).toEqual(["report", "glb"]);
  }, 180_000);

  it("refuses a file that is not IFC", async () => {
    const workRoot = await root();
    await expect(
      runIfcImport({
        workRoot,
        jobDir: join(workRoot, "x"),
        ifcBytes: new TextEncoder().encode("<html/>"),
        python: python!,
      }),
    ).rejects.toMatchObject({ code: "SPEC_INVALID" });
  }, 60_000);

  it("optimises a room layout with OR-Tools; the checks pass", async () => {
    const workRoot = await root();
    const r = await runLayoutOptimisation({
      workRoot,
      jobDir: join(workRoot, "o"),
      python: python!,
      request: {
        width: 10,
        depth: 8,
        rooms: [
          { name: "Living", minArea: 20, minSide: 3.6 },
          { name: "Kitchen", minArea: 9, minSide: 2.7 },
          { name: "Bed", minArea: 12, minSide: 3 },
        ],
        adjacent: [["Living", "Kitchen"]],
      },
    });
    expect(r.feasible).toBe(true);
    expect(r.rooms).toHaveLength(3);
    expect(r.checks!.every((c) => c.ok)).toBe(true);
  }, 90_000);

  it("runs the same build on a remote compute service (HTTP backend) with identical results", async () => {
    const token = "phase4-compute-token-0123456789";
    const server = createComputeServer(
      new LocalProcessBackend({
        formgrid_bim: {
          command: python!,
          args: ["-I", "-m", "formgrid_bim"],
          env: { PYTHONHASHSEED: "0", PYTHONUTF8: "1" },
        },
      }),
      token,
    );
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const prev = {
      url: process.env.FORMGRID_COMPUTE_URL,
      token: process.env.FORMGRID_COMPUTE_TOKEN,
    };
    try {
      const workRoot = await root();
      const local = await runBimBuild({
        spec: house,
        workRoot,
        jobDir: join(workRoot, "l"),
        revision: 1,
        python: python!,
      });
      process.env.FORMGRID_COMPUTE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}/run`;
      process.env.FORMGRID_COMPUTE_TOKEN = token;
      const remote = await runBimBuild({
        spec: house,
        workRoot,
        jobDir: join(workRoot, "r"),
        revision: 1,
        python: python!,
      });
      expect(remote.files.map((f) => f.kind).sort()).toEqual(local.files.map((f) => f.kind).sort());
      expect(remote.report.spaces.map((s) => s.netAreaM2)).toEqual(
        local.report.spaces.map((s) => s.netAreaM2),
      );
      for (const f of remote.files) expect((await readFile(f.path)).length).toBe(f.bytes);
    } finally {
      if (prev.url === undefined) delete process.env.FORMGRID_COMPUTE_URL;
      else process.env.FORMGRID_COMPUTE_URL = prev.url;
      if (prev.token === undefined) delete process.env.FORMGRID_COMPUTE_TOKEN;
      else process.env.FORMGRID_COMPUTE_TOKEN = prev.token;
      server.close();
    }
  }, 240_000);
});
