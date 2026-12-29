/**
 * Phase 9: free-form buildings (schemaVersion 2.0) from the agent through the same backend
 * gate, and the render-and-converse loop: after a successful agent build the agent gets one
 * review turn that reads the engine's report; a review's own builds are not reviewed again.
 */
import { describe, expect, it } from "vitest";
import { api, internal } from "../../convex/_generated/api";
import { setup, signUp, WORKER_SECRET } from "./setup";

type T = ReturnType<typeof setup>;
const circle = (r: number) => ({ shape: "circle", center: [0, 0], radius: r });
const rotunda = (rise: number) => ({
  schemaVersion: "2.0",
  projectType: "architectural",
  name: "Rotunda",
  units: "m",
  building: {
    levels: [{ id: "L0", name: "Ground", elevation: 0, height: 4 }],
    elements: [
      {
        id: "S0",
        role: "slab",
        level: "L0",
        geometry: { type: "extrusion", outline: circle(8.15), base: -0.2, height: 0.2 },
      },
      {
        id: "R1",
        role: "roof",
        level: "L0",
        geometry: { type: "dome", center: [0, 0], base: 4, radius: 8.15, rise, thickness: 0.15 },
      },
    ],
    spaces: [{ id: "H", name: "Hall", type: "hall", level: "L0", outline: circle(7.85) }],
  },
});

async function completeBim(t: T) {
  const claim = await t.mutation(api.worker.claimJob, {
    secret: WORKER_SECRET,
    workerId: "bim-1",
    engines: ["ifcopenshell"],
  });
  if (!claim) throw new Error("nothing to claim");
  const base = `projects/${claim.projectId}/jobs/${claim.jobId}`;
  await t.mutation(api.worker.completeBimJob, {
    secret: WORKER_SECRET,
    workerId: "bim-1",
    jobId: claim.jobId,
    engineVersion: "IfcOpenShell 0.9.0.post1",
    parameters: [{ name: "Ground height", key: "level.L0.height", valueMm: 4000, group: "levels" }],
    operations: [{ command: "shape_builder.mesh", params: { args: {}, result: "#1" } }],
    measured: {
      volumeMm3: 4e10,
      bboxMin: [-8150, -8150, -200],
      bboxMax: [8150, 8150, 9000],
      bodyCount: 2,
    },
    building: {
      ifcSchema: "IFC4",
      storeys: [{ name: "Ground", elevationM: 0 }],
      spaces: [
        {
          specId: "H",
          globalId: "g1",
          name: "Hall",
          type: "hall",
          storey: "Ground",
          netAreaM2: 193.5,
          expectedNetAreaM2: 193.6,
          outline: [
            [0, 0],
            [1, 0],
            [1, 1],
          ],
        },
      ],
      netFloorAreaM2: 193.5,
      counts: { IfcSlab: 1, IfcRoof: 1 },
      elements: [
        {
          name: "Dome",
          ifcClass: "IfcRoof",
          globalId: "r1",
          storey: "Ground",
          material: "Concrete",
          volumeM3: 40.86,
        },
        {
          name: "Slab",
          ifcClass: "IfcSlab",
          globalId: "s1",
          storey: "Ground",
          material: "Concrete",
          volumeM3: 41.72,
        },
      ],
    },
    validation: {
      status: "geometry_validated",
      findings: [{ check: "designBoundary", severity: "info", message: "ok" }],
    },
    files: [
      {
        kind: "ifc",
        storageKey: `${base}/building.ifc`,
        bytes: 1000,
        sha256: "a".repeat(64),
        mimeType: "application/x-step",
        fileName: "building.ifc",
      },
    ],
  });
  return claim;
}

describe("free-form buildings and the review loop (Phase 9)", () => {
  it("builds an authored building, then reviews it once with the engine's report", async () => {
    const t = setup();
    const user = await signUp(t, "arch");
    const projectId = await user.mutation(api.projects.create, {
      name: "Rotunda",
      category: "architectural",
    });
    const { replyId } = await user.mutation(api.messages.send, {
      projectId,
      content: "A round hall with a dome",
      attachmentIds: [],
    });
    await t.mutation(internal.agent.applyTurn, {
      projectId,
      replyId,
      result: { kind: "specification", summary: "A rotunda.", spec: rotunda(5) },
    });

    const claim = await completeBim(t);
    expect(claim.spec).toMatchObject({ schemaVersion: "2.0" });
    let msgs = await user.query(api.messages.list, { projectId });
    const report = msgs.find((m) => m.role === "system" && m.content.includes("built as IFC"))!;
    expect(report.content).toContain("overall 16.30 × 16.30 × 9.20 m");
    expect(report.content).toContain("Dome 40.86 m³");
    const review = msgs.find((m) => m.buildReview)!;
    expect(review).toMatchObject({ role: "assistant", status: "pending" });

    // The review turn sees the report and is marked as a review in its request.
    const ctx = await t.query(internal.agent.context, { projectId, replyId: review._id });
    expect(ctx!.review).toBe(true);
    expect(ctx!.history.at(-1)!.content).toContain("built as IFC");

    // A satisfied review that returns the same building says what was built, nothing else.
    await t.mutation(internal.agent.applyTurn, {
      projectId,
      replyId: review._id,
      result: {
        kind: "specification",
        summary: "Built: a 16.3 m rotunda, 9 m to the crown. Does it match?",
        spec: rotunda(5),
      },
    });
    msgs = await user.query(api.messages.list, { projectId });
    expect(msgs.find((m) => m._id === review._id)!.content).toBe(
      "Built: a 16.3 m rotunda, 9 m to the crown. Does it match?",
    );

    // A correcting review builds again, and that build is not reviewed a second time.
    const { replyId: r2 } = await user.mutation(api.messages.send, {
      projectId,
      content: "Make the dome taller",
      attachmentIds: [],
    });
    await t.mutation(internal.agent.applyTurn, {
      projectId,
      replyId: r2,
      result: { kind: "specification", summary: "Taller dome.", spec: rotunda(6) },
    });
    await completeBim(t);
    msgs = await user.query(api.messages.list, { projectId });
    const review2 = msgs.filter((m) => m.buildReview).at(-1)!;
    expect(review2._id).not.toBe(review._id);
    await t.mutation(internal.agent.applyTurn, {
      projectId,
      replyId: review2._id,
      result: { kind: "specification", summary: "Corrected.", spec: rotunda(7) },
    });
    await completeBim(t);
    msgs = await user.query(api.messages.list, { projectId });
    expect(msgs.filter((m) => m.buildReview)).toHaveLength(2);
  });

  it("refuses an invalid free-form building before anything is queued", async () => {
    const t = setup();
    const user = await signUp(t, "arch2");
    const projectId = await user.mutation(api.projects.create, {
      name: "Bad",
      category: "architectural",
    });
    const { replyId } = await user.mutation(api.messages.send, {
      projectId,
      content: "x",
      attachmentIds: [],
    });
    const bad = rotunda(5);
    (bad.building.elements[1]!.geometry as { thickness: number }).thickness = 6; // thicker than its rise
    await t.mutation(internal.agent.applyTurn, {
      projectId,
      replyId,
      result: { kind: "specification", summary: "x", spec: bad },
    });
    const msgs = await user.query(api.messages.list, { projectId });
    expect(msgs.find((m) => m._id === replyId)).toMatchObject({
      status: "error",
      error: { code: "SPEC_INVALID" },
    });
    expect(
      await t.mutation(api.worker.claimJob, {
        secret: WORKER_SECRET,
        workerId: "b",
        engines: ["ifcopenshell"],
      }),
    ).toBeNull();
  });
});
