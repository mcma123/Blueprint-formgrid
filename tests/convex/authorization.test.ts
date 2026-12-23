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

describe("authentication", () => {
  it("refuses anonymous callers", async () => {
    const t = setup();
    expect(
      await errorCode(t.mutation(api.projects.create, { name: "x", category: "mechanical" })),
    ).toBe("UNAUTHENTICATED");
    expect(await t.query(api.users.viewer, {})).toBeNull();
  });

  it("signs up, shows the username and rejects a taken name", async () => {
    const t = setup();
    const alice = await signUp(t, "alice");
    expect((await alice.query(api.users.viewer, {}))?.username).toBe("alice");
    const again = await t.mutation(api.auth.signUpWithUsernamePassword, {
      username: "alice",
      password: "another long password 1",
    });
    expect(again.status).toBe("error");
  });
});

describe("project isolation (AC14)", () => {
  it("keeps every project, job, revision and artifact private to its owner", async () => {
    const t = setup();
    const alice = await signUp(t, "alice");
    const bob = await signUp(t, "bob");
    const projectId = await alice.mutation(api.projects.create, {
      name: "Pi case",
      category: "electronics_enclosure",
    });
    await alice.mutation(api.specifications.submitManual, {
      projectId,
      componentType: "enclosure",
      parameters: pi,
    });
    const { jobId, revisionId } = await completeAsWorker(t, projectId);
    const rev = await alice.query(api.revisions.get, { revisionId });
    const artifactId = rev.artifacts[0]!._id;

    // Alice sees her data.
    expect((await alice.query(api.projects.get, { projectId })).status).toBe("ready");
    expect(rev.number).toBe(1);

    // Bob sees nothing and can change nothing; existence is not revealed (NOT_FOUND).
    const listed = await bob.query(api.projects.list, {
      paginationOpts: { numItems: 20, cursor: null },
    });
    expect(listed.page).toHaveLength(0);
    for (const p of [
      () => bob.query(api.projects.get, { projectId }),
      () => bob.mutation(api.projects.rename, { projectId, name: "mine now" }),
      () => bob.mutation(api.projects.setArchived, { projectId, archived: true }),
      () => bob.mutation(api.projects.duplicate, { projectId }),
      () => bob.mutation(api.projects.remove, { projectId }),
      () => bob.query(api.messages.list, { projectId }),
      () => bob.mutation(api.messages.send, { projectId, content: "hi", attachmentIds: [] }),
      () =>
        bob.mutation(api.specifications.submitManual, {
          projectId,
          componentType: "box",
          parameters: { length: 1, width: 1, height: 1 },
        }),
      () => bob.query(api.specifications.current, { projectId }),
      () => bob.query(api.designJobs.listForProject, { projectId }),
      () => bob.query(api.designJobs.get, { jobId }),
      () => bob.mutation(api.designJobs.cancel, { jobId }),
      () => bob.query(api.revisions.listForProject, { projectId }),
      () => bob.query(api.revisions.get, { revisionId }),
      () => bob.query(internal.artifacts.accessibleArtifact, { artifactId }),
      () => bob.action(api.artifacts.downloadUrl, { artifactId }),
      () =>
        bob.action(api.artifacts.requestAttachmentUpload, {
          projectId,
          fileName: "a.png",
          mimeType: "image/png",
          bytes: 10,
        }),
    ]) {
      expect(await errorCode(p())).toBe("NOT_FOUND");
    }
    expect((await alice.query(api.projects.get, { projectId })).name).toBe("Pi case");
  });
});

describe("worker API", () => {
  it("requires the worker secret", async () => {
    const t = setup();
    expect(
      await errorCode(t.mutation(api.worker.claimJob, { secret: "wrong", workerId: "w" })),
    ).toBe("FORBIDDEN");
    expect(await errorCode(t.query(api.worker.ping, { secret: "" }))).toBe("FORBIDDEN");
  });

  it("refuses artifacts outside the job's own folder", async () => {
    const t = setup();
    const alice = await signUp(t, "alice");
    const projectId = await alice.mutation(api.projects.create, {
      name: "P",
      category: "mechanical",
    });
    await alice.mutation(api.specifications.submitManual, {
      projectId,
      componentType: "box",
      parameters: { length: 1, width: 2, height: 3 },
    });
    const claim = (await t.mutation(api.worker.claimJob, {
      secret: WORKER_SECRET,
      workerId: "w1",
    }))!;
    const code = await errorCode(
      t.mutation(api.worker.completeJob, {
        secret: WORKER_SECRET,
        workerId: "w1",
        jobId: claim.jobId,
        engineVersion: "0.69.1",
        parameters: [],
        commands: [],
        operations: [],
        features: [],
        measured: { volumeMm3: 6, bboxMin: [0, 0, 0], bboxMax: [1, 2, 3], bodyCount: 1 },
        validation: { status: "geometry_validated", findings: [] },
        files: [
          {
            kind: "native",
            storageKey: "projects/OTHER/jobs/x/design.sc",
            bytes: 1,
            sha256: "c",
            mimeType: "x",
            fileName: "design.sc",
          },
        ],
      }),
    );
    expect(code).toBe("FORBIDDEN");
  });

  it("only the worker holding the lease can report", async () => {
    const t = setup();
    const alice = await signUp(t, "alice");
    const projectId = await alice.mutation(api.projects.create, {
      name: "P",
      category: "mechanical",
    });
    await alice.mutation(api.specifications.submitManual, {
      projectId,
      componentType: "box",
      parameters: { length: 1, width: 2, height: 3 },
    });
    const claim = (await t.mutation(api.worker.claimJob, {
      secret: WORKER_SECRET,
      workerId: "w1",
    }))!;
    expect(
      await errorCode(
        t.mutation(api.worker.reportProgress, {
          secret: WORKER_SECRET,
          workerId: "intruder",
          jobId: claim.jobId,
          status: "validating",
          stage: "validating",
          message: "",
        }),
      ),
    ).toBe("INVALID_STATE");
  });
});

describe("job lifecycle", () => {
  it("is idempotent for an identical request", async () => {
    const t = setup();
    const alice = await signUp(t, "alice");
    const projectId = await alice.mutation(api.projects.create, {
      name: "P",
      category: "mechanical",
    });
    const a = await alice.mutation(api.specifications.submitManual, {
      projectId,
      componentType: "box",
      parameters: { length: 1, width: 2, height: 3 },
    });
    const b = await alice.mutation(api.specifications.submitManual, {
      projectId,
      componentType: "box",
      parameters: { length: 1, width: 2, height: 3 },
    });
    expect(b.jobId).toBe(a.jobId);
    expect(b.deduplicated).toBe(true);
  });

  it("rejects invalid dimensions before any job exists", async () => {
    const t = setup();
    const alice = await signUp(t, "alice");
    const projectId = await alice.mutation(api.projects.create, {
      name: "P",
      category: "mechanical",
    });
    expect(
      await errorCode(
        alice.mutation(api.specifications.submitManual, {
          projectId,
          componentType: "box",
          parameters: { length: -1, width: 2, height: 3 },
        }),
      ),
    ).toBe("INVALID_INPUT");
    expect(await alice.query(api.designJobs.listForProject, { projectId })).toHaveLength(0);
  });

  it("retries infrastructure failures a bounded number of times, then fails honestly", async () => {
    const t = setup();
    const alice = await signUp(t, "alice");
    const projectId = await alice.mutation(api.projects.create, {
      name: "P",
      category: "mechanical",
    });
    const { jobId } = await alice.mutation(api.specifications.submitManual, {
      projectId,
      componentType: "box",
      parameters: { length: 1, width: 2, height: 3 },
    });
    for (let i = 0; i < 2; i++) {
      const c = (await t.mutation(api.worker.claimJob, { secret: WORKER_SECRET, workerId: "w1" }))!;
      await t.mutation(api.worker.failJob, {
        secret: WORKER_SECRET,
        workerId: "w1",
        jobId: c.jobId,
        code: "TIMEOUT",
        message: "engine timed out",
        retryable: true,
      });
    }
    const job = await alice.query(api.designJobs.get, { jobId });
    expect(job.status).toBe("failed");
    expect(job.attempt).toBe(2);
    expect(
      await t.mutation(api.worker.claimJob, { secret: WORKER_SECRET, workerId: "w1" }),
    ).toBeNull();
    const msgs = await alice.query(api.messages.list, { projectId });
    expect(msgs.at(-1)?.status).toBe("error");
    expect((await alice.query(api.projects.get, { projectId })).status).toBe("failed");
  });

  it("cancels a queued job", async () => {
    const t = setup();
    const alice = await signUp(t, "alice");
    const projectId = await alice.mutation(api.projects.create, {
      name: "P",
      category: "mechanical",
    });
    const { jobId } = await alice.mutation(api.specifications.submitManual, {
      projectId,
      componentType: "box",
      parameters: { length: 1, width: 2, height: 3 },
    });
    await alice.mutation(api.designJobs.cancel, { jobId });
    expect((await alice.query(api.designJobs.get, { jobId })).status).toBe("cancelled");
    expect(
      await t.mutation(api.worker.claimJob, { secret: WORKER_SECRET, workerId: "w1" }),
    ).toBeNull();
  });

  it("records a completed revision with artifacts and a validation report", async () => {
    const t = setup();
    const alice = await signUp(t, "alice");
    const projectId = await alice.mutation(api.projects.create, {
      name: "P",
      category: "electronics_enclosure",
    });
    await alice.mutation(api.specifications.submitManual, {
      projectId,
      componentType: "enclosure",
      parameters: pi,
    });
    const { revisionId } = await completeAsWorker(t, projectId);
    const rev = await alice.query(api.revisions.get, { revisionId });
    expect(rev.validation?.result).toBe("geometry_validated");
    expect(rev.artifacts.map((a) => a.kind).sort()).toEqual(["glb", "native"]);
    expect(rev.specification?.source).toBe("manual");
  });
});

describe("agent turn", () => {
  it("reports honestly when no agent service is configured", async () => {
    const t = setup();
    const alice = await signUp(t, "alice");
    const projectId = await alice.mutation(api.projects.create, {
      name: "Pi case",
      category: "electronics_enclosure",
      prompt: "Design an enclosure for a Raspberry Pi with ventilation and mounting holes",
    });
    await t.finishAllScheduledFunctions(() => undefined);
    const msgs = await alice.query(api.messages.list, { projectId });
    expect(msgs.map((m) => m.role)).toEqual(["user", "assistant"]);
    expect(msgs[1]!.status).toBe("error");
    expect(msgs[1]!.error?.code).toBe("AGENT_NOT_CONFIGURED");
    expect(await alice.query(api.designJobs.listForProject, { projectId })).toHaveLength(0);
  });

  it("validates agent specifications in the backend before queueing", async () => {
    const t = setup();
    const alice = await signUp(t, "alice");
    const projectId = await alice.mutation(api.projects.create, {
      name: "P",
      category: "electronics_enclosure",
    });
    const { replyId } = await alice.mutation(api.messages.send, {
      projectId,
      content: "make a box",
      attachmentIds: [],
    });
    const spec = {
      schemaVersion: "1.0",
      projectType: "electronics_enclosure",
      name: "Box",
      units: "mm",
      components: [{ id: "part", type: "enclosure", parameters: { ...pi, wallThickness: 60 } }],
      assumptions: [{ id: "a1", text: "PLA", source: "agent" }],
    };
    await t.mutation(internal.agent.applyTurn, {
      projectId,
      replyId,
      result: { kind: "specification", summary: "Here", spec },
    });
    let reply = (await alice.query(api.messages.list, { projectId })).find(
      (m) => m._id === replyId,
    )!;
    expect(reply.error?.code).toBe("SPEC_INVALID");
    expect(await alice.query(api.designJobs.listForProject, { projectId })).toHaveLength(0);

    const { replyId: r2 } = await alice.mutation(api.messages.send, {
      projectId,
      content: "fix it",
      attachmentIds: [],
    });
    await t.mutation(internal.agent.applyTurn, {
      projectId,
      replyId: r2,
      result: {
        kind: "specification",
        summary: "Fixed",
        spec: { ...spec, components: [{ id: "part", type: "enclosure", parameters: pi }] },
      },
    });
    reply = (await alice.query(api.messages.list, { projectId })).find((m) => m._id === r2)!;
    expect(reply.status).toBe("complete");
    expect(reply.jobId).toBeDefined();
    expect(reply.assumptions).toEqual(["PLA"]);
  });
});
