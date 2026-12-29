import { v } from "convex/values";
import { canTransition, isTerminal, JOB_LEASE_MS, type JobStatus } from "@formgrid/shared";
import type { Doc, Id } from "./_generated/dataModel";
import { mutation, query, type MutationCtx } from "./_generated/server";
import { appError, requireWorker } from "./permissions";
import { meter } from "./lib/governance";
import { recordError } from "./lib/errors";
import {
  artifactKind,
  bodyInspection,
  assemblySummary,
  buildingSummary,
  designEngine,
  featureRef,
  finding,
  operationRecord,
  revisionParameter,
  validationStatus,
} from "./schema";
import { postSystemMessage } from "./lib/chat";
import { maybeScheduleRepair, maybeScheduleReview } from "./lib/repair";
import { supersedeStaleProposals } from "./proposals";

/**
 * Worker-facing API (ADR-004 local runner; the same calls back a Windmill script).
 * Authenticated with WORKER_SECRET, which only the worker processes hold. Workers never
 * get user tokens and cannot read anything but the job they hold a lease on.
 */

const PROGRESS: Record<string, number> = {
  translating: 0.1,
  modelling: 0.3,
  validating: 0.5,
  drawing: 0.6,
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
  args: {
    secret: v.string(),
    workerId: v.string(),
    /** Engines this worker runs; a CAD worker never takes a BIM job and vice versa. */
    engines: v.optional(v.array(designEngine)),
  },
  handler: async (ctx, { secret, workerId, engines: wanted }) => {
    const engines = wanted && wanted.length ? wanted : (["solidcraft"] as const);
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
        .filter((q) => q.or(...engines.map((e) => q.eq(q.field("engine"), e))))
        .first();
      if (!job) return null;
      if (job.attempt >= job.maxAttempts) {
        await failInternal(ctx, job, {
          code: "ATTEMPTS_EXHAUSTED",
          message: `gave up after ${job.attempt} attempts`,
        });
        continue;
      }
      const project = await ctx.db.get(job.projectId);
      if (!project) {
        await failInternal(ctx, job, { code: "NOT_FOUND", message: "the project was deleted" });
        continue;
      }
      // Reserve the revision number once, so the drawing's title block and the history agree.
      let revisionNumber = job.revisionNumber;
      if (revisionNumber === undefined) {
        const last = await ctx.db
          .query("designRevisions")
          .withIndex("by_project_number", (q) => q.eq("projectId", project._id))
          .order("desc")
          .first();
        revisionNumber = Math.max(project.revisionCounter ?? 0, last?.number ?? 0) + 1;
        await ctx.db.patch(project._id, { revisionCounter: revisionNumber });
      }
      let parent = null;
      if (job.type === "cad_modify" && job.parentRevisionId) {
        const rev = await ctx.db.get(job.parentRevisionId);
        const native = rev
          ? (
              await ctx.db
                .query("artifacts")
                .withIndex("by_revision", (q) => q.eq("revisionId", rev._id))
                .collect()
            ).find((a) => a.kind === "native" && a.status === "ready")
          : undefined;
        const parentSpec = rev ? await ctx.db.get(rev.specificationId) : null;
        if (!rev || !native || !parentSpec) {
          await failInternal(ctx, job, {
            code: "PARENT_UNAVAILABLE",
            message: "the parent revision's native design file is missing",
          });
          continue;
        }
        parent = {
          revisionId: rev._id,
          number: rev.number,
          nativeKey: native.storageKey,
          spec: parentSpec.spec,
          features: rev.features ?? null,
        };
      }
      await ctx.db.patch(job._id, {
        revisionNumber,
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
        type: job.type,
        attempt: job.attempt + 1,
        spec: spec?.spec ?? null,
        meshQuality: job.meshQuality ?? "standard",
        revisionNumber,
        projectName: project.name,
        parent,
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
    commands: v.array(operationRecord),
    operations: v.array(operationRecord),
    features: v.array(featureRef),
    inspection: v.optional(bodyInspection),
    assembly: v.optional(assemblySummary),
    measured: v.object({
      volumeMm3: v.number(),
      bboxMin: v.array(v.number()),
      bboxMax: v.array(v.number()),
      bodyCount: v.number(),
    }),
    validation: v.object({ status: validationStatus, findings: v.array(finding) }),
    files: v.array(
      v.object({
        kind: artifactKind,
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
    if (!a.files.some((f) => f.kind === "native"))
      throw appError("INVALID_INPUT", "no native design file");
    const { project, revisionId, number, operation, failed } = await saveRevision(ctx, job, {
      ...a,
      documentType: "mechanical_part",
      engine: "solidcraft",
    });
    const size = a.measured.bboxMax.map((mx, i) => +(mx - (a.measured.bboxMin[i] ?? 0)).toFixed(3));
    const verb =
      operation === "modify" ? "modified in place" : operation === "rebuild" ? "rebuilt" : "built";
    const mass =
      a.inspection?.massG !== undefined
        ? `, ${a.inspection.massG.toFixed(1)} g (${a.inspection.material})`
        : "";
    const errors = a.validation.findings.filter((f) => f.severity === "error");
    const warnings = a.validation.findings.filter((f) => f.severity === "warning");
    await postSystemMessage(
      ctx,
      project._id,
      failed
        ? `Revision ${number} was ${verb}, but validation failed: ${errors
            .map((f) => f.message)
            .join("; ")
            .slice(
              0,
              600,
            )}. It was NOT made current${project.currentRevisionId ? "; the previous revision stays live" : ""}.`
        : a.validation.status === "requires_engineering_review"
          ? `Revision ${number} ${verb} and measured: ${size.join(" × ")} mm, ${a.measured.volumeMm3.toFixed(1)} mm³${mass}. Some checks need engineering review: ${warnings
              .map((f) => f.message)
              .join("; ")
              .slice(0, 600)}`
          : `Revision ${number} ${verb} and measured: ${size.join(" × ")} mm, ${a.measured.volumeMm3.toFixed(1)} mm³${mass}. Every deterministic check passed (geometry validated, not engineering-reviewed).`,
      { jobId: job._id },
    );
    if (failed) await maybeScheduleRepair(ctx, job, "VALIDATION_FAILED");
    else await maybeScheduleReview(ctx, job);
    return { revisionId };
  },
});

/**
 * A finished IfcOpenShell build (Phase 3). The IFC is the native, authoritative file; the GLB,
 * plans, elevations and section were derived from it by the worker, and every number in
 * `building` was measured from the written IFC.
 */
export const completeBimJob = mutation({
  args: {
    secret: v.string(),
    workerId: v.string(),
    jobId: v.id("designJobs"),
    engineVersion: v.string(),
    parameters: v.array(revisionParameter),
    operations: v.array(operationRecord),
    measured: v.object({
      volumeMm3: v.number(),
      bboxMin: v.array(v.number()),
      bboxMax: v.array(v.number()),
      bodyCount: v.number(),
    }),
    building: buildingSummary,
    validation: v.object({ status: validationStatus, findings: v.array(finding) }),
    files: v.array(
      v.object({
        kind: artifactKind,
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
    if (job.engine !== "ifcopenshell") throw appError("INVALID_STATE", "not a BIM job");
    if (!a.files.some((f) => f.kind === "ifc")) throw appError("INVALID_INPUT", "no IFC file");
    const { project, revisionId, number, operation, failed } = await saveRevision(ctx, job, {
      ...a,
      // The IFC is regenerated from the spec each time: what ran is also the full recipe.
      commands: a.operations,
      documentType: "building",
      engine: "ifcopenshell",
    });
    const b = a.building;
    const verb = operation === "rebuild" ? "rebuilt" : "built";
    const extent = a.measured.bboxMax.map((mx, i) =>
      ((mx - (a.measured.bboxMin[i] ?? 0)) / 1000).toFixed(2),
    );
    const parts = b.elements
      .filter((el) => el.ifcClass !== "IfcDoor" && el.ifcClass !== "IfcWindow")
      .slice(0, 12)
      .map((el) => `${el.name} ${el.volumeM3.toFixed(2)} m³`);
    const facts = `overall ${extent.join(" × ")} m (W × D × H), ${b.spaces.length} rooms, net floor area ${b.netFloorAreaM2.toFixed(2)} m², ${b.counts.IfcWall ?? 0} walls, ${b.counts.IfcDoor ?? 0} doors, ${b.counts.IfcWindow ?? 0} windows; elements: ${parts.join("; ") || "none"}`;
    const errors = a.validation.findings.filter((f) => f.severity === "error");
    const warnings = a.validation.findings.filter((f) => f.severity === "warning");
    await postSystemMessage(
      ctx,
      project._id,
      failed
        ? `Revision ${number} was ${verb} as IFC, but validation failed: ${errors
            .map((f) => f.message)
            .join("; ")
            .slice(
              0,
              600,
            )}. It was NOT made current${project.currentRevisionId ? "; the previous revision stays live" : ""}.`
        : a.validation.status === "requires_engineering_review"
          ? `Revision ${number} ${verb} as IFC (${a.engineVersion}): ${facts}. Some checks need engineering review: ${warnings
              .map((f) => f.message)
              .join("; ")
              .slice(0, 600)}`
          : `Revision ${number} ${verb} as IFC (${a.engineVersion}): ${facts}. Every deterministic check passed (geometry validated, not engineering-reviewed).`,
      { jobId: job._id },
    );
    if (failed) await maybeScheduleRepair(ctx, job, "VALIDATION_FAILED");
    else await maybeScheduleReview(ctx, job);
    return { revisionId };
  },
});

/** Inputs a worker reports for a finished build (CAD or BIM). */
interface SavedRevisionInput {
  engineVersion: string;
  parameters: Doc<"designRevisions">["parameters"];
  commands: Doc<"designRevisions">["commands"];
  operations: NonNullable<Doc<"designRevisions">["operations"]>;
  features?: Doc<"designRevisions">["features"];
  inspection?: Doc<"designRevisions">["inspection"];
  building?: Doc<"designRevisions">["building"];
  assembly?: Doc<"designRevisions">["assembly"];
  measured: Doc<"designRevisions">["measured"];
  validation: {
    status: Doc<"designRevisions">["validationStatus"];
    findings: Doc<"validationReports">["findings"];
  };
  files: {
    kind: Doc<"artifacts">["kind"];
    storageKey: string;
    bytes: number;
    sha256: string;
    mimeType: string;
    fileName: string;
  }[];
  documentType: Doc<"designDocuments">["documentType"];
  engine: Doc<"designDocuments">["engine"];
}

/**
 * Store a finished job as a revision with its artifacts and validation report. Rollback (§12):
 * a revision that failed validation is kept for inspection but never becomes current.
 */
async function saveRevision(ctx: MutationCtx, job: Doc<"designJobs">, a: SavedRevisionInput) {
  const project = await ctx.db.get(job.projectId);
  if (!project) throw appError("NOT_FOUND", "project was deleted");
  for (const f of a.files) {
    if (!f.storageKey.startsWith(`projects/${job.projectId}/jobs/${job._id}/`)) {
      throw appError("FORBIDDEN", "artifact key outside this job's folder");
    }
    if (f.kind === "attachment") throw appError("INVALID_INPUT", "a job cannot produce uploads");
  }

  const now = Date.now();
  const doc = await ctx.db
    .query("designDocuments")
    .withIndex("by_project", (q) => q.eq("projectId", project._id))
    .first();
  const documentId =
    doc?._id ??
    (await ctx.db.insert("designDocuments", {
      projectId: project._id,
      documentType: a.documentType,
      engine: a.engine,
    }));
  let number = job.revisionNumber;
  if (number === undefined) {
    const last = await ctx.db
      .query("designRevisions")
      .withIndex("by_project_number", (q) => q.eq("projectId", project._id))
      .order("desc")
      .first();
    number = (last?.number ?? 0) + 1;
  }
  const operation: "create" | "modify" | "rebuild" =
    job.type === "cad_modify" ? "modify" : job.parentRevisionId ? "rebuild" : "create";
  const revisionId = await ctx.db.insert("designRevisions", {
    projectId: project._id,
    documentId,
    ...(job.parentRevisionId ? { parentRevisionId: job.parentRevisionId } : {}),
    number,
    operation,
    specificationId: job.specificationId,
    jobId: job._id,
    parameters: a.parameters,
    commands: a.commands,
    operations: a.operations,
    ...(a.features ? { features: a.features } : {}),
    ...(a.inspection ? { inspection: a.inspection } : {}),
    ...(a.building ? { building: a.building } : {}),
    ...(a.assembly ? { assembly: a.assembly } : {}),
    ...(job.change ? { change: job.change } : {}),
    engineVersion: a.engineVersion,
    validationStatus: a.validation.status,
    measured: a.measured,
    createdBy: job.ownerId,
    createdAt: now,
  });
  await recordComponents(ctx, project._id, revisionId, job.specificationId, a);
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
    validationType: "design",
    result: a.validation.status,
    errorCount: a.validation.findings.filter((f) => f.severity === "error").length,
    findings: a.validation.findings,
    executedAt: now,
  });
  // Rollback (§12): a revision that failed validation is kept for inspection but never
  // becomes current; the last good revision stays live.
  const failed = a.validation.status === "validation_failed";
  if (!failed) {
    await ctx.db.patch(documentId, { currentRevisionId: revisionId });
    await supersedeStaleProposals(ctx, project._id, revisionId);
  }
  // Metering (5.4.2): engine time and stored bytes, to whoever asked for the job.
  const payer = job.requestedBy ?? job.ownerId;
  if (job.startedAt)
    await meter(ctx, payer, "compute_ms", {
      projectId: project._id,
      amount: now - job.startedAt,
      limit: false,
    });
  const stored = a.files.reduce((s, f) => s + f.bytes, 0);
  if (stored)
    await meter(ctx, payer, "storage_bytes", {
      projectId: project._id,
      amount: stored,
      limit: false,
    });
  await ctx.db.patch(job._id, {
    status: "completed",
    stage: "completed",
    progress: 1,
    revisionId,
    completedAt: now,
    log: [
      ...job.log,
      {
        at: now,
        stage: "completed",
        message: `revision ${number} saved (${a.validation.status})${failed ? "; not made current" : ""}`,
      },
    ],
  });
  await ctx.db.patch(project._id, {
    status: failed ? (project.currentRevisionId ? "ready" : "failed") : "ready",
    ...(failed ? {} : { currentRevisionId: revisionId }),
    updatedAt: now,
  });
  return { project, revisionId, number, operation, failed };
}

/** Components and relationships of a revision (4.3.2), for the BOM, impact analysis and graph. */
async function recordComponents(
  ctx: MutationCtx,
  projectId: Id<"projects">,
  revisionId: Id<"designRevisions">,
  specificationId: Id<"designSpecifications">,
  a: SavedRevisionInput,
): Promise<void> {
  const specDoc = await ctx.db.get(specificationId);
  const spec = (specDoc?.spec ?? {}) as {
    components?: { id: string; type: string; name?: string; quantity?: number }[];
    relationships?: { type: string; source: string; target: string }[];
  };
  const rows: {
    componentId: string;
    name: string;
    type: string;
    quantity: number;
    material?: string;
    properties: unknown;
  }[] = [];
  const rels: { source: string; target: string; type: string }[] = [];
  if (a.building) {
    for (const e of a.building.elements) {
      rows.push({
        componentId: e.globalId,
        name: e.name,
        type: e.ifcClass,
        quantity: 1,
        ...(e.material ? { material: e.material } : {}),
        properties: { storey: e.storey, volumeM3: e.volumeM3, specId: e.specId ?? null },
      });
      rels.push({ source: `storey:${e.storey}`, target: e.globalId, type: "contains" });
    }
  } else if (a.assembly) {
    for (const p of a.assembly.parts)
      rows.push({
        componentId: p.id,
        name: p.name,
        type: spec.components?.find((c) => c.id === p.id)?.type ?? "part",
        quantity: p.quantity,
        ...(p.material ? { material: p.material } : {}),
        properties: {
          bboxMin: p.bboxMin,
          bboxMax: p.bboxMax,
          volumeMm3: p.volumeMm3,
          massG: p.massG ?? null,
        },
      });
  } else {
    for (const c of spec.components ?? [])
      rows.push({
        componentId: c.id,
        name: c.name ?? c.id,
        type: c.type,
        quantity: c.quantity ?? 1,
        ...(a.inspection?.material ? { material: a.inspection.material } : {}),
        properties: {
          bboxMin: a.measured.bboxMin,
          bboxMax: a.measured.bboxMax,
          volumeMm3: a.measured.volumeMm3,
          massG: a.inspection?.massG ?? null,
        },
      });
  }
  for (const r of spec.relationships ?? [])
    rels.push({ source: r.source, target: r.target, type: r.type });
  for (const r of rows) await ctx.db.insert("components", { projectId, revisionId, ...r });
  for (const r of rels) await ctx.db.insert("relationships", { projectId, revisionId, ...r });
}

async function failInternal(
  ctx: MutationCtx,
  job: Doc<"designJobs">,
  error: { code: string; message: string },
  status: "failed" | "cancelled" = "failed",
): Promise<void> {
  const now = Date.now();
  if (status === "failed") await recordError(ctx, `worker:${job.engine}`, error, job._id);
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
      status === "cancelled"
        ? "Build cancelled. Nothing changed."
        : `The ${job.type === "cad_modify" ? "modification" : "build"} failed and nothing changed${project.currentRevisionId ? "; the current revision stays live" : ""}: ${error.message}`,
      status === "failed" ? { jobId: job._id, error } : { jobId: job._id },
    );
    if (status === "failed") await maybeScheduleRepair(ctx, job, error.code);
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
