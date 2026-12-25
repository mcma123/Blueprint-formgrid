import { v } from "convex/values";
import type { DesignSpecification } from "@formgrid/design-schema";
import type { Doc, Id } from "./_generated/dataModel";
import { mutation, query, type MutationCtx } from "./_generated/server";
import { appError, requireProject, requireProjectChild } from "./permissions";
import { checkSpecification, enqueueBuild, planBuild } from "./lib/build";

/**
 * Pending proposed changes (§5.3, §12): a specification the agent derived from the user's
 * request is shown as a parameter diff against the current revision and only reaches the
 * engine when the user applies it. A proposal whose base is no longer current is stale.
 */

export const listPending = query({
  args: { projectId: v.id("projects") },
  handler: async (ctx, { projectId }) => {
    await requireProject(ctx, projectId, "view");
    return ctx.db
      .query("proposedChanges")
      .withIndex("by_project_status", (q) => q.eq("projectId", projectId).eq("status", "pending"))
      .collect();
  },
});

export const get = query({
  args: { proposalId: v.id("proposedChanges") },
  handler: async (ctx, { proposalId }) => {
    const { doc, project } = await requireProjectChild(ctx, proposalId, "view");
    const base = await ctx.db.get(doc.baseRevisionId);
    return {
      ...doc,
      baseNumber: base?.number ?? null,
      stale: doc.status === "pending" && project.currentRevisionId !== doc.baseRevisionId,
    };
  },
});

/**
 * A new current revision makes pending proposals against older revisions stale: mark them
 * superseded so they can no longer be applied (called wherever the current revision moves).
 */
export async function supersedeStaleProposals(
  ctx: MutationCtx,
  projectId: Id<"projects">,
  currentRevisionId: Id<"designRevisions">,
): Promise<void> {
  for (const p of await ctx.db
    .query("proposedChanges")
    .withIndex("by_project_status", (q) => q.eq("projectId", projectId).eq("status", "pending"))
    .collect()) {
    if (p.baseRevisionId !== currentRevisionId) {
      await ctx.db.patch(p._id, { status: "superseded", decidedAt: Date.now() });
    }
  }
}

/** Create a proposal against the current revision; older pending ones are superseded. */
export async function createProposal(
  ctx: MutationCtx,
  args: {
    project: Doc<"projects">;
    spec: DesignSpecification;
    summary: string;
    source: "agent" | "manual";
    messageId?: Id<"messages">;
  },
): Promise<Id<"proposedChanges">> {
  const base = args.project.currentRevisionId;
  if (!base) throw appError("INVALID_STATE", "there is no revision to change yet");
  const plan = await planBuild(ctx, args.project, args.spec);
  if (plan.kind === "create") throw appError("INVALID_STATE", "there is no revision to change yet");
  const change = plan.change ?? {
    typeChanged: true,
    fromType: "?",
    toType: args.spec.components[0]?.type ?? "?",
    changes: [],
    addedGroups: [],
    removedGroups: [],
    materialChanged: false,
  };
  for (const old of await ctx.db
    .query("proposedChanges")
    .withIndex("by_project_status", (q) =>
      q.eq("projectId", args.project._id).eq("status", "pending"),
    )
    .collect()) {
    await ctx.db.patch(old._id, { status: "superseded", decidedAt: Date.now() });
  }
  return ctx.db.insert("proposedChanges", {
    projectId: args.project._id,
    baseRevisionId: base,
    spec: args.spec,
    change,
    summary: args.summary.slice(0, 2000),
    source: args.source,
    ...(args.messageId ? { messageId: args.messageId } : {}),
    status: "pending",
    createdAt: Date.now(),
  });
}

export const apply = mutation({
  args: { proposalId: v.id("proposedChanges") },
  handler: async (ctx, { proposalId }) => {
    const { doc: p, project, user } = await requireProjectChild(ctx, proposalId, "edit");
    if (p.status !== "pending") throw appError("INVALID_STATE", `this proposal was ${p.status}`);
    if (project.currentRevisionId !== p.baseRevisionId) {
      // (Marked superseded when the newer revision became current; a throw rolls back writes.)
      throw appError(
        "INVALID_STATE",
        "the design changed since this was proposed; ask again so the change is based on the current revision",
      );
    }
    // Re-validated here: the stored spec is never trusted on its own (§12 step 8).
    const check = checkSpecification(p.spec);
    if (!check.ok) throw appError("INVALID_INPUT", check.issues.join("; "));
    const r = await enqueueBuild(ctx, {
      project,
      spec: check.spec,
      source: p.source,
      requestedBy: user._id,
      ...(p.messageId ? { messageId: p.messageId } : {}),
    });
    await ctx.db.patch(p._id, { status: "applied", jobId: r.jobId, decidedAt: Date.now() });
    if (p.messageId)
      await ctx.db.patch(p.messageId, { jobId: r.jobId, specificationId: r.specificationId });
    return r;
  },
});

export const discard = mutation({
  args: { proposalId: v.id("proposedChanges") },
  handler: async (ctx, { proposalId }) => {
    const { doc: p } = await requireProjectChild(ctx, proposalId, "edit");
    if (p.status !== "pending") throw appError("INVALID_STATE", `this proposal was ${p.status}`);
    await ctx.db.patch(p._id, { status: "discarded", decidedAt: Date.now() });
  },
});
