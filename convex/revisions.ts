import { v } from "convex/values";
import { query } from "./_generated/server";
import { requireProject, requireProjectChild } from "./permissions";

export const listForProject = query({
  args: { projectId: v.id("projects") },
  handler: async (ctx, { projectId }) => {
    await requireProject(ctx, projectId);
    const revs = await ctx.db
      .query("designRevisions")
      .withIndex("by_project_number", (q) => q.eq("projectId", projectId))
      .order("desc")
      .take(100);
    return revs.map((r) => ({
      _id: r._id,
      number: r.number,
      operation: r.operation,
      validationStatus: r.validationStatus,
      engineVersion: r.engineVersion,
      createdAt: r.createdAt,
      measured: r.measured,
    }));
  },
});

/** A revision with everything the studio panels need. */
export const get = query({
  args: { revisionId: v.id("designRevisions") },
  handler: async (ctx, { revisionId }) => {
    const { doc: rev } = await requireProjectChild(ctx, revisionId);
    const artifacts = await ctx.db
      .query("artifacts")
      .withIndex("by_revision", (q) => q.eq("revisionId", revisionId))
      .collect();
    const report = await ctx.db
      .query("validationReports")
      .withIndex("by_revision", (q) => q.eq("revisionId", revisionId))
      .first();
    const spec = await ctx.db.get(rev.specificationId);
    return {
      ...rev,
      artifacts: artifacts.map((a) => ({
        _id: a._id,
        kind: a.kind,
        fileName: a.fileName,
        bytes: a.bytes ?? 0,
        sha256: a.sha256 ?? "",
        mimeType: a.mimeType,
        engineVersion: a.engineVersion,
        createdAt: a.createdAt,
      })),
      validation: report,
      specification: spec ? { _id: spec._id, source: spec.source, spec: spec.spec } : null,
    };
  },
});
