/**
 * Phase 7 Train mode backend: drawing → extraction job (worker API) → scale → recreation built
 * by the IFC pipeline → accuracy against the drawing → confirmation (only then "verified") →
 * example with consent → held-out evaluation. Plans are real ingest output (packages/recreate/fixtures).
 */
import { describe, expect, it } from "vitest";
import { api, internal } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import dxfPlan from "../../packages/recreate/fixtures/single-storey-openings.dxf.plan.json" with { type: "json" };
import svgPlan from "../../packages/recreate/fixtures/single-storey-openings.svg.plan.json" with { type: "json" };
import { setup, signUp, WORKER_SECRET } from "./setup";

type T = ReturnType<typeof setup>;
async function errorCode(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    return (e as { data?: { code?: string } }).data?.code ?? String(e);
  }
  return "no error";
}

async function readyUpload(t: T, projectId: Id<"projects">, ownerName: string, fileName: string) {
  return t.run(async (ctx) => {
    const project = (await ctx.db.get(projectId))!;
    return ctx.db.insert("artifacts", {
      projectId,
      ownerId: project.ownerId,
      kind: "attachment",
      storageKey: `projects/${projectId}/attachments/x/${fileName}`,
      status: "ready",
      bytes: 1000,
      mimeType: "application/octet-stream",
      fileName,
      createdAt: Date.now(),
    });
  });
}

async function extract(t: T, plan: unknown) {
  const job = await t.mutation(api.train.claimJob, { secret: WORKER_SECRET, workerId: "bim-1" });
  if (!job) throw new Error("no train job");
  await t.mutation(api.train.completeJob, {
    secret: WORKER_SECRET,
    workerId: "bim-1",
    jobId: job.jobId,
    plan,
  });
  return job;
}

/** Finish the recreation's BIM job as the worker does, with IFC areas = the spec's expected areas. */
async function buildAsWorker(t: T, areas: Record<string, number>) {
  const claim = await t.mutation(api.worker.claimJob, {
    secret: WORKER_SECRET,
    workerId: "bim-1",
    engines: ["ifcopenshell"],
  });
  if (!claim) throw new Error("no BIM job");
  const base = `projects/${claim.projectId}/jobs/${claim.jobId}`;
  const file = (kind: "ifc" | "glb", name: string) => ({
    kind,
    storageKey: `${base}/${name}`,
    bytes: 1000,
    sha256: "a".repeat(64),
    mimeType: "application/octet-stream",
    fileName: name,
  });
  await t.mutation(api.worker.completeBimJob, {
    secret: WORKER_SECRET,
    workerId: "bim-1",
    jobId: claim.jobId,
    engineVersion: "IfcOpenShell 0.9.0.post1",
    parameters: [],
    operations: [],
    measured: { volumeMm3: 1, bboxMin: [0, 0, 0], bboxMax: [1, 1, 1], bodyCount: 1 },
    building: {
      ifcSchema: "IFC4",
      storeys: [{ name: "Plan", elevationM: 0 }],
      spaces: Object.entries(areas).map(([specId, a]) => ({
        specId,
        globalId: specId,
        name: specId,
        type: "other",
        storey: "Plan",
        netAreaM2: a,
        expectedNetAreaM2: a,
        outline: [[0, 0]],
      })),
      netFloorAreaM2: Object.values(areas).reduce((x, y) => x + y, 0),
      counts: { IfcWall: 4 },
      elements: [],
    },
    validation: {
      status: "geometry_validated",
      findings: [{ check: "ok", severity: "info", message: "ok" }],
    },
    files: [file("ifc", "building.ifc"), file("glb", "model.glb")],
  });
}

describe("Train mode (Phase 7)", () => {
  it("recreates a DXF plan end to end; nothing is verified until a person confirms", async () => {
    const t = setup();
    const ann = await signUp(t, "trainer");
    expect(
      await errorCode(
        ann.mutation(api.train.start, { fileName: "plan.pdf", rightsConfirmed: true }),
      ),
    ).toBe("INVALID_INPUT");
    const { projectId } = await ann.mutation(api.train.start, {
      fileName: "studio plan.dxf",
      rightsConfirmed: true,
    });
    expect((await ann.query(api.projects.get, { projectId })).category).toBe("architectural");
    const wrong = await readyUpload(t, projectId, "trainer", "studio.svg");
    expect(await errorCode(ann.mutation(api.train.attach, { projectId, artifactId: wrong }))).toBe(
      "INVALID_INPUT",
    );
    const artifactId = await readyUpload(t, projectId, "trainer", "studio plan.dxf");
    await ann.mutation(api.train.attach, { projectId, artifactId });
    expect((await ann.query(api.train.get, { projectId }))!.status).toBe("queued");

    await extract(t, dxfPlan);
    let g = (await ann.query(api.train.get, { projectId }))!;
    expect(g.status).toBe("extracted");
    expect(g.scale).toMatchObject({ method: "units", metresPerUnit: 0.001, confirmed: true });

    await ann.mutation(api.train.recreate, { projectId });
    g = (await ann.query(api.train.get, { projectId }))!;
    expect(g.status).toBe("building");
    expect(g.verified).toBe(false);
    expect(g.recreation!.assumptions.join(" ")).toMatch(/storey height/);
    expect(
      await errorCode(
        ann.mutation(api.train.confirm, { projectId, useAsExample: true, heldOut: true }),
      ),
    ).toBe("INVALID_STATE");

    // Built: accuracy against the drawing uses the IFC-measured areas.
    const spec = await t.run(async (ctx) => {
      const job = (await ctx.db.query("designJobs").collect())[0]!;
      return (await ctx.db.get(job.specificationId))!.spec as {
        building: { storeys: { rooms: { id: string }[] }[] };
      };
    });
    const { expectedBuildingAreas } = await import("@formgrid/design-schema");
    const exp = Object.fromEntries(
      expectedBuildingAreas(spec as never).rooms.map((r) => [r.id, r.netM2]),
    );
    await buildAsWorker(t, exp);
    g = (await ann.query(api.train.get, { projectId }))!;
    expect(g.accuracy!.withinTolerance).toBe(true);
    expect(g.accuracy!.maxAreaErrorPct).toBeLessThan(1e-6);
    expect(g.verified).toBe(false);

    await ann.mutation(api.train.confirm, { projectId, useAsExample: true, heldOut: true });
    g = (await ann.query(api.train.get, { projectId }))!;
    expect(g.verified).toBe(true);
    const [ex] = await ann.query(api.train.examples, {});
    expect(ex).toMatchObject({ fileName: "studio plan.dxf", heldOut: true, summary: { rooms: 2 } });

    // Held-out examples are not given to the agent; evaluation re-reads and scores them.
    expect(
      await t.query(internal.train.examplesForAgent, {
        ownerId: (await ann.query(api.users.viewer, {}))!._id,
        limit: 3,
      }),
    ).toEqual([]);
    const runId = await ann.mutation(api.train.evaluate, {});
    await extract(t, dxfPlan);
    const [run] = await ann.query(api.train.evalRuns, {});
    expect(run!._id).toBe(runId);
    expect(run).toMatchObject({ status: "completed", total: 1, meanScore: 1 });
    expect(run!.results[0]).toMatchObject({
      roomsMatched: 2,
      roomsExpected: 2,
      openingsMatched: 5,
      openingsExpected: 5,
    });

    await ann.mutation(api.train.setHeldOut, { exampleId: ex!._id, heldOut: false });
    const forAgent = await t.query(internal.train.examplesForAgent, {
      ownerId: (await ann.query(api.users.viewer, {}))!._id,
      limit: 3,
    });
    expect(forAgent[0]!.rooms.map((r) => r.name).sort()).toEqual(["Shower room", "Studio"]);

    const exp2 = await ann.query(api.train.exportExamples, { rightsConfirmed: true });
    expect(exp2.examples).toHaveLength(1);
    expect(exp2.notice).toMatch(/licences/);
  });

  it("an SVG plan's scale comes from its dimension strings and needs confirmation", async () => {
    const t = setup();
    const u = await signUp(t, "svguser");
    const { projectId } = await u.mutation(api.train.start, {
      fileName: "plan.svg",
      rightsConfirmed: true,
    });
    await u.mutation(api.train.attach, {
      projectId,
      artifactId: await readyUpload(t, projectId, "svguser", "plan.svg"),
    });
    await extract(t, svgPlan);
    const g = (await u.query(api.train.get, { projectId }))!;
    expect(g.scale).toMatchObject({ method: "dimension", confirmed: false });
    expect(g.scale!.metresPerUnit).toBeCloseTo(0.025, 4);
    await u.mutation(api.train.recreate, { projectId, metresPerUnit: 0.025 });
    expect((await u.query(api.train.get, { projectId }))!.scale).toMatchObject({
      confirmed: true,
      method: "user",
    });
  });

  it("a raster upload goes to the vision reader first; others cannot see a recreation", async () => {
    const t = setup();
    const u = await signUp(t, "rasteruser");
    const other = await signUp(t, "nosy");
    const { projectId } = await u.mutation(api.train.start, {
      fileName: "scan.png",
      rightsConfirmed: true,
    });
    await u.mutation(api.train.attach, {
      projectId,
      artifactId: await readyUpload(t, projectId, "rasteruser", "scan.png"),
    });
    expect((await u.query(api.train.get, { projectId }))!.status).toBe("reading");
    expect(await errorCode(other.query(api.train.get, { projectId }))).toBe("NOT_FOUND");
    expect(await errorCode(other.mutation(api.train.recreate, { projectId }))).toBe("NOT_FOUND");
    expect(await other.query(api.train.list, {})).toEqual([]);
  });

  it("a worker result that is not a plan fails the drawing instead of storing it", async () => {
    const t = setup();
    const u = await signUp(t, "badplan");
    const { projectId } = await u.mutation(api.train.start, {
      fileName: "x.dxf",
      rightsConfirmed: true,
    });
    await u.mutation(api.train.attach, {
      projectId,
      artifactId: await readyUpload(t, projectId, "badplan", "x.dxf"),
    });
    await extract(t, { rooms: "nope" });
    const g = (await u.query(api.train.get, { projectId }))!;
    expect(g.status).toBe("failed");
    expect(g.error!.code).toBe("BAD_OUTPUT");
  });
});
