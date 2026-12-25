import { v } from "convex/values";
import { mutation, query } from "./_generated/server";
import { appError, requireProject, requireProjectChild } from "./permissions";
import { audit, usernameOf } from "./lib/governance";

/**
 * Review and approval (5.3). A review is a record of a real signed-in person's decision on one
 * revision, with their role and the time. It never changes the revision's validation status
 * and never makes a design "certified": an approval says only that this reviewer approved it.
 * Professional credentials are self-declared and shown as such; FORMGRID does not verify them.
 */
export const submit = mutation({
  args: {
    revisionId: v.id("designRevisions"),
    decision: v.union(v.literal("approved"), v.literal("changes_requested"), v.literal("comment")),
    comment: v.string(),
    professional: v.optional(
      v.object({
        discipline: v.string(),
        registrationBody: v.string(),
        registrationNumber: v.string(),
      }),
    ),
  },
  handler: async (ctx, args) => {
    const {
      user,
      project,
      doc: rev,
      role,
    } = await requireProjectChild(ctx, args.revisionId, "review");
    const comment = args.comment.trim();
    if (comment.length > 4000)
      throw appError("INVALID_INPUT", "a review comment has at most 4000 characters");
    if (args.decision !== "approved" && !comment)
      throw appError("INVALID_INPUT", "say what should change (or what the comment is)");
    if (args.decision === "approved" && rev.validationStatus === "validation_failed")
      throw appError("INVALID_STATE", "a revision that failed validation cannot be approved");
    const pro = args.professional;
    if (pro) {
      for (const [k, val] of Object.entries(pro))
        if (!val.trim() || val.length > 120)
          throw appError("INVALID_INPUT", `the professional ${k} needs 1 to 120 characters`);
    }
    const reviewerName = await usernameOf(ctx, user._id);
    const id = await ctx.db.insert("reviews", {
      projectId: project._id,
      revisionId: rev._id,
      revisionNumber: rev.number,
      reviewerId: user._id,
      reviewerName,
      reviewerRole: role,
      decision: args.decision,
      comment,
      validationStatusAtReview: rev.validationStatus,
      ...(pro
        ? {
            professional: {
              discipline: pro.discipline.trim(),
              registrationBody: pro.registrationBody.trim(),
              registrationNumber: pro.registrationNumber.trim(),
            },
          }
        : {}),
      createdAt: Date.now(),
    });
    await audit(ctx, {
      projectId: project._id,
      actorId: user._id,
      action: `review.${args.decision}`,
      detail: `revision ${rev.number}${pro ? ` (declared ${pro.discipline.trim()}, ${pro.registrationBody.trim()})` : ""}`,
    });
    return id;
  },
});

export const forRevision = query({
  args: { revisionId: v.id("designRevisions") },
  handler: async (ctx, { revisionId }) => {
    const { role } = await requireProjectChild(ctx, revisionId, "view");
    const rows = await ctx.db
      .query("reviews")
      .withIndex("by_revision", (q) => q.eq("revisionId", revisionId))
      .order("desc")
      .collect();
    // Latest decision per reviewer counts for the summary; every record stays visible.
    const latest = new Map<string, (typeof rows)[number]>();
    for (const r of rows)
      if (r.decision !== "comment" && !latest.has(r.reviewerId)) latest.set(r.reviewerId, r);
    const decided = [...latest.values()];
    return {
      canReview: role === "owner" || role === "reviewer",
      reviews: rows,
      summary: {
        approvals: decided
          .filter((r) => r.decision === "approved")
          .map((r) => ({
            reviewer: r.reviewerName,
            at: r.createdAt,
            professional: r.professional ?? null,
          })),
        changesRequested: decided.filter((r) => r.decision === "changes_requested").length,
      },
    };
  },
});

export const forProject = query({
  args: { projectId: v.id("projects") },
  handler: async (ctx, { projectId }) => {
    await requireProject(ctx, projectId, "view");
    return ctx.db
      .query("reviews")
      .withIndex("by_project", (q) => q.eq("projectId", projectId))
      .order("desc")
      .take(200);
  },
});
