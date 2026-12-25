import { describe, expect, it } from "vitest";
import { api, internal } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { setup, signUp, WORKER_SECRET } from "./setup";

const pi = {
  length: 100,
  width: 75,
  height: 35,
  wallThickness: 2.5,
  holeDiameter: 2.7,
  holeSpacingX: 58,
  holeSpacingY: 49,
};

async function errorCode(p: Promise<unknown>): Promise<string> {
  // Callers pass a promise created right here, so no rejection goes unobserved.
  try {
    await p;
  } catch (e) {
    const data = (e as { data?: { code?: string } }).data;
    return data?.code ?? String(e);
  }
  return "no error";
}

/** Drive a queued job through the worker API exactly as apps/cad-worker does. */
async function completeAsWorker(t: ReturnType<typeof setup>, projectId: Id<"projects">) {
  const claim = await t.mutation(api.worker.claimJob, { secret: WORKER_SECRET, workerId: "w1" });
  if (!claim) throw new Error("nothing to claim");
  expect(claim.projectId).toBe(projectId);
  await t.mutation(api.worker.reportProgress, {
    secret: WORKER_SECRET,
    workerId: "w1",
    jobId: claim.jobId,
    status: "validating",
    stage: "validating",
    message: "measuring",
  });
  await t.mutation(api.worker.reportProgress, {
    secret: WORKER_SECRET,
    workerId: "w1",
    jobId: claim.jobId,
    status: "exporting",
    stage: "exporting",
    message: "exporting",
  });
  const base = `projects/${projectId}/jobs/${claim.jobId}`;
  const { revisionId } = await t.mutation(api.worker.completeJob, {
    secret: WORKER_SECRET,
    workerId: "w1",
    jobId: claim.jobId,
    engineVersion: "0.69.1",
    parameters: [{ name: "part_length", key: "length", valueMm: 100 }],
    commands: [{ command: "solid.box", params: { length: 1 } }],
    operations: [{ command: "solid.box", params: { length: 1 } }],
    features: [{ group: "body", id: 1, name: "Box1" }],
    measured: { volumeMm3: 1, bboxMin: [0, 0, 0], bboxMax: [100, 75, 35], bodyCount: 1 },
    validation: {
      status: "geometry_validated",
      findings: [{ check: "dimensionX", severity: "info", message: "ok" }],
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
  return { jobId: claim.jobId, revisionId };
}

async function piProject(u: Awaited<ReturnType<typeof signUp>>, name = "Pi case") {
  const projectId = await u.mutation(api.projects.create, {
    name,
    category: "electronics_enclosure",
  });
  return projectId;
}

describe("organisations (5.1)", () => {
  it("two organisations cannot see each other's projects (exit gate)", async () => {
    const t = setup();
    const ann = await signUp(t, "ann");
    const ben = await signUp(t, "ben");
    const cat = await signUp(t, "cat");
    const orgA = await ann.mutation(api.organizations.create, { name: "Studio A" });
    const orgB = await ben.mutation(api.organizations.create, { name: "Studio B" });
    await ann.mutation(api.organizations.addMember, {
      orgId: orgA,
      username: "cat",
      role: "member",
    });
    const pa = await piProject(ann, "A project");
    const pb = await piProject(ben, "B project");
    await ann.mutation(api.organizations.setProjectOrg, { projectId: pa, orgId: orgA });
    await ben.mutation(api.organizations.setProjectOrg, { projectId: pb, orgId: orgB });

    // Cat (member of A) can open and edit A's project, and sees nothing of B's.
    expect((await cat.query(api.projects.get, { projectId: pa })).role).toBe("editor");
    await cat.mutation(api.projects.rename, { projectId: pa, name: "A project, renamed by Cat" });
    expect(await errorCode(cat.query(api.projects.get, { projectId: pb }))).toBe("NOT_FOUND");
    expect(await errorCode(cat.query(api.organizations.get, { orgId: orgB }))).toBe("NOT_FOUND");
    // Ben (org B) sees nothing of org A or its project; Ann nothing of B's.
    expect(await errorCode(ben.query(api.projects.get, { projectId: pa }))).toBe("NOT_FOUND");
    expect(await errorCode(ben.query(api.revisions.listForProject, { projectId: pa }))).toBe(
      "NOT_FOUND",
    );
    expect(await errorCode(ann.query(api.projects.get, { projectId: pb }))).toBe("NOT_FOUND");
    expect((await ben.query(api.projects.listShared, {})).map((p) => p.name)).toEqual([]);
    expect((await cat.query(api.projects.listShared, {})).map((p) => p.name)).toEqual([
      "A project, renamed by Cat",
    ]);
    // A member cannot manage: no archive, delete, members, or moving the project out.
    expect(await errorCode(cat.mutation(api.projects.remove, { projectId: pa }))).toBe("FORBIDDEN");
    expect(
      await errorCode(
        cat.mutation(api.organizations.addMember, { orgId: orgA, username: "ben", role: "member" }),
      ),
    ).toBe("FORBIDDEN");
    // Removing Cat from the org removes the access.
    await ann.mutation(api.organizations.removeMember, {
      orgId: orgA,
      userId: (await cat.query(api.users.viewer, {}))!._id,
    });
    expect(await errorCode(cat.query(api.projects.get, { projectId: pa }))).toBe("NOT_FOUND");
  });

  it("keeps at least one owner", async () => {
    const t = setup();
    const ann = await signUp(t, "ann");
    const org = await ann.mutation(api.organizations.create, { name: "Solo" });
    const me = (await ann.query(api.users.viewer, {}))!._id;
    expect(
      await errorCode(ann.mutation(api.organizations.removeMember, { orgId: org, userId: me })),
    ).toBe("INVALID_STATE");
    expect(
      await errorCode(
        ann.mutation(api.organizations.setMemberRole, { orgId: org, userId: me, role: "member" }),
      ),
    ).toBe("INVALID_STATE");
  });
});

describe("sharing and roles (5.2, exit gate)", () => {
  it("an invited viewer can read but not change; an editor can build; only the owner manages", async () => {
    const t = setup();
    const own = await signUp(t, "owner1");
    const vic = await signUp(t, "viewer1");
    const eve = await signUp(t, "editor1");
    const projectId = await piProject(own);
    await own.mutation(api.sharing.invite, { projectId, username: "viewer1", role: "viewer" });
    await own.mutation(api.sharing.invite, { projectId, username: "editor1", role: "editor" });
    // Nothing until accepted.
    expect(await errorCode(vic.query(api.projects.get, { projectId }))).toBe("NOT_FOUND");
    for (const u of [vic, eve]) {
      const [inv] = await u.query(api.sharing.myInvites, {});
      expect(inv!.from).toBe("owner1");
      await u.mutation(api.sharing.answerInvite, { inviteId: inv!._id, accept: true });
    }
    expect((await vic.query(api.projects.get, { projectId })).role).toBe("viewer");
    expect(
      await errorCode(
        vic.mutation(api.messages.send, { projectId, content: "hi", attachmentIds: [] }),
      ),
    ).toBe("FORBIDDEN");
    expect(
      await errorCode(
        vic.mutation(api.specifications.submitManual, {
          projectId,
          componentType: "enclosure",
          parameters: pi,
        }),
      ),
    ).toBe("FORBIDDEN");
    // The editor builds; the job is metered to the editor.
    await eve.mutation(api.specifications.submitManual, {
      projectId,
      componentType: "enclosure",
      parameters: pi,
    });
    const { revisionId } = await completeAsWorker(t, projectId);
    expect((await vic.query(api.revisions.get, { revisionId })).number).toBe(1);
    expect((await eve.query(api.audit.myUsage, {})).totals.job).toBe(1);
    // Only the owner manages sharing, archive and deletion.
    expect(
      await errorCode(
        eve.mutation(api.sharing.invite, { projectId, username: "viewer1", role: "editor" }),
      ),
    ).toBe("FORBIDDEN");
    expect(
      await errorCode(eve.mutation(api.projects.setArchived, { projectId, archived: true })),
    ).toBe("FORBIDDEN");
    expect(await errorCode(eve.query(api.audit.forProject, { projectId }))).toBe("FORBIDDEN");
    const members = await own.query(api.sharing.members, { projectId });
    expect(members.people.map((p) => `${p.username}:${p.role}`).sort()).toEqual([
      "editor1:editor",
      "owner1:owner",
      "viewer1:viewer",
    ]);
    // Removing a member removes access.
    await own.mutation(api.sharing.removeMember, {
      projectId,
      userId: (await vic.query(api.users.viewer, {}))!._id,
    });
    expect(await errorCode(vic.query(api.projects.get, { projectId }))).toBe("NOT_FOUND");
    const log = await own.query(api.audit.forProject, { projectId });
    expect(log.map((e) => e.action)).toEqual(
      expect.arrayContaining(["share.invite", "share.invite.accept", "share.member.remove"]),
    );
  });

  it("share links: token shown once, stored hashed, expire and can be revoked", async () => {
    const t = setup();
    const own = await signUp(t, "owner2");
    const guest = await signUp(t, "guest2");
    const projectId = await piProject(own);
    const { token } = await own.mutation(api.sharing.createLink, {
      projectId,
      role: "reviewer",
      days: 7,
    });
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    await t.run(async (ctx) => {
      const rows = await ctx.db.query("shareLinks").collect();
      expect(rows[0]!.tokenHash).not.toBe(token);
      expect(JSON.stringify(rows)).not.toContain(token);
    });
    expect(await errorCode(guest.mutation(api.sharing.redeemLink, { token: "f".repeat(64) }))).toBe(
      "NOT_FOUND",
    );
    expect(await guest.mutation(api.sharing.redeemLink, { token })).toBe(projectId);
    expect((await guest.query(api.projects.get, { projectId })).role).toBe("reviewer");
    const [link] = (await own.query(api.sharing.members, { projectId })).links;
    await own.mutation(api.sharing.revokeLink, { linkId: link!._id });
    const late = await signUp(t, "late2");
    expect(await errorCode(late.mutation(api.sharing.redeemLink, { token }))).toBe("NOT_FOUND");
    // Expiry.
    const { token: t2 } = await own.mutation(api.sharing.createLink, {
      projectId,
      role: "viewer",
      days: 1,
    });
    await t.run(async (ctx) => {
      for (const r of await ctx.db.query("shareLinks").collect())
        await ctx.db.patch(r._id, { expiresAt: Date.now() - 1 });
    });
    expect(await errorCode(late.mutation(api.sharing.redeemLink, { token: t2 }))).toBe("NOT_FOUND");
  });
});

describe("review and approval (5.3, exit gate)", () => {
  it("records real reviewers and timestamps; never changes validation; credentials self-declared", async () => {
    const t = setup();
    const own = await signUp(t, "owner3");
    const rev1 = await signUp(t, "reviewer3");
    const viewer = await signUp(t, "viewer3");
    const projectId = await piProject(own);
    for (const [u, name, role] of [
      [rev1, "reviewer3", "reviewer"],
      [viewer, "viewer3", "viewer"],
    ] as const) {
      await own.mutation(api.sharing.invite, { projectId, username: name, role });
      const [inv] = await u.query(api.sharing.myInvites, {});
      await u.mutation(api.sharing.answerInvite, { inviteId: inv!._id, accept: true });
    }
    await own.mutation(api.specifications.submitManual, {
      projectId,
      componentType: "enclosure",
      parameters: pi,
    });
    const { revisionId } = await completeAsWorker(t, projectId);
    const before = Date.now();
    expect(
      await errorCode(
        viewer.mutation(api.reviews.submit, { revisionId, decision: "approved", comment: "" }),
      ),
    ).toBe("FORBIDDEN");
    expect(
      await errorCode(
        rev1.mutation(api.reviews.submit, {
          revisionId,
          decision: "changes_requested",
          comment: "",
        }),
      ),
    ).toBe("INVALID_INPUT");
    await rev1.mutation(api.reviews.submit, {
      revisionId,
      decision: "changes_requested",
      comment: "wall too thin near the USB cut-out",
    });
    await rev1.mutation(api.reviews.submit, {
      revisionId,
      decision: "approved",
      comment: "fixed in discussion",
      professional: {
        discipline: "Mechanical",
        registrationBody: "ECSA",
        registrationNumber: "TEST-123",
      },
    });
    const r = await viewer.query(api.reviews.forRevision, { revisionId });
    expect(r.canReview).toBe(false);
    expect(r.reviews).toHaveLength(2);
    expect(
      r.reviews.every(
        (x) =>
          x.reviewerName === "reviewer3" && x.reviewerRole === "reviewer" && x.createdAt >= before,
      ),
    ).toBe(true);
    expect(r.summary.approvals).toEqual([
      expect.objectContaining({
        reviewer: "reviewer3",
        professional: expect.objectContaining({ registrationBody: "ECSA" }),
      }),
    ]);
    expect(r.summary.changesRequested).toBe(0); // the reviewer's latest decision is the approval
    expect((await own.query(api.revisions.get, { revisionId })).validationStatus).toBe(
      "geometry_validated",
    );
    expect((await own.query(api.audit.forProject, { projectId })).map((e) => e.action)).toEqual(
      expect.arrayContaining(["review.changes_requested", "review.approved"]),
    );
  });

  it("a revision that failed validation cannot be approved", async () => {
    const t = setup();
    const own = await signUp(t, "owner4");
    const projectId = await piProject(own);
    await own.mutation(api.specifications.submitManual, {
      projectId,
      componentType: "enclosure",
      parameters: pi,
    });
    const { revisionId } = await completeAsWorker(t, projectId);
    await t.run(async (ctx) => ctx.db.patch(revisionId, { validationStatus: "validation_failed" }));
    expect(
      await errorCode(
        own.mutation(api.reviews.submit, { revisionId, decision: "approved", comment: "" }),
      ),
    ).toBe("INVALID_STATE");
  });
});

describe("metering, rate limits, monitoring (5.4–5.5)", () => {
  it("rate-limits chat messages per user", async () => {
    const t = setup();
    const u = await signUp(t, "chatty");
    const projectId = await piProject(u);
    for (let i = 0; i < 30; i++)
      await u.mutation(api.messages.send, { projectId, content: `m${i}`, attachmentIds: [] });
    expect(
      await errorCode(
        u.mutation(api.messages.send, { projectId, content: "one more", attachmentIds: [] }),
      ),
    ).toBe("RATE_LIMITED");
    const usage = await u.query(api.audit.myUsage, {});
    expect(usage.totals.message).toBe(30);
    expect(usage.limits.find((l) => l.kind === "message")).toMatchObject({ used: 30, max: 30 });
  });

  it("meters compute and storage on completion and groups failures", async () => {
    const t = setup();
    const u = await signUp(t, "metered");
    const projectId = await piProject(u);
    await u.mutation(api.specifications.submitManual, {
      projectId,
      componentType: "enclosure",
      parameters: pi,
    });
    await completeAsWorker(t, projectId);
    const usage = await u.query(api.audit.myUsage, {});
    expect(usage.totals.storage_bytes).toBe(20);
    expect(usage.totals.compute_ms).toBeGreaterThanOrEqual(0);
    // Two failures with different ids and numbers group into one error.
    for (const n of [1, 2]) {
      const p = await piProject(u, `f${n}`);
      await u.mutation(api.specifications.submitManual, {
        projectId: p,
        componentType: "enclosure",
        parameters: { ...pi, length: 100 + n },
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
        message: `engine crashed after ${n * 1000} ms in job ${claim!.jobId}`,
        retryable: false,
      });
    }
    await t.run(async (ctx) => {
      const groups = await ctx.db.query("errorEvents").collect();
      expect(groups).toHaveLength(1);
      expect(groups[0]!.count).toBe(2);
    });
  });

  it("alerts fire and resolve; the dashboard is for operators only", async () => {
    const t = setup();
    const op = await signUp(t, "operator");
    const other = await signUp(t, "someone");
    process.env.OPS_USERNAMES = "operator";
    expect(await errorCode(other.query(api.ops.dashboard, {}))).toBe("FORBIDDEN");
    await t.mutation(api.ops.heartbeat, {
      secret: WORKER_SECRET,
      workerId: "cad-1",
      service: "cad-worker",
      version: "0.69.1",
    });
    await t.run(async (ctx) => {
      const hb = await ctx.db.query("workerHeartbeats").first();
      await ctx.db.patch(hb!._id, { lastSeen: Date.now() - 5 * 60_000 });
    });
    await t.mutation(internal.ops.evaluateAlerts, {});
    let d = await op.query(api.ops.dashboard, {});
    expect(d.alerts.map((a) => a.rule)).toEqual(["worker_down"]);
    await t.mutation(api.ops.heartbeat, {
      secret: WORKER_SECRET,
      workerId: "cad-1",
      service: "cad-worker",
      version: "0.69.1",
    });
    await t.mutation(internal.ops.evaluateAlerts, {});
    d = await op.query(api.ops.dashboard, {});
    expect(d.alerts).toEqual([]);
    expect(d.metrics.workers[0]).toMatchObject({ service: "cad-worker", alive: true });
    delete process.env.OPS_USERNAMES;
  });
});

void (null as unknown as Id<"projects">);
