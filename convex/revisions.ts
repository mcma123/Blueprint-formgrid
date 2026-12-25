import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { mutation, query, type QueryCtx } from "./_generated/server";
import { appError, requireProject, requireProjectChild } from "./permissions";
import { audit } from "./lib/governance";
import { checkSpecification, enqueueBuild } from "./lib/build";
import { postSystemMessage } from "./lib/chat";
import { supersedeStaleProposals } from "./proposals";

/**
 * Revision management (§5.8): view, inspect what changed, compare, restore, duplicate.
 * Revisions are immutable; restore and duplicate create new records and never overwrite.
 */

const ACTIVE = ["queued", "running", "validating", "exporting"] as const;

export const listForProject = query({
  args: { projectId: v.id("projects") },
  handler: async (ctx, { projectId }) => {
    await requireProject(ctx, projectId, "view");
    const revs = await ctx.db
      .query("designRevisions")
      .withIndex("by_project_number", (q) => q.eq("projectId", projectId))
      .order("desc")
      .take(100);
    return revs.map((r) => ({
      _id: r._id,
      number: r.number,
      operation: r.operation,
      parentRevisionId: r.parentRevisionId,
      restoredFromRevisionId: r.restoredFromRevisionId,
      validationStatus: r.validationStatus,
      engineVersion: r.engineVersion,
      createdAt: r.createdAt,
      measured: r.measured,
      massG: r.inspection?.massG,
      change: r.change,
    }));
  },
});

async function artifactsOf(ctx: QueryCtx, revisionId: Id<"designRevisions">) {
  const artifacts = await ctx.db
    .query("artifacts")
    .withIndex("by_revision", (q) => q.eq("revisionId", revisionId))
    .collect();
  return artifacts.map((a) => ({
    _id: a._id,
    kind: a.kind,
    fileName: a.fileName,
    bytes: a.bytes ?? 0,
    sha256: a.sha256 ?? "",
    mimeType: a.mimeType,
    engineVersion: a.engineVersion,
    validationStatus: a.validationStatus,
    createdAt: a.createdAt,
  }));
}

/** A revision with everything the studio panels need. */
export const get = query({
  args: { revisionId: v.id("designRevisions") },
  handler: async (ctx, { revisionId }) => {
    const { doc: rev, project } = await requireProjectChild(ctx, revisionId, "view");
    const report = await ctx.db
      .query("validationReports")
      .withIndex("by_revision", (q) => q.eq("revisionId", revisionId))
      .first();
    const spec = await ctx.db.get(rev.specificationId);
    const parent = rev.parentRevisionId ? await ctx.db.get(rev.parentRevisionId) : null;
    const restoredFrom = rev.restoredFromRevisionId
      ? await ctx.db.get(rev.restoredFromRevisionId)
      : null;
    const job = await ctx.db.get(rev.jobId);
    const message = job?.messageId ? await ctx.db.get(job.messageId) : null;
    return {
      ...rev,
      isCurrent: project.currentRevisionId === rev._id,
      parentNumber: parent?.number ?? null,
      restoredFromNumber: restoredFrom?.number ?? null,
      /** Where the change came from: the agent's reply, the parameter form, or a restore. */
      origin: rev.operation === "restore" ? "restore" : message ? "agent" : "manual",
      agentSummary: message?.content ?? null,
      artifacts: await artifactsOf(ctx, revisionId),
      validation: report,
      specification: spec ? { _id: spec._id, source: spec.source, spec: spec.spec } : null,
    };
  },
});

/** Parameter, measurement and operation differences between two revisions of one project. */
export const compare = query({
  args: { a: v.id("designRevisions"), b: v.id("designRevisions") },
  handler: async (ctx, { a, b }) => {
    const ra = (await requireProjectChild(ctx, a, "view")).doc;
    const rb = (await requireProjectChild(ctx, b, "view")).doc;
    if (ra.projectId !== rb.projectId)
      throw appError("INVALID_INPUT", "revisions of different projects");
    const keys = [...new Set([...ra.parameters, ...rb.parameters].map((p) => p.key))];
    const val = (r: Doc<"designRevisions">, k: string) =>
      r.parameters.find((p) => p.key === k)?.valueMm ?? null;
    const size = (r: Doc<"designRevisions">) =>
      r.measured.bboxMax.map((mx, i) => +(mx - (r.measured.bboxMin[i] ?? 0)).toFixed(6));
    return {
      a: { _id: ra._id, number: ra.number, operation: ra.operation },
      b: { _id: rb._id, number: rb.number, operation: rb.operation },
      parameters: keys.map((k) => {
        const x = val(ra, k);
        const y = val(rb, k);
        return { key: k, a: x, b: y, changed: x !== y };
      }),
      measured: {
        sizeA: size(ra),
        sizeB: size(rb),
        volumeA: ra.measured.volumeMm3,
        volumeB: rb.measured.volumeMm3,
        massA: ra.inspection?.massG ?? null,
        massB: rb.inspection?.massG ?? null,
      },
      validation: { a: ra.validationStatus, b: rb.validationStatus },
      operationsA: ra.operations ?? ra.commands,
      operationsB: rb.operations ?? rb.commands,
    };
  },
});

/**
 * Restore (§5.8): a NEW revision that reinstates an earlier one's validated state and files.
 * Files are immutable objects, so the restored revision references the same bytes (same
 * checksums); its history records which revision it restored.
 */
export const restore = mutation({
  args: { revisionId: v.id("designRevisions") },
  handler: async (ctx, { revisionId }) => {
    const { doc: src, project } = await requireProjectChild(ctx, revisionId, "edit");
    if (project.currentRevisionId === src._id) {
      throw appError("INVALID_STATE", `revision ${src.number} is already the current revision`);
    }
    if (src.validationStatus === "validation_failed") {
      throw appError(
        "INVALID_STATE",
        `revision ${src.number} failed validation and cannot be restored`,
      );
    }
    const jobs = await ctx.db
      .query("designJobs")
      .withIndex("by_project_created", (q) => q.eq("projectId", project._id))
      .order("desc")
      .take(20);
    if (jobs.some((j) => (ACTIVE as readonly string[]).includes(j.status))) {
      throw appError(
        "INVALID_STATE",
        "a build is running; wait for it or cancel it before restoring",
      );
    }
    const last = await ctx.db
      .query("designRevisions")
      .withIndex("by_project_number", (q) => q.eq("projectId", project._id))
      .order("desc")
      .first();
    const number = Math.max(project.revisionCounter ?? 0, last?.number ?? 0) + 1;
    const now = Date.now();
    const {
      _id: _srcId,
      _creationTime: _ct,
      number: _n,
      operation: _op,
      parentRevisionId: _p,
      restoredFromRevisionId: _r,
      change: _c,
      createdAt: _at,
      createdBy: _by,
      ...state
    } = src;
    const user = (await requireProject(ctx, project._id, "edit")).user;
    const newId = await ctx.db.insert("designRevisions", {
      ...state,
      number,
      operation: "restore",
      ...(project.currentRevisionId ? { parentRevisionId: project.currentRevisionId } : {}),
      restoredFromRevisionId: src._id,
      createdBy: user._id,
      createdAt: now,
    });
    for (const a of await ctx.db
      .query("artifacts")
      .withIndex("by_revision", (q) => q.eq("revisionId", src._id))
      .collect()) {
      const { _id, _creationTime, revisionId: _rid, ...rest } = a;
      await ctx.db.insert("artifacts", { ...rest, revisionId: newId, createdAt: now });
    }
    for (const row of await ctx.db
      .query("components")
      .withIndex("by_revision", (q) => q.eq("revisionId", src._id))
      .collect()) {
      const { _id, _creationTime, revisionId: _rid, ...rest } = row;
      await ctx.db.insert("components", { ...rest, revisionId: newId });
    }
    for (const row of await ctx.db
      .query("relationships")
      .withIndex("by_revision", (q) => q.eq("revisionId", src._id))
      .collect()) {
      const { _id, _creationTime, revisionId: _rid, ...rest } = row;
      await ctx.db.insert("relationships", { ...rest, revisionId: newId });
    }
    const report = await ctx.db
      .query("validationReports")
      .withIndex("by_revision", (q) => q.eq("revisionId", src._id))
      .first();
    if (report) {
      const { _id, _creationTime, revisionId: _rid, explanation: _e, ...rest } = report;
      await ctx.db.insert("validationReports", { ...rest, revisionId: newId });
    }
    await ctx.db.patch(src.documentId, { currentRevisionId: newId });
    await supersedeStaleProposals(ctx, project._id, newId);
    await ctx.db.patch(project._id, {
      currentRevisionId: newId,
      revisionCounter: number,
      status: "ready",
      updatedAt: now,
    });
    await postSystemMessage(
      ctx,
      project._id,
      `Revision ${number} restores revision ${src.number}: same native design, exports, drawing and validation result (${src.validationStatus.replace(/_/g, " ")}). Later revisions stay in the history.`,
    );
    await audit(ctx, {
      projectId: project._id,
      actorId: user._id,
      action: "revision.restore",
      detail: `revision ${src.number} restored as ${number}`,
    });
    return { revisionId: newId, number };
  },
});

/**
 * Duplicate a revision into a new project. The engine rebuilds it from that revision's
 * specification, so the copy is re-measured and re-validated rather than trusted.
 */
export const duplicateToProject = mutation({
  args: { revisionId: v.id("designRevisions") },
  handler: async (ctx, { revisionId }) => {
    const { doc: rev, project, user } = await requireProjectChild(ctx, revisionId, "edit");
    const spec = await ctx.db.get(rev.specificationId);
    const check = spec ? checkSpecification(spec.spec) : null;
    if (!check?.ok)
      throw appError("INVALID_STATE", "this revision's specification is not buildable");
    const now = Date.now();
    const copyId = await ctx.db.insert("projects", {
      ownerId: user._id,
      name: `${project.name} (rev ${rev.number} copy)`.slice(0, 120),
      ...(project.description ? { description: project.description } : {}),
      category: project.category,
      status: "draft",
      archived: false,
      updatedAt: now,
    });
    await ctx.db.insert("conversations", { projectId: copyId, ownerId: user._id });
    const copy = await ctx.db.get(copyId);
    await enqueueBuild(ctx, {
      project: copy!,
      spec: check.spec,
      source: "manual",
      requestedBy: user._id,
    });
    return copyId;
  },
});
