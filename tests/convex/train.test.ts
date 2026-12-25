/**
 * Phase 7 Train mode backend: drawing → extraction job (worker API) → scale → recreation built
 * by the IFC pipeline → accuracy against the drawing → confirmation (only then "verified") →
 * example with consent → held-out evaluation. Plans are real ingest output (packages/recreate/fixtures).
 */
import { describe, expect, it, vi } from "vitest";
import { api, internal } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import dxfPlan from "../../packages/recreate/fixtures/single-storey-openings.dxf.plan.json" with { type: "json" };
import svgPlan from "../../packages/recreate/fixtures/single-storey-openings.svg.plan.json" with { type: "json" };
import platePart from "../../packages/recreate/fixtures/parts/plate.part.json" with { type: "json" };
import pdfPlan from "../../packages/recreate/fixtures/single-storey-openings.pdf.plan.json" with { type: "json" };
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
        ann.mutation(api.train.start, { fileName: "plan.doc", rightsConfirmed: true }),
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

describe("Train mode: PDFs, part drawings and shared examples", () => {
  it("a part drawing is rendered, read, recreated by the CAD engine and checked against the measured box", async () => {
    vi.useFakeTimers();
    const t = setup();
    const u = await signUp(t, "partuser");
    expect(
      await errorCode(
        u.mutation(api.train.start, {
          fileName: "bracket.png",
          rightsConfirmed: true,
          discipline: "part",
        }),
      ),
    ).toBe("INVALID_INPUT");
    const { projectId } = await u.mutation(api.train.start, {
      fileName: "plate.dxf",
      rightsConfirmed: true,
      discipline: "part",
    });
    expect((await u.query(api.projects.get, { projectId })).category).toBe("mechanical");
    await u.mutation(api.train.attach, {
      projectId,
      artifactId: await readyUpload(t, projectId, "partuser", "plate.dxf"),
    });
    // Stage 1: render. A key outside the project is refused.
    let job = await t.mutation(api.train.claimJob, { secret: WORKER_SECRET, workerId: "bim-1" });
    expect(job).toMatchObject({ stage: "render", mode: "part" });
    await t.mutation(api.train.completeJob, {
      secret: WORKER_SECRET,
      workerId: "bim-1",
      jobId: job!.jobId,
      render: { storageKey: "projects/someoneelse/x.png" },
    });
    expect((await u.query(api.train.get, { projectId }))!.error?.code).toBe("BAD_OUTPUT");

    const { projectId: p2 } = await u.mutation(api.train.start, {
      fileName: "plate.dxf",
      rightsConfirmed: true,
      discipline: "part",
    });
    await u.mutation(api.train.attach, {
      projectId: p2,
      artifactId: await readyUpload(t, p2, "partuser", "plate.dxf"),
    });
    job = await t.mutation(api.train.claimJob, { secret: WORKER_SECRET, workerId: "bim-1" });
    await t.mutation(api.train.completeJob, {
      secret: WORKER_SECRET,
      workerId: "bim-1",
      jobId: job!.jobId,
      render: { storageKey: `projects/${p2}/jobs/train-x/render.png` },
    });
    let g = (await u.query(api.train.get, { projectId: p2 }))!;
    expect(g.status).toBe("reading");
    expect(g.hasPreview).toBe(true);
    // The scheduled vision reading runs; with no agent configured here it fails honestly.
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    g = (await u.query(api.train.get, { projectId: p2 }))!;
    expect(g.error?.code).toBe("NOT_CONFIGURED");
    // Stage 2 (after the vision reading): the worker reads the part from the DXF.
    await t.mutation(internal.train.queueRaster, {
      sourceId: g.sourceId,
      hints: {
        isEngineeringDrawing: true,
        scale: "3:2",
        dimensions: [{ text: "120" }],
        notes: null,
      },
    });
    job = await t.mutation(api.train.claimJob, { secret: WORKER_SECRET, workerId: "bim-1" });
    expect(job).toMatchObject({
      stage: "ingest",
      mode: "part",
      hints: expect.objectContaining({ mode: "part", scale: "3:2" }),
    });
    await t.mutation(api.train.completeJob, {
      secret: WORKER_SECRET,
      workerId: "bim-1",
      jobId: job!.jobId,
      plan: platePart,
    });
    g = (await u.query(api.train.get, { projectId: p2 }))!;
    expect(g.status).toBe("extracted");
    expect(g.scale).toMatchObject({ confirmed: false });
    expect(g.scale!.metresPerUnit * 1000).toBeCloseTo(1 / 1.5, 6);
    await u.mutation(api.train.recreate, { projectId: p2 });
    const spec = await t.run(async (ctx) => {
      const j = (await ctx.db.query("designJobs").collect()).find((x) => x.projectId === p2)!;
      expect(j.engine).toBe("solidcraft");
      return (await ctx.db.get(j.specificationId))!.spec as {
        components: { type: string; parameters: Record<string, unknown> }[];
      };
    });
    expect(spec.components[0]).toMatchObject({
      type: "plate",
      parameters: { length: 120, width: 80, thickness: 6 },
    });
    // The CAD worker builds it; accuracy compares the drawing with the engine-measured box.
    const claim = await t.mutation(api.worker.claimJob, {
      secret: WORKER_SECRET,
      workerId: "cad-1",
    });
    const base = `projects/${p2}/jobs/${claim!.jobId}`;
    await t.mutation(api.worker.completeJob, {
      secret: WORKER_SECRET,
      workerId: "cad-1",
      jobId: claim!.jobId,
      engineVersion: "0.69.1",
      parameters: [],
      commands: [],
      operations: [],
      features: [],
      measured: { volumeMm3: 57000, bboxMin: [0, 0, 0], bboxMax: [120, 80, 6], bodyCount: 1 },
      validation: {
        status: "geometry_validated",
        findings: [{ check: "ok", severity: "info", message: "ok" }],
      },
      files: [
        {
          kind: "native",
          storageKey: `${base}/design.sc`,
          bytes: 10,
          sha256: "a".repeat(64),
          mimeType: "application/octet-stream",
          fileName: "design.sc",
        },
        {
          kind: "glb",
          storageKey: `${base}/model.glb`,
          bytes: 10,
          sha256: "b".repeat(64),
          mimeType: "model/gltf-binary",
          fileName: "model.glb",
        },
      ],
    });
    g = (await u.query(api.train.get, { projectId: p2 }))!;
    expect(g.partAccuracy).toMatchObject({ withinTolerance: true });
    expect(g.partAccuracy!.maxErrorPct).toBeLessThan(1e-9);
    expect(g.verified).toBe(false);
    await u.mutation(api.train.confirm, { projectId: p2, useAsExample: true, heldOut: false });
    expect((await u.query(api.train.get, { projectId: p2 }))!.verified).toBe(true);
    expect(await u.query(api.train.examples, {})).toEqual([]); // the example library holds floor plans
    vi.useRealTimers();
  });

  it("a scanned PDF hands its page image to the vision path; a vector PDF uses its title-block scale", async () => {
    const t = setup();
    const u = await signUp(t, "pdfuser");
    const { projectId } = await u.mutation(api.train.start, {
      fileName: "scan.pdf",
      rightsConfirmed: true,
    });
    await u.mutation(api.train.attach, {
      projectId,
      artifactId: await readyUpload(t, projectId, "pdfuser", "scan.pdf"),
    });
    const job = await t.mutation(api.train.claimJob, { secret: WORKER_SECRET, workerId: "bim-1" });
    expect(job).toMatchObject({ kind: "pdf", stage: "ingest", mode: "plan" });
    await t.mutation(api.train.completeJob, {
      secret: WORKER_SECRET,
      workerId: "bim-1",
      jobId: job!.jobId,
      raster: { storageKey: `projects/${projectId}/jobs/train-x/page.jpg`, kind: "jpg" },
    });
    const g = (await u.query(api.train.get, { projectId }))!;
    expect(g.status).toBe("reading");
    const queued = await t.run(
      async (ctx) =>
        (await ctx.db.system.query("_scheduled_functions").collect()).filter((f) =>
          f.name.includes("readRaster"),
        ).length,
    );
    expect(queued).toBeGreaterThan(0);

    const { projectId: vp } = await u.mutation(api.train.start, {
      fileName: "plan.pdf",
      rightsConfirmed: true,
    });
    await u.mutation(api.train.attach, {
      projectId: vp,
      artifactId: await readyUpload(t, vp, "pdfuser", "plan.pdf"),
    });
    await extract(t, pdfPlan);
    const v = (await u.query(api.train.get, { projectId: vp }))!;
    expect(v.scale).toMatchObject({ method: "title_block", confirmed: false });
    expect(v.scale!.evidence).toMatch(/SCALE 1:100/);
  });

  it("organisation members see each other's examples (read-only)", async () => {
    const t = setup();
    const a = await signUp(t, "orgowner");
    const b = await signUp(t, "orgmate");
    const orgId = await a.mutation(api.organizations.create, { name: "Plans Ltd" });
    await a.mutation(api.organizations.addMember, { orgId, username: "orgmate", role: "member" });
    const { projectId } = await a.mutation(api.train.start, {
      fileName: "studio plan.dxf",
      rightsConfirmed: true,
    });
    await a.mutation(api.organizations.setProjectOrg, { projectId, orgId });
    await a.mutation(api.train.attach, {
      projectId,
      artifactId: await readyUpload(t, projectId, "orgowner", "studio plan.dxf"),
    });
    await extract(t, dxfPlan);
    await a.mutation(api.train.recreate, { projectId });
    const spec = await t.run(
      async (ctx) =>
        (await ctx.db.get((await ctx.db.query("designJobs").collect())[0]!.specificationId))!.spec,
    );
    const { expectedBuildingAreas } = await import("@formgrid/design-schema");
    await buildAsWorker(
      t,
      Object.fromEntries(expectedBuildingAreas(spec as never).rooms.map((r) => [r.id, r.netM2])),
    );
    await a.mutation(api.train.confirm, { projectId, useAsExample: true, heldOut: false });
    const seen = await b.query(api.train.examples, {});
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ shared: true, fileName: "studio plan.dxf" });
    expect(await errorCode(b.mutation(api.train.removeExample, { exampleId: seen[0]!._id }))).toBe(
      "NOT_FOUND",
    );
  });
});
