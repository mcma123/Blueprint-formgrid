import { v } from "convex/values";
import { canTransition, isTerminal, JOB_LEASE_MS, type JobStatus } from "@formgrid/shared";
import type { Doc, Id } from "./_generated/dataModel";
import { mutation, query, type MutationCtx } from "./_generated/server";
import { appError, requireWorker } from "./permissions";
import { finding, revisionParameter, validationStatus } from "./schema";
import { postSystemMessage } from "./lib/chat";

/**
 * Worker-facing API (ADR-004 local runner; the same calls back a Windmill script).
 * Authenticated with WORKER_SECRET, which only the worker processes hold. Workers never
 * get user tokens and cannot read anything but the job they hold a lease on.
 */

const PROGRESS: Record<string, number> = {
  translating: 0.1,
  modelling: 0.3,
  validating: 0.55,
  saving: 0.7,
  exporting: 0.8,
  uploading: 0.9,
};

async function holdLease(
  ctx: MutationCtx,
  jobId: Id<"designJobs">,
  workerId: string,
): Promise<Doc<"designJobs">> {
  const job = await ctx.db.get(jobId);
  if (!job) throw appError("NOT_FOUND", "job not found");
  if (job.claimedBy !== workerId || isTerminal(job.status)) {
    throw appError("INVALID_STATE", "this worker no longer holds the job");
  }
  return job;
}

/** Take the oldest queued job; jobs whose lease ran out are re-queued first (bounded attempts). */
export const claimJob = mutation({
  args: { secret: v.string(), workerId: v.string() },
  handler: async (ctx, { secret, workerId }) => {
    requireWorker(secret);
    const now = Date.now();
    for (const status of ["running", "validating", "exporting"] as const) {
      const stale = await ctx.db
        .query("designJobs")
        .withIndex("by_status_lease", (q) => q.eq("status", status).lt("leaseExpiresAt", now))
        .take(10);
      for (const job of stale) {
        await ctx.db.patch(job._id, {
          status: "queued",
          stage: "queued",
          log: [
            ...job.log,
            {
              at: now,
              stage: "lease",
              message: `worker ${job.claimedBy ?? "?"} stopped responding; re-queued`,
            },
          ],
        });
      }
    }
    while (true) {
      const job = await ctx.db
        .query("designJobs")
        .withIndex("by_status_created", (q) => q.eq("status", "queued"))
        .order("asc")
        .first();
      if (!job) return null;
      if (job.attempt >= job.maxAttempts) {
        await failInternal(ctx, job, {
          code: "ATTEMPTS_EXHAUSTED",
          message: `gave up after ${job.attempt} attempts`,
        });
        continue;
      }
      await ctx.db.patch(job._id, {
        status: "running",
        stage: "starting",
        progress: 0.05,
        attempt: job.attempt + 1,
        claimedBy: workerId,
        leaseExpiresAt: now + JOB_LEASE_MS,
        startedAt: job.startedAt ?? now,
        log: [
          ...job.log,
          { at: now, stage: "starting", message: `attempt ${job.attempt + 1} on ${workerId}` },
        ],
      });
      const spec = await ctx.db.get(job.specificationId);
      return {
        jobId: job._id,
        projectId: job.projectId,
        attempt: job.attempt + 1,
        spec: spec?.spec ?? null,
        meshQuality: job.meshQuality ?? "standard",
      };
    }
  },
});

export const reportProgress = mutation({
  args: {
    secret: v.string(),
    workerId: v.string(),
    jobId: v.id("designJobs"),
    status: v.union(v.literal("running"), v.literal("validating"), v.literal("exporting")),
    stage: v.string(),
    message: v.string(),
  },
  handler: async (ctx, a) => {
    requireWorker(a.secret);
    const job = await holdLease(ctx, a.jobId, a.workerId);
    if (job.status !== a.status && !canTransition(job.status, a.status as JobStatus)) {
      throw appError("INVALID_STATE", `cannot go from ${job.status} to ${a.status}`);
    }
    const now = Date.now();
    await ctx.db.patch(a.jobId, {
      status: a.status,
      stage: a.stage,
      progress: PROGRESS[a.stage] ?? job.progress,
      leaseExpiresAt: now + JOB_LEASE_MS,
      log: [...job.log, { at: now, stage: a.stage, message: a.message.slice(0, 500) }].slice(-100),
    });
    return { cancelRequested: job.cancelRequested };
  },
});

export const completeJob = mutation({
  args: {
    secret: v.string(),
    workerId: v.string(),
    jobId: v.id("designJobs"),
    engineVersion: v.string(),
    parameters: v.array(revisionParameter),
    commands: v.array(v.object({ command: v.string(), params: v.any() })),
    measured: v.object({
      volumeMm3: v.number(),
      bboxMin: v.array(v.number()),
      bboxMax: v.array(v.number()),
      bodyCount: v.number(),
    }),
    validation: v.object({ status: validationStatus, findings: v.array(finding) }),
    files: v.array(
      v.object({
        kind: v.union(v.literal("native"), v.literal("glb"), v.literal("step"), v.literal("stl")),
        storageKey: v.string(),
        bytes: v.number(),
        sha256: v.string(),
        mimeType: v.string(),
        fileName: v.string(),
      }),
    ),
  },
  handler: async (ctx, a) => {
    requireWorker(a.secret);
    const job = await holdLease(ctx, a.jobId, a.workerId);
    const project = await ctx.db.get(job.projectId);
    if (!project) throw appError("NOT_FOUND", "project was deleted");
    for (const f of a.files) {
      if (!f.storageKey.startsWith(`projects/${job.projectId}/jobs/${job._id}/`)) {
        throw appError("FORBIDDEN", "artifact key outside this job's folder");
      }
    }
    if (!a.files.some((f) => f.kind === "native"))
      throw appError("INVALID_INPUT", "no native design file");

    const now = Date.now();
    const doc = await ctx.db
      .query("designDocuments")
      .withIndex("by_project", (q) => q.eq("projectId", project._id))
      .first();
    const documentId =
      doc?._id ??
      (await ctx.db.insert("designDocuments", {
        projectId: project._id,
        documentType: "mechanical_part",
        engine: "solidcraft",
      }));
    const last = await ctx.db
      .query("designRevisions")
      .withIndex("by_project_number", (q) => q.eq("projectId", project._id))
      .order("desc")
      .first();
    const revisionId = await ctx.db.insert("designRevisions", {
      projectId: project._id,
      documentId,
      ...(job.parentRevisionId ? { parentRevisionId: job.parentRevisionId } : {}),
      number: (last?.number ?? 0) + 1,
      operation: job.parentRevisionId ? "modify" : "create",
      specificationId: job.specificationId,
      jobId: job._id,
      parameters: a.parameters,
      commands: a.commands,
      engineVersion: a.engineVersion,
      validationStatus: a.validation.status,
      measured: a.measured,
      createdBy: job.ownerId,
      createdAt: now,
    });
    for (const f of a.files) {
      await ctx.db.insert("artifacts", {
        projectId: project._id,
        ownerId: project.ownerId,
        revisionId,
        kind: f.kind,
        storageKey: f.storageKey,
        status: "ready",
        bytes: f.bytes,
        sha256: f.sha256,
        mimeType: f.mimeType,
        fileName: f.fileName,
        engineVersion: a.engineVersion,
        validationStatus: a.validation.status,
        createdAt: now,
      });
    }
    await ctx.db.insert("validationReports", {
      projectId: project._id,
      revisionId,
      validationType: "measurement",
      result: a.validation.status,
      errorCount: a.validation.findings.filter((f) => f.severity === "error").length,
      findings: a.validation.findings,
      executedAt: now,
    });
    await ctx.db.patch(documentId, { currentRevisionId: revisionId });
    await ctx.db.patch(job._id, {
      status: "completed",
      stage: "completed",
      progress: 1,
      revisionId,
      completedAt: now,
      log: [
        ...job.log,
        { at: now, stage: "completed", message: `revision saved (${a.validation.status})` },
      ],
    });
    await ctx.db.patch(project._id, {
      status: "ready",
      currentRevisionId: revisionId,
      updatedAt: now,
    });
    const rev = await ctx.db.get(revisionId);
    const size = a.measured.bboxMax.map((mx, i) => +(mx - (a.measured.bboxMin[i] ?? 0)).toFixed(3));
    await postSystemMessage(
      ctx,
      project._id,
      a.validation.status === "geometry_validated"
        ? `Revision ${rev?.number} built by the engine and measured: ${size.join(" × ")} mm, ${a.measured.volumeMm3.toFixed(1)} mm³. Dimensions match the specification (geometry validated, not engineering-reviewed).`
        : `Revision ${rev?.number} was built, but measurement does not match the specification. See the validation panel.`,
      { jobId: job._id },
    );
    return { revisionId };
  },
});

async function failInternal(
  ctx: MutationCtx,
  job: Doc<"designJobs">,
  error: { code: string; message: string },
  status: "failed" | "cancelled" = "failed",
): Promise<void> {
  const now = Date.now();
  await ctx.db.patch(job._id, {
    status,
    stage: status,
    completedAt: now,
    ...(status === "failed" ? { error } : {}),
    log: [
      ...job.log,
      { at: now, stage: status, message: `${error.code}: ${error.message}`.slice(0, 500) },
    ],
  });
  const project = await ctx.db.get(job.projectId);
  if (project) {
    await ctx.db.patch(project._id, {
      status: project.currentRevisionId ? "ready" : status === "failed" ? "failed" : "draft",
      updatedAt: now,
    });
    await postSystemMessage(
      ctx,
      project._id,
      status === "cancelled" ? "Build cancelled." : `The build failed: ${error.message}`,
      status === "failed" ? { jobId: job._id, error } : { jobId: job._id },
    );
  }
}

export const failJob = mutation({
  args: {
    secret: v.string(),
    workerId: v.string(),
    jobId: v.id("designJobs"),
    code: v.string(),
    message: v.string(),
    retryable: v.boolean(),
    cancelled: v.optional(v.boolean()),
  },
  handler: async (ctx, a) => {
    requireWorker(a.secret);
    const job = await holdLease(ctx, a.jobId, a.workerId);
    const error = { code: a.code.slice(0, 64), message: a.message.slice(0, 2000) };
    if (a.cancelled) return failInternal(ctx, job, error, "cancelled");
    if (a.retryable && job.attempt < job.maxAttempts) {
      const now = Date.now();
      await ctx.db.patch(job._id, {
        status: "queued",
        stage: "queued",
        progress: 0,
        log: [
          ...job.log,
          { at: now, stage: "retry", message: `${error.code}: ${error.message}`.slice(0, 500) },
        ],
      });
      return;
    }
    await failInternal(ctx, job, error);
  },
});

/** Only for the worker's health check: confirms the secret without touching jobs. */
export const ping = query({
  args: { secret: v.string() },
  handler: async (_ctx, { secret }) => {
    requireWorker(secret);
    return { ok: true };
  },
});
