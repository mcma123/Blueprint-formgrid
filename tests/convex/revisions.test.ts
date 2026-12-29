/**
 * Phase 2 backend: modifications, rollback, restore, compare, proposals, bounded repair,
 * and isolation of every new endpoint. Jobs are driven through the worker API exactly as
 * apps/cad-worker does (the engine side is covered by the cad-adapter engine tests).
 */
import { describe, expect, it } from "vitest";
import { api, internal } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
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

const plate = { length: 100, width: 60, thickness: 5 };

/** Claim the next job and complete it with the given result; returns the claim too. */
async function runJob(
  t: T,
  opts: { status?: "geometry_validated" | "validation_failed"; lengthMm?: number } = {},
) {
  const claim = await t.mutation(api.worker.claimJob, { secret: WORKER_SECRET, workerId: "w1" });
  if (!claim) throw new Error("nothing to claim");
  const base = `projects/${claim.projectId}/jobs/${claim.jobId}`;
  const L = opts.lengthMm ?? 100;
  const status = opts.status ?? "geometry_validated";
  const file = (kind: "native" | "glb" | "drawing_svg", name: string, sha: string) => ({
    kind,
    storageKey: `${base}/${name}`,
    bytes: 100,
    sha256: sha.repeat(64),
    mimeType: "application/octet-stream",
    fileName: name,
  });
  const { revisionId } = await t.mutation(api.worker.completeJob, {
    secret: WORKER_SECRET,
    workerId: "w1",
    jobId: claim.jobId,
    engineVersion: "0.69.1",
    parameters: [
      { name: "part_length", key: "length", valueMm: L, group: "body" },
      { name: "part_width", key: "width", valueMm: 60, group: "body" },
      { name: "part_thickness", key: "thickness", valueMm: 5, group: "body" },
    ],
    commands: [{ command: "solid.box", params: { length: "part_length" } }],
    operations:
      claim.type === "cad_modify"
        ? [
            { command: "open", params: { file: "parent.sc" } },
            { command: "set_parameter", params: { name: "part_length", value: `${L} mm` } },
          ]
        : [{ command: "solid.box", params: { length: "part_length" } }],
    features: [{ group: "body", id: 1, name: "Box1" }],
    inspection: {
      areaMm2: 1,
      faces: 6,
      edges: 12,
      vertices: 8,
      faceTypes: { plane: 6 },
      centerOfMass: [L / 2, 30, 2.5],
      material: "Aluminum",
      densityGPerCm3: 2.7,
      massG: (L * 60 * 5 * 2.7) / 1000,
    },
    measured: { volumeMm3: L * 300, bboxMin: [0, 0, 0], bboxMax: [L, 60, 5], bodyCount: 1 },
    validation: {
      status,
      findings: [
        {
          check: "dimensionX",
          severity: status === "validation_failed" ? "error" : "info",
          message: status === "validation_failed" ? "X is wrong" : "X ok",
        },
      ],
    },
    files: [
      file("native", "design.sc", "a"),
      file("glb", "model.glb", "b"),
      file("drawing_svg", "drawing.svg", "c"),
    ],
  });
  return { claim, revisionId };
}

async function projectWithRevision(t: T, username = "alice") {
  const user = await signUp(t, username);
  const projectId = await user.mutation(api.projects.create, {
    name: "Bracket",
    category: "mechanical",
  });
  await user.mutation(api.specifications.submitManual, {
    projectId,
    componentType: "plate",
    parameters: plate,
  });
  const first = await runJob(t);
  return { user, projectId, rev1: first.revisionId };
}

describe("modification of the current revision (AC7–AC10)", () => {
  it("runs a parameter edit as an in-place modify job with the parent's file", async () => {
    const t = setup();
    const { user, projectId, rev1 } = await projectWithRevision(t);
    const r = await user.mutation(api.specifications.modifyParameters, {
      projectId,
      baseRevisionId: rev1,
      edits: [{ key: "length", value: 0.13, unit: "m" }],
    });
    expect(r.plan).toBe("modify");
    const job = await user.query(api.designJobs.get, { jobId: r.jobId });
    expect(job.type).toBe("cad_modify");
    expect(job.parentRevisionId).toBe(rev1);
    expect(job.change?.changes).toEqual([{ key: "length", group: "body", from: 100, to: 130 }]);

    const { claim, revisionId } = await runJob(t, { lengthMm: 130 });
    expect(claim.type).toBe("cad_modify");
    expect(claim.revisionNumber).toBe(2);
    expect(claim.parent?.number).toBe(1);
    expect(claim.parent?.nativeKey).toMatch(/\/design\.sc$/);
    expect(claim.parent?.features).toEqual([{ group: "body", id: 1, name: "Box1" }]);
    expect(
      (claim.spec as { components: { parameters: { length: number } }[] }).components[0]!.parameters
        .length,
    ).toBe(130);

    const rev = await user.query(api.revisions.get, { revisionId });
    expect(rev.number).toBe(2);
    expect(rev.operation).toBe("modify");
    expect(rev.parentNumber).toBe(1);
    expect(rev.isCurrent).toBe(true);
    expect(rev.change?.changes[0]).toMatchObject({ key: "length", from: 100, to: 130 });
    expect(rev.operations?.map((o) => o.command)).toEqual(["open", "set_parameter"]);
    expect(rev.inspection?.massG).toBeCloseTo(105.3, 6);
    expect(rev.artifacts.map((a) => a.kind).sort()).toEqual(["drawing_svg", "glb", "native"]);
    expect((await user.query(api.projects.get, { projectId })).currentRevisionId).toBe(revisionId);
  });

  it("refuses edits on a stale revision and edits that change nothing", async () => {
    const t = setup();
    const { user, projectId, rev1 } = await projectWithRevision(t);
    expect(
      await errorCode(
        user.mutation(api.specifications.modifyParameters, {
          projectId,
          baseRevisionId: rev1,
          edits: [{ key: "length", value: 100 }],
        }),
      ),
    ).toBe("NO_CHANGE");
    await user.mutation(api.specifications.modifyParameters, {
      projectId,
      baseRevisionId: rev1,
      edits: [{ key: "length", value: 120 }],
    });
    await runJob(t, { lengthMm: 120 });
    expect(
      await errorCode(
        user.mutation(api.specifications.modifyParameters, {
          projectId,
          baseRevisionId: rev1,
          edits: [{ key: "length", value: 140 }],
        }),
      ),
    ).toBe("INVALID_STATE");
    for (const bad of [
      { key: "length", value: -5 },
      { key: "colour", value: 3 },
      { key: "length", value: 5, unit: "furlong" },
    ]) {
      const current = (await user.query(api.projects.get, { projectId })).currentRevisionId!;
      expect(
        await errorCode(
          user.mutation(api.specifications.modifyParameters, {
            projectId,
            baseRevisionId: current,
            edits: [bad],
          }),
        ),
      ).toBe("INVALID_INPUT");
    }
  });

  it("rolls back: a revision that fails validation is kept but never made current", async () => {
    const t = setup();
    const { user, projectId, rev1 } = await projectWithRevision(t);
    await user.mutation(api.specifications.modifyParameters, {
      projectId,
      baseRevisionId: rev1,
      edits: [{ key: "length", value: 150 }],
    });
    const { revisionId } = await runJob(t, { status: "validation_failed", lengthMm: 150 });
    const project = await user.query(api.projects.get, { projectId });
    expect(project.currentRevisionId).toBe(rev1);
    expect(project.status).toBe("ready");
    const failed = await user.query(api.revisions.get, { revisionId });
    expect(failed.isCurrent).toBe(false);
    expect(failed.validationStatus).toBe("validation_failed");
    const msgs = await user.query(api.messages.list, { projectId });
    expect(msgs.at(-1)!.content).toMatch(/NOT made current; the previous revision stays live/);
    // A failed revision cannot be restored.
    expect(await errorCode(user.mutation(api.revisions.restore, { revisionId }))).toBe(
      "INVALID_STATE",
    );
  });
});

describe("restore and compare (AC11, §5.8)", () => {
  it("restores an earlier revision as a new revision with the same files", async () => {
    const t = setup();
    const { user, projectId, rev1 } = await projectWithRevision(t);
    await user.mutation(api.specifications.modifyParameters, {
      projectId,
      baseRevisionId: rev1,
      edits: [{ key: "length", value: 130 }],
    });
    const { revisionId: rev2 } = await runJob(t, { lengthMm: 130 });

    expect(await errorCode(user.mutation(api.revisions.restore, { revisionId: rev2 }))).toBe(
      "INVALID_STATE",
    );
    const { revisionId: rev3, number } = await user.mutation(api.revisions.restore, {
      revisionId: rev1,
    });
    expect(number).toBe(3);
    const r1 = await user.query(api.revisions.get, { revisionId: rev1 });
    const r3 = await user.query(api.revisions.get, { revisionId: rev3 });
    expect(r3.operation).toBe("restore");
    expect(r3.restoredFromNumber).toBe(1);
    expect(r3.parentNumber).toBe(2);
    expect(r3.isCurrent).toBe(true);
    expect(r3.parameters).toEqual(r1.parameters);
    expect(r3.measured).toEqual(r1.measured);
    expect(r3.validation?.result).toBe(r1.validation?.result);
    const sha = (r: typeof r1) => r.artifacts.map((a) => `${a.kind}:${a.sha256}`).sort();
    expect(sha(r3)).toEqual(sha(r1));
    expect(
      (await user.query(api.revisions.listForProject, { projectId })).map((r) => r.number),
    ).toEqual([3, 2, 1]);

    const cmp = await user.query(api.revisions.compare, { a: rev1, b: rev2 });
    expect(cmp.parameters.find((p) => p.key === "length")).toEqual({
      key: "length",
      a: 100,
      b: 130,
      changed: true,
    });
    expect(cmp.parameters.find((p) => p.key === "width")?.changed).toBe(false);
    expect(cmp.measured.sizeB[0]).toBe(130);

    // The next build after a restore modifies the RESTORED state.
    await user.mutation(api.specifications.modifyParameters, {
      projectId,
      baseRevisionId: rev3,
      edits: [{ key: "width", value: 70 }],
    });
    const { claim } = await runJob(t);
    expect(claim.parent?.number).toBe(3);
    expect(claim.revisionNumber).toBe(4);
  });

  it("refuses to restore while a build is running", async () => {
    const t = setup();
    const { user, projectId, rev1 } = await projectWithRevision(t);
    await user.mutation(api.specifications.modifyParameters, {
      projectId,
      baseRevisionId: rev1,
      edits: [{ key: "length", value: 130 }],
    });
    const { revisionId: rev2 } = await runJob(t, { lengthMm: 130 });
    await user.mutation(api.specifications.modifyParameters, {
      projectId,
      baseRevisionId: rev2,
      edits: [{ key: "length", value: 140 }],
    });
    expect(await errorCode(user.mutation(api.revisions.restore, { revisionId: rev1 }))).toBe(
      "INVALID_STATE",
    );
  });

  it("duplicates a revision into a new project that the engine rebuilds", async () => {
    const t = setup();
    const { user, rev1 } = await projectWithRevision(t);
    const copyId = await user.mutation(api.revisions.duplicateToProject, { revisionId: rev1 });
    const copy = await user.query(api.projects.get, { projectId: copyId });
    expect(copy.name).toBe("Bracket (rev 1 copy)");
    expect(copy.status).toBe("generating");
    const { claim } = await runJob(t);
    expect(claim.projectId).toBe(copyId);
    expect(claim.type).toBe("cad_generate");
  });
});

describe("agent proposals (2.1.2)", () => {
  async function agentReply(
    t: T,
    user: Awaited<ReturnType<typeof signUp>>,
    projectId: Id<"projects">,
  ) {
    const { replyId } = await user.mutation(api.messages.send, {
      projectId,
      content: "make it 130 mm long",
      attachmentIds: [],
    });
    return replyId;
  }
  const specWith = (length: number, type = "plate") => ({
    schemaVersion: "1.0",
    projectType: "mechanical",
    name: "Bracket",
    units: "mm",
    components: [
      {
        id: "part",
        type,
        name: "Bracket",
        parameters: type === "plate" ? { ...plate, length } : { diameter: 20, height: length },
      },
    ],
  });

  it("turns an agent spec into a pending change, applied only by the user", async () => {
    const t = setup();
    const { user, projectId } = await projectWithRevision(t);
    const replyId = await agentReply(t, user, projectId);
    await t.mutation(internal.agent.applyTurn, {
      projectId,
      replyId,
      result: { kind: "specification", summary: "Lengthen to 130 mm.", spec: specWith(130) },
    });
    const msgs = await user.query(api.messages.list, { projectId });
    const reply = msgs.find((m) => m._id === replyId)!;
    expect(reply.proposalId).toBeDefined();
    expect(reply.jobId).toBeUndefined(); // nothing queued yet
    const proposal = await user.query(api.proposals.get, { proposalId: reply.proposalId! });
    expect(proposal.status).toBe("pending");
    expect(proposal.change.changes).toEqual([{ key: "length", group: "body", from: 100, to: 130 }]);

    const applied = await user.mutation(api.proposals.apply, { proposalId: reply.proposalId! });
    expect(applied.plan).toBe("modify");
    const { claim } = await runJob(t, { lengthMm: 130 });
    expect(claim.type).toBe("cad_modify");
    expect((await user.query(api.proposals.get, { proposalId: reply.proposalId! })).status).toBe(
      "applied",
    );
  });

  it("supersedes a proposal whose base revision is no longer current, and can discard", async () => {
    const t = setup();
    const { user, projectId, rev1 } = await projectWithRevision(t);
    const replyId = await agentReply(t, user, projectId);
    await t.mutation(internal.agent.applyTurn, {
      projectId,
      replyId,
      result: { kind: "specification", summary: "Lengthen.", spec: specWith(130) },
    });
    const proposalId = (await user.query(api.proposals.listPending, { projectId }))[0]!._id;
    await user.mutation(api.specifications.modifyParameters, {
      projectId,
      baseRevisionId: rev1,
      edits: [{ key: "width", value: 70 }],
    });
    await runJob(t);
    // The new current revision superseded it; applying is refused.
    expect((await user.query(api.proposals.get, { proposalId })).status).toBe("superseded");
    expect(await errorCode(user.mutation(api.proposals.apply, { proposalId }))).toBe(
      "INVALID_STATE",
    );

    const reply2 = await agentReply(t, user, projectId);
    await t.mutation(internal.agent.applyTurn, {
      projectId,
      replyId: reply2,
      result: {
        kind: "specification",
        summary: "Make it a shaft.",
        spec: specWith(80, "cylinder"),
      },
    });
    const p2 = (await user.query(api.proposals.listPending, { projectId }))[0]!;
    expect(p2.change.typeChanged).toBe(true); // shown to the user as a rebuild
    await user.mutation(api.proposals.discard, { proposalId: p2._id });
    expect(await user.query(api.proposals.listPending, { projectId })).toEqual([]);
  });

  it("answers 'nothing to change' when the agent repeats the current spec", async () => {
    const t = setup();
    const { user, projectId } = await projectWithRevision(t);
    const replyId = await agentReply(t, user, projectId);
    await t.mutation(internal.agent.applyTurn, {
      projectId,
      replyId,
      result: { kind: "specification", summary: "Same.", spec: specWith(100) },
    });
    const reply = (await user.query(api.messages.list, { projectId })).find(
      (m) => m._id === replyId,
    )!;
    expect(reply.status).toBe("complete");
    expect(reply.content).toMatch(/nothing to change/);
  });
});

describe("bounded repair loop (§12 step 14)", () => {
  it("gives the agent one repair turn after a design failure, then stops", async () => {
    const t = setup();
    const user = await signUp(t, "alice");
    const projectId = await user.mutation(api.projects.create, {
      name: "Bracket",
      category: "mechanical",
    });
    const { replyId } = await user.mutation(api.messages.send, {
      projectId,
      content: "a plate",
      attachmentIds: [],
    });
    await t.mutation(internal.agent.applyTurn, {
      projectId,
      replyId,
      result: {
        kind: "specification",
        summary: "A plate.",
        spec: {
          schemaVersion: "1.0",
          projectType: "mechanical",
          name: "Bracket",
          units: "mm",
          components: [{ id: "part", type: "plate", parameters: plate }],
        },
      },
    });
    const claim1 = await t.mutation(api.worker.claimJob, { secret: WORKER_SECRET, workerId: "w1" });
    await t.mutation(api.worker.failJob, {
      secret: WORKER_SECRET,
      workerId: "w1",
      jobId: claim1!.jobId,
      code: "ENGINE_ERROR",
      message: "step 2 (solid.hole) failed: no body to cut",
      retryable: false,
    });
    let msgs = await user.query(api.messages.list, { projectId });
    const repair = msgs.filter((m) => m.repairAttempt === 1);
    expect(repair).toHaveLength(1);
    expect(repair[0]!.status).toBe("pending");

    // Each repair turn's job fails too: attempts are counted along the chain, and after
    // MAX_REPAIR_ATTEMPTS (3) an explicit stop is posted instead of another repair.
    let pending = repair[0]!;
    for (let attempt = 1; attempt <= 3; attempt++) {
      await t.mutation(internal.agent.applyTurn, {
        projectId,
        replyId: pending._id,
        result: {
          kind: "specification",
          summary: "Retry.",
          spec: {
            schemaVersion: "1.0",
            projectType: "mechanical",
            name: "Bracket",
            units: "mm",
            components: [
              { id: "part", type: "plate", parameters: { ...plate, thickness: 6 + attempt } },
            ],
          },
        },
      });
      const claim = await t.mutation(api.worker.claimJob, {
        secret: WORKER_SECRET,
        workerId: "w1",
      });
      await t.mutation(api.worker.failJob, {
        secret: WORKER_SECRET,
        workerId: "w1",
        jobId: claim!.jobId,
        code: "ENGINE_ERROR",
        message: "failed again",
        retryable: false,
      });
      msgs = await user.query(api.messages.list, { projectId });
      if (attempt < 3) {
        pending = msgs.find((m) => m.repairAttempt === attempt + 1)!;
        expect(pending.status).toBe("pending");
      }
    }
    expect(msgs.filter((m) => (m.repairAttempt ?? 0) > 0)).toHaveLength(3);
    expect(msgs.at(-1)!.content).toMatch(/Automatic repair stopped after 3 attempts/);
  });

  it("does not send infrastructure failures to the agent", async () => {
    const t = setup();
    const user = await signUp(t, "alice");
    const projectId = await user.mutation(api.projects.create, {
      name: "B",
      category: "mechanical",
    });
    const { replyId } = await user.mutation(api.messages.send, {
      projectId,
      content: "x",
      attachmentIds: [],
    });
    await t.mutation(internal.agent.applyTurn, {
      projectId,
      replyId,
      result: {
        kind: "specification",
        summary: "A plate.",
        spec: {
          schemaVersion: "1.0",
          projectType: "mechanical",
          name: "B",
          units: "mm",
          components: [{ id: "part", type: "plate", parameters: plate }],
        },
      },
    });
    const c = await t.mutation(api.worker.claimJob, { secret: WORKER_SECRET, workerId: "w1" });
    await t.mutation(api.worker.failJob, {
      secret: WORKER_SECRET,
      workerId: "w1",
      jobId: c!.jobId,
      code: "TIMEOUT",
      message: "engine call exceeded 60000 ms",
      retryable: false,
    });
    const msgs = await user.query(api.messages.list, { projectId });
    expect(msgs.some((m) => (m.repairAttempt ?? 0) > 0)).toBe(false);
  });
});

describe("Phase 2 isolation", () => {
  it("keeps restore, compare, proposals, edits and explanations private", async () => {
    const t = setup();
    const { user, projectId, rev1 } = await projectWithRevision(t);
    await user.mutation(api.specifications.modifyParameters, {
      projectId,
      baseRevisionId: rev1,
      edits: [{ key: "length", value: 130 }],
    });
    const { revisionId: rev2 } = await runJob(t, { lengthMm: 130 });
    const { replyId } = await user.mutation(api.messages.send, {
      projectId,
      content: "x",
      attachmentIds: [],
    });
    await t.mutation(internal.agent.applyTurn, {
      projectId,
      replyId,
      result: {
        kind: "specification",
        summary: "Wider.",
        spec: {
          schemaVersion: "1.0",
          projectType: "mechanical",
          name: "Bracket",
          units: "mm",
          components: [
            { id: "part", type: "plate", parameters: { ...plate, length: 130, width: 80 } },
          ],
        },
      },
    });
    const proposalId = (await user.query(api.proposals.listPending, { projectId }))[0]!._id;

    const bob = await signUp(t, "bob");
    for (const call of [
      () => bob.mutation(api.revisions.restore, { revisionId: rev1 }),
      () => bob.query(api.revisions.compare, { a: rev1, b: rev2 }),
      () => bob.mutation(api.revisions.duplicateToProject, { revisionId: rev1 }),
      () => bob.query(api.proposals.get, { proposalId }),
      () => bob.query(api.proposals.listPending, { projectId }),
      () => bob.mutation(api.proposals.apply, { proposalId }),
      () => bob.mutation(api.proposals.discard, { proposalId }),
      () =>
        bob.mutation(api.specifications.modifyParameters, {
          projectId,
          baseRevisionId: rev2,
          edits: [{ key: "length", value: 1 }],
        }),
      () => bob.action(api.validation.explain, { revisionId: rev2 }),
    ]) {
      expect(await errorCode(call())).toBe("NOT_FOUND");
    }
  });

  it("explains nothing without an agent service, and says so", async () => {
    const t = setup();
    const { user, rev1 } = await projectWithRevision(t);
    const r = await user.action(api.validation.explain, { revisionId: rev1 });
    expect(r).toMatchObject({ ok: false, code: "AGENT_NOT_CONFIGURED" });
  });
});
