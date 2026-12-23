import { v } from "convex/values";
import { internalMutation, mutation, query } from "./_generated/server";
import { components } from "./_generated/api";
import { getAuthUserId } from "@convex-dev/auth/server";
import { requireUser } from "./permissions";

/** Called by Convex Auth when a new account signs up. */
export const createUserPassword = internalMutation({
  args: { method: v.object({ name: v.literal("usernamePassword"), profile: v.object({}) }) },
  returns: v.id("users"),
  handler: async (ctx) => {
    return await ctx.db.insert("users", {
      accountStatus: "active",
      preferences: { workspaceTheme: "dark" },
    });
  },
});

/** The signed-in user, or null. */
export const viewer = query({
  args: {},
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) return null;
    const user = await ctx.db.get(userId);
    if (!user) return null;
    const username = await ctx.runQuery(components.authUsername.public.getUsername, {
      userId,
    });
    return {
      _id: user._id,
      username,
      preferences: user.preferences,
      accountStatus: user.accountStatus,
    };
  },
});

export const setWorkspaceTheme = mutation({
  args: { theme: v.union(v.literal("dark"), v.literal("light"), v.literal("blueprint")) },
  handler: async (ctx, { theme }) => {
    const user = await requireUser(ctx);
    await ctx.db.patch(user._id, { preferences: { ...user.preferences, workspaceTheme: theme } });
  },
});
