import { v } from "convex/values";
import { mutation, query } from "./_generated/server";
import { requireProject } from "./permissions";
import { postUserMessage } from "./lib/chat";

export const list = query({
  args: { projectId: v.id("projects") },
  handler: async (ctx, { projectId }) => {
    await requireProject(ctx, projectId);
    const conversation = await ctx.db
      .query("conversations")
      .withIndex("by_project", (q) => q.eq("projectId", projectId))
      .first();
    if (!conversation) return [];
    const msgs = await ctx.db
      .query("messages")
      .withIndex("by_conversation", (q) => q.eq("conversationId", conversation._id))
      .order("asc")
      .take(500);
    return Promise.all(
      msgs.map(async (m) => ({
        ...m,
        attachments: await Promise.all(
          m.attachmentIds.map(async (id) => {
            const a = await ctx.db.get(id);
            return a
              ? { _id: a._id, fileName: a.fileName, mimeType: a.mimeType, bytes: a.bytes ?? 0 }
              : null;
          }),
        ),
      })),
    );
  },
});

export const send = mutation({
  args: {
    projectId: v.id("projects"),
    content: v.string(),
    attachmentIds: v.array(v.id("artifacts")),
  },
  handler: async (ctx, args) => {
    await requireProject(ctx, args.projectId);
    return postUserMessage(ctx, args);
  },
});
