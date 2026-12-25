/**
 * Phase 3 backend: building specs through the deterministic gate, engine routing (a CAD worker
 * never claims a BIM job), IFC revisions with the measured building summary, rollback,
 * no-change refusal and isolation. Jobs are driven through the worker API exactly as
 * apps/bim-worker does (the engine side is covered by the bim-adapter and Python tests).
 */
import { describe, expect, it } from "vitest";
import { api, internal } from "../../convex/_generated/api";
import studio from "../../packages/design-schema/fixtures/buildings/single-storey-openings.json" with { type: "json" };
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

async function completeBim(
  t: T,
  status: "geometry_validated" | "validation_failed" = "geometry_validated",
) {
  const claim = await t.mutation(api.worker.claimJob, {
    secret: WORKER_SECRET,
    workerId: "bim-1",
    engines: ["ifcopenshell"],
  });
  if (!claim) throw new Error("nothing to claim");
  const base = `projects/${claim.projectId}/jobs/${claim.jobId}`;
  const file = (kind: "ifc" | "glb" | "plan_svg", name: string) => ({
    kind,
    storageKey: `${base}/${name}`,
    bytes: 1000,
    sha256: "a".repeat(64),
    mimeType: "application/octet-stream",
    fileName: name,
  });
  const { revisionId } = await t.mutation(api.worker.completeBimJob, {
    secret: WORKER_SECRET,
    workerId: "bim-1",
    jobId: claim.jobId,
    engineVersion: "IfcOpenShell 0.9.0.post1",
    parameters: [
      {
        name: "Exterior wall thickness",
        key: "walls.exteriorThickness",
        valueMm: 200,
        group: "walls",
      },
    ],
    operations: [
      {
        command: "ifcopenshell.api.geometry.create_2pt_wall",
        params: { args: {}, result: "#1=IfcShapeRepresentation" },
      },
    ],
    measured: {
      volumeMm3: 1e9,
      bboxMin: [-400, -400, -200],
      bboxMax: [8800, 4400, 2950],
      bodyCount: 12,
    },
    building: {
      ifcSchema: "IFC4",
      storeys: [{ name: "Ground floor", elevationM: 0 }],
      spaces: [
        {
          specId: "studio",
          globalId: "g1",
          name: "Studio",
          type: "living",
          storey: "Ground floor",
          netAreaM2: 22.23,
          expectedNetAreaM2: 22.23,
          outline: [
            [0, 0],
            [1, 0],
            [1, 1],
          ],
        },
      ],
      netFloorAreaM2: 22.23,
      counts: { IfcWall: 5, IfcDoor: 2, IfcWindow: 3, IfcSlab: 1, IfcRoof: 1 },
      elements: [
        {
          name: "Wall 1",
          ifcClass: "IfcWall",
          globalId: "w1",
          storey: "Ground floor",
          material: "Masonry",
          volumeM3: 1.2,
        },
      ],
    },
    validation: {
      status,
      findings: [
        {
          check: "area.studio",
          severity: status === "validation_failed" ? "error" : "info",
          message: "area",
        },
      ],
    },
    files: [file("ifc", "building.ifc"), file("glb", "model.glb"), file("plan_svg", "plan-gf.svg")],
  });
  return { claim, revisionId };
}

describe("buildings (Phase 3)", () => {
  it("validates a building spec in the backend and queues an IfcOpenShell job", async () => {
    const t = setup();
    const alice = await signUp(t, "alice");
    const projectId = await alice.mutation(api.projects.create, {
      name: "Studio",
      category: "architectural",
    });
    const bad = JSON.parse(JSON.stringify(studio)) as typeof studio;
    bad.building.storeys[0]!.rooms[1]!.x = 5000;
    expect(
      await errorCode(alice.mutation(api.specifications.submitBuilding, { projectId, spec: bad })),
    ).toBe("INVALID_INPUT");
    const mech = await alice.mutation(api.projects.create, {
      name: "Part",
      category: "mechanical",
    });
    expect(
      await errorCode(
        alice.mutation(api.specifications.submitBuilding, { projectId: mech, spec: studio }),
      ),
    ).toBe("INVALID_INPUT");

    const { jobId } = await alice.mutation(api.specifications.submitBuilding, {
      projectId,
      spec: studio,
    });
    const job = await alice.query(api.designJobs.get, { jobId });
    expect(job).toMatchObject({ type: "bim_generate", engine: "ifcopenshell", status: "queued" });
  });

  it("routes jobs by engine: the CAD worker never takes a building", async () => {
    const t = setup();
    const alice = await signUp(t, "alice");
    const projectId = await alice.mutation(api.projects.create, {
      name: "Studio",
      category: "architectural",
    });
    await alice.mutation(api.specifications.submitBuilding, { projectId, spec: studio });
    expect(
      await t.mutation(api.worker.claimJob, { secret: WORKER_SECRET, workerId: "cad-1" }),
    ).toBeNull();
    expect(
      await t.mutation(api.worker.claimJob, {
        secret: WORKER_SECRET,
        workerId: "cad-1",
        engines: ["solidcraft"],
      }),
    ).toBeNull();
    const claim = await t.mutation(api.worker.claimJob, {
      secret: WORKER_SECRET,
      workerId: "bim-1",
      engines: ["ifcopenshell"],
    });
    expect(claim?.type).toBe("bim_generate");
  });

  it("stores an IFC revision with its building summary, refuses no-change, rolls back failures", async () => {
    const t = setup();
    const alice = await signUp(t, "alice");
    const projectId = await alice.mutation(api.projects.create, {
      name: "Studio",
      category: "architectural",
    });
    await alice.mutation(api.specifications.submitBuilding, { projectId, spec: studio });
    const { revisionId } = await completeBim(t);
    const rev = await alice.query(api.revisions.get, { revisionId });
    expect(rev).toMatchObject({
      number: 1,
      operation: "create",
      isCurrent: true,
      validationStatus: "geometry_validated",
    });
    expect(rev.building?.spaces[0]?.netAreaM2).toBe(22.23);
    expect(rev.artifacts.map((a) => a.kind).sort()).toEqual(["glb", "ifc", "plan_svg"]);
    expect(rev.commands).toEqual(rev.operations);

    expect(
      await errorCode(
        alice.mutation(api.specifications.submitBuilding, { projectId, spec: studio }),
      ),
    ).toBe("NO_CHANGE");

    // Quantities (Phase 4 BOM) come from the measured building summary; nothing is sourced.
    const bom = await alice.query(api.bom.forRevision, { revisionId });
    expect(bom.bom.kind).toBe("building");
    expect(bom.bom.rows.find((r) => r.category === "IfcWall")?.quantity.value).toBe(1);
    expect(
      bom.bom.rows.every((r) => r.supplier.value === null && r.price.source === "not_sourced"),
    ).toBe(true);
    expect(bom.csv.split("\r\n")[0]).toContain("manufacturer_part_number");
    const bob = await signUp(t, "bob");
    expect(await errorCode(bob.query(api.bom.forRevision, { revisionId }))).toBe("NOT_FOUND");

    const taller = JSON.parse(JSON.stringify(studio)) as typeof studio;
    taller.building.storeys[0]!.height = 3000;
    await alice.mutation(api.specifications.submitBuilding, { projectId, spec: taller });
    const failed = await completeBim(t, "validation_failed");
    const r2 = await alice.query(api.revisions.get, { revisionId: failed.revisionId });
    expect(r2).toMatchObject({ number: 2, operation: "rebuild", isCurrent: false });
    expect((await alice.query(api.projects.get, { projectId })).currentRevisionId).toBe(revisionId);
  });

  it("refuses a BIM completion without an IFC file, and keeps buildings private", async () => {
    const t = setup();
    const alice = await signUp(t, "alice");
    const bob = await signUp(t, "bob");
    const projectId = await alice.mutation(api.projects.create, {
      name: "Studio",
      category: "architectural",
    });
    await alice.mutation(api.specifications.submitBuilding, { projectId, spec: studio });
    const claim = (await t.mutation(api.worker.claimJob, {
      secret: WORKER_SECRET,
      workerId: "bim-1",
      engines: ["ifcopenshell"],
    }))!;
    const noIfc = t.mutation(api.worker.completeBimJob, {
      secret: WORKER_SECRET,
      workerId: "bim-1",
      jobId: claim.jobId,
      engineVersion: "x",
      parameters: [],
      operations: [],
      measured: { volumeMm3: 1, bboxMin: [0, 0, 0], bboxMax: [1, 1, 1], bodyCount: 1 },
      building: {
        ifcSchema: "IFC4",
        storeys: [],
        spaces: [],
        netFloorAreaM2: 0,
        counts: {},
        elements: [],
      },
      validation: { status: "geometry_validated", findings: [] },
      files: [],
    });
    expect(await errorCode(noIfc)).toBe("INVALID_INPUT");
    expect(
      await errorCode(bob.mutation(api.specifications.submitBuilding, { projectId, spec: studio })),
    ).toBe("NOT_FOUND");
    expect(await errorCode(bob.query(api.projects.get, { projectId }))).toBe("NOT_FOUND");
  });

  it("queues an agent's building specification as an IFC job, and refuses an invalid one", async () => {
    const t = setup();
    const alice = await signUp(t, "alice");
    const projectId = await alice.mutation(api.projects.create, {
      name: "House",
      category: "architectural",
    });
    const send = async () =>
      (
        await alice.mutation(api.messages.send, {
          projectId,
          content: "a small studio",
          attachmentIds: [],
        })
      ).replyId;

    const bad = JSON.parse(JSON.stringify(studio)) as typeof studio;
    bad.building.storeys[0]!.rooms[1]!.x = 9000;
    const r1 = await send();
    await t.mutation(internal.agent.applyTurn, {
      projectId,
      replyId: r1,
      result: { kind: "specification", summary: "Studio.", spec: bad },
    });
    let msgs = await alice.query(api.messages.list, { projectId });
    expect(msgs.find((m) => m._id === r1)).toMatchObject({
      status: "error",
      error: { code: "SPEC_INVALID" },
    });
    expect(
      await t.mutation(api.worker.claimJob, {
        secret: WORKER_SECRET,
        workerId: "bim-1",
        engines: ["ifcopenshell"],
      }),
    ).toBeNull();

    const r2 = await send();
    await t.mutation(internal.agent.applyTurn, {
      projectId,
      replyId: r2,
      result: { kind: "specification", summary: "Studio.", spec: studio },
    });
    msgs = await alice.query(api.messages.list, { projectId });
    const reply = msgs.find((m) => m._id === r2)!;
    expect(reply.status).toBe("complete");
    expect(reply.jobId).toBeDefined();
    const job = await alice.query(api.designJobs.get, { jobId: reply.jobId! });
    expect(job).toMatchObject({ type: "bim_generate", engine: "ifcopenshell", messageId: r2 });
  });
});
