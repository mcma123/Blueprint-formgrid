import { v } from "convex/values";
import { mutation, query } from "./_generated/server";
import { appError, requireProject, requireProjectChild } from "./permissions";
import { postSystemMessage } from "./lib/chat";

export const listForProject = query({
  args: { projectId: v.id("projects") },
  handler: async (ctx, { projectId }) => {
    await requireProject(ctx, projectId, "view");
    return await ctx.db
      .query("designJobs")
      .withIndex("by_project_created", (q) => q.eq("projectId", projectId))
      .order("desc")
      .take(50);
  },
});

export const get = query({
  args: { jobId: v.id("designJobs") },
  handler: async (ctx, { jobId }) => (await requireProjectChild(ctx, jobId, "view")).doc,
});

/**
 * Cancel: a queued job stops at once; a running job is flagged and the worker stops at its
 * next stage boundary (the engine call in flight is not interrupted mid-write).
 */
export const cancel = mutation({
  args: { jobId: v.id("designJobs") },
  handler: async (ctx, { jobId }) => {
    const { doc: job, project } = await requireProjectChild(ctx, jobId, "edit");
    const now = Date.now();
    if (job.status === "queued") {
      await ctx.db.patch(jobId, {
        status: "cancelled",
        stage: "cancelled",
        completedAt: now,
        log: [...job.log, { at: now, stage: "cancelled", message: "cancelled before it started" }],
      });
      await ctx.db.patch(project._id, {
        status: project.currentRevisionId ? "ready" : "draft",
        updatedAt: now,
      });
      await postSystemMessage(ctx, project._id, "Build cancelled before it started.", { jobId });
      return;
    }
    if (job.status === "running" || job.status === "validating" || job.status === "exporting") {
      await ctx.db.patch(jobId, { cancelRequested: true });
      return;
    }
    throw appError("INVALID_STATE", `a ${job.status} job cannot be cancelled`);
  },
});
