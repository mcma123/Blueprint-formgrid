import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { mutation, query, type QueryCtx } from "./_generated/server";
import { appError, requireProject, requireUser } from "./permissions";
import { audit, userByUsername, usernameOf } from "./lib/governance";

/**
 * Organisations (5.1). An org's owners and admins manage its members and own its projects;
 * members can open and edit them. A project belongs to at most one org; people outside it
 * see nothing of it unless they were invited to that project.
 */
const orgRole = v.union(v.literal("owner"), v.literal("admin"), v.literal("member"));

async function membership(ctx: QueryCtx, orgId: Id<"organizations">, userId: Id<"users">) {
  return ctx.db
    .query("orgMembers")
    .withIndex("by_org_user", (q) => q.eq("orgId", orgId).eq("userId", userId))
    .unique();
}

async function requireOrg(
  ctx: QueryCtx,
  orgId: Id<"organizations">,
  need: "member" | "admin",
): Promise<{ user: Doc<"users">; org: Doc<"organizations">; me: Doc<"orgMembers"> }> {
  const user = await requireUser(ctx);
  const org = await ctx.db.get(orgId);
  const me = org ? await membership(ctx, orgId, user._id) : null;
  if (!org || !me) throw appError("NOT_FOUND", "organisation not found");
  if (need === "admin" && me.role === "member")
    throw appError("FORBIDDEN", "only the organisation's owners and admins can do this");
  return { user, org, me };
}

const cleanName = (s: string) => {
  const n = s.trim().replace(/\s+/g, " ");
  if (n.length < 2 || n.length > 80)
    throw appError("INVALID_INPUT", "an organisation name has 2 to 80 characters");
  return n;
};

export const create = mutation({
  args: { name: v.string() },
  handler: async (ctx, { name }) => {
    const user = await requireUser(ctx);
    const mine = await ctx.db
      .query("orgMembers")
      .withIndex("by_user", (q) => q.eq("userId", user._id))
      .collect();
    if (mine.length >= 20)
      throw appError("INVALID_INPUT", "you can belong to at most 20 organisations");
    const now = Date.now();
    const orgId = await ctx.db.insert("organizations", {
      name: cleanName(name),
      createdBy: user._id,
      settings: { allowShareLinks: true },
      createdAt: now,
    });
    await ctx.db.insert("orgMembers", {
      orgId,
      userId: user._id,
      role: "owner",
      addedBy: user._id,
      createdAt: now,
    });
    await audit(ctx, {
      orgId,
      actorId: user._id,
      action: "org.create",
      detail: `created "${cleanName(name)}"`,
    });
    return orgId;
  },
});

export const listMine = query({
  args: {},
  handler: async (ctx) => {
    const user = await requireUser(ctx);
    const rows = await ctx.db
      .query("orgMembers")
      .withIndex("by_user", (q) => q.eq("userId", user._id))
      .collect();
    const out = [];
    for (const m of rows) {
      const org = await ctx.db.get(m.orgId);
      if (!org) continue;
      const members = await ctx.db
        .query("orgMembers")
        .withIndex("by_org", (q) => q.eq("orgId", org._id))
        .collect();
      out.push({
        _id: org._id,
        name: org.name,
        role: m.role,
        memberCount: members.length,
        settings: org.settings,
      });
    }
    return out;
  },
});

export const get = query({
  args: { orgId: v.id("organizations") },
  handler: async (ctx, { orgId }) => {
    const { org, me } = await requireOrg(ctx, orgId, "member");
    const rows = await ctx.db
      .query("orgMembers")
      .withIndex("by_org", (q) => q.eq("orgId", orgId))
      .collect();
    const members = [];
    for (const m of rows)
      members.push({
        userId: m.userId,
        username: await usernameOf(ctx, m.userId),
        role: m.role,
        since: m.createdAt,
      });
    const projects = await ctx.db
      .query("projects")
      .withIndex("by_org_archived_updated", (q) => q.eq("orgId", orgId).eq("archived", false))
      .order("desc")
      .take(100);
    return {
      _id: org._id,
      name: org.name,
      settings: org.settings,
      myRole: me.role,
      members,
      projects: projects.map((p) => ({
        _id: p._id,
        name: p.name,
        category: p.category,
        updatedAt: p.updatedAt,
      })),
    };
  },
});

export const addMember = mutation({
  args: { orgId: v.id("organizations"), username: v.string(), role: orgRole },
  handler: async (ctx, { orgId, username, role }) => {
    const { user, me } = await requireOrg(ctx, orgId, "admin");
    if (role === "owner" && me.role !== "owner")
      throw appError("FORBIDDEN", "only an owner can add another owner");
    const target = await userByUsername(ctx, username);
    if (!target) throw appError("NOT_FOUND", `no active user is called "${username.trim()}"`);
    if (await membership(ctx, orgId, target._id))
      throw appError("INVALID_STATE", "already a member");
    await ctx.db.insert("orgMembers", {
      orgId,
      userId: target._id,
      role,
      addedBy: user._id,
      createdAt: Date.now(),
    });
    await audit(ctx, {
      orgId,
      actorId: user._id,
      action: "org.member.add",
      detail: `${username.trim()} as ${role}`,
    });
  },
});

async function ownersLeft(ctx: QueryCtx, orgId: Id<"organizations">, without: Id<"users">) {
  const rows = await ctx.db
    .query("orgMembers")
    .withIndex("by_org", (q) => q.eq("orgId", orgId))
    .collect();
  return rows.filter((r) => r.role === "owner" && r.userId !== without).length;
}

export const setMemberRole = mutation({
  args: { orgId: v.id("organizations"), userId: v.id("users"), role: orgRole },
  handler: async (ctx, { orgId, userId, role }) => {
    const { user, me } = await requireOrg(ctx, orgId, "admin");
    const m = await membership(ctx, orgId, userId);
    if (!m) throw appError("NOT_FOUND", "not a member");
    if ((role === "owner" || m.role === "owner") && me.role !== "owner")
      throw appError("FORBIDDEN", "only an owner can grant or remove the owner role");
    if (m.role === "owner" && role !== "owner" && (await ownersLeft(ctx, orgId, userId)) === 0)
      throw appError("INVALID_STATE", "an organisation needs at least one owner");
    await ctx.db.patch(m._id, { role });
    await audit(ctx, {
      orgId,
      actorId: user._id,
      action: "org.member.role",
      detail: `${await usernameOf(ctx, userId)} → ${role}`,
    });
  },
});

export const removeMember = mutation({
  args: { orgId: v.id("organizations"), userId: v.id("users") },
  handler: async (ctx, { orgId, userId }) => {
    const user = await requireUser(ctx);
    const self = userId === user._id;
    const { me } = await requireOrg(ctx, orgId, self ? "member" : "admin");
    const m = await membership(ctx, orgId, userId);
    if (!m) throw appError("NOT_FOUND", "not a member");
    if (m.role === "owner" && !self && me.role !== "owner")
      throw appError("FORBIDDEN", "only an owner can remove an owner");
    if (m.role === "owner" && (await ownersLeft(ctx, orgId, userId)) === 0)
      throw appError("INVALID_STATE", "an organisation needs at least one owner");
    await ctx.db.delete(m._id);
    await audit(ctx, {
      orgId,
      actorId: user._id,
      action: self ? "org.member.leave" : "org.member.remove",
      detail: await usernameOf(ctx, userId),
    });
  },
});

/** Moves a project into an org (or back out). Needs manage on the project and membership of the org. */
export const setProjectOrg = mutation({
  args: { projectId: v.id("projects"), orgId: v.union(v.id("organizations"), v.null()) },
  handler: async (ctx, { projectId, orgId }) => {
    const { user, project } = await requireProject(ctx, projectId, "manage");
    if (orgId) await requireOrg(ctx, orgId, "member");
    if (project.orgId && project.ownerId !== user._id)
      await requireOrg(ctx, project.orgId, "admin");
    await ctx.db.patch(projectId, orgId ? { orgId } : { orgId: undefined });
    const org = orgId ? await ctx.db.get(orgId) : null;
    await audit(ctx, {
      projectId,
      ...(orgId ? { orgId } : {}),
      actorId: user._id,
      action: "project.org",
      detail: org ? `moved into "${org.name}"` : "moved out of its organisation",
    });
  },
});
