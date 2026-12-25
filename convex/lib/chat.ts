import type { Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { internal } from "../_generated/api";
import { appError } from "../permissions";

export const MAX_MESSAGE_CHARS = 8000;

/**
 * Store the user's message plus a pending assistant reply, then hand the turn to the
 * agent action. The agent's answer replaces the pending reply (or marks it as an error).
 */
export async function postUserMessage(
  ctx: MutationCtx,
  args: {
    projectId: Id<"projects">;
    content: string;
    attachmentIds: Id<"artifacts">[];
    authorId?: Id<"users">;
  },
): Promise<{ messageId: Id<"messages">; replyId: Id<"messages"> }> {
  const content = args.content.trim();
  if (!content) throw appError("INVALID_INPUT", "the message is empty");
  if (content.length > MAX_MESSAGE_CHARS) {
    throw appError("INVALID_INPUT", `a message has at most ${MAX_MESSAGE_CHARS} characters`);
  }
  const conversation = await ctx.db
    .query("conversations")
    .withIndex("by_project", (q) => q.eq("projectId", args.projectId))
    .first();
  if (!conversation) throw appError("NOT_FOUND", "conversation not found");
  for (const id of args.attachmentIds) {
    const a = await ctx.db.get(id);
    if (!a || a.projectId !== args.projectId || a.kind !== "attachment" || a.status !== "ready") {
      throw appError("INVALID_INPUT", "an attachment is not ready or belongs to another project");
    }
  }
  const now = Date.now();
  const messageId = await ctx.db.insert("messages", {
    conversationId: conversation._id,
    projectId: args.projectId,
    role: "user",
    ...(args.authorId ? { authorId: args.authorId } : {}),
    content,
    status: "complete",
    attachmentIds: args.attachmentIds,
    createdAt: now,
  });
  const replyId = await ctx.db.insert("messages", {
    conversationId: conversation._id,
    projectId: args.projectId,
    role: "assistant",
    content: "",
    status: "pending",
    attachmentIds: [],
    createdAt: now + 1,
  });
  await ctx.db.patch(args.projectId, { updatedAt: now });
  await ctx.scheduler.runAfter(0, internal.agent.respond, { projectId: args.projectId, replyId });
  return { messageId, replyId };
}

export async function postSystemMessage(
  ctx: MutationCtx,
  projectId: Id<"projects">,
  content: string,
  extra: { jobId?: Id<"designJobs">; error?: { code: string; message: string } } = {},
): Promise<void> {
  const conversation = await ctx.db
    .query("conversations")
    .withIndex("by_project", (q) => q.eq("projectId", projectId))
    .first();
  if (!conversation) return;
  await ctx.db.insert("messages", {
    conversationId: conversation._id,
    projectId,
    role: "system",
    content,
    status: extra.error ? "error" : "complete",
    attachmentIds: [],
    ...(extra.jobId ? { jobId: extra.jobId } : {}),
    ...(extra.error ? { error: extra.error } : {}),
    createdAt: Date.now(),
  });
}
