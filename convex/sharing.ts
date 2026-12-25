import { v } from "convex/values";
import type { Id } from "./_generated/dataModel";
import { mutation, query, type MutationCtx } from "./_generated/server";
import {
  appError,
  projectRole,
  requireProject,
  requireUser,
  type ProjectRole,
} from "./permissions";
import { audit, meter, userByUsername, usernameOf } from "./lib/governance";

/**
 * Collaboration (5.2): invitations by username (accepted by the invitee), share links (a
 * random token shown once; only its SHA-256 is stored; viewer or reviewer only, expiring,
 * revocable) and project membership. Managing any of it needs "manage" on the project.
 */
const memberRole = v.union(v.literal("editor"), v.literal("reviewer"), v.literal("viewer"));
const RANK: Record<ProjectRole, number> = { viewer: 1, reviewer: 2, editor: 3, owner: 4 };

async function sha256Hex(s: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, "0")).join("");
}

function newToken(): string {
  const b = new Uint8Array(32);
  crypto.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
}

async function grant(
  ctx: MutationCtx,
  projectId: Id<"projects">,
  userId: Id<"users">,
  role: "editor" | "reviewer" | "viewer",
  addedBy: Id<"users">,
  via: "invite" | "link",
): Promise<"added" | "upgraded" | "kept"> {
  const existing = await ctx.db
    .query("projectMembers")
    .withIndex("by_project_user", (q) => q.eq("projectId", projectId).eq("userId", userId))
    .unique();
  if (!existing) {
    await ctx.db.insert("projectMembers", {
      projectId,
      userId,
      role,
      addedBy,
      via,
      createdAt: Date.now(),
    });
    return "added";
  }
  if (RANK[role] > RANK[existing.role]) {
    await ctx.db.patch(existing._id, { role });
    return "upgraded";
  }
  return "kept";
}

export const members = query({
  args: { projectId: v.id("projects") },
  handler: async (ctx, { projectId }) => {
    const { project, role } = await requireProject(ctx, projectId, "view");
    const rows = await ctx.db
      .query("projectMembers")
      .withIndex("by_project", (q) => q.eq("projectId", projectId))
      .collect();
    const people = [
      {
        userId: project.ownerId,
        username: await usernameOf(ctx, project.ownerId),
        role: "owner",
        via: "owner",
      },
    ];
    for (const m of rows)
      people.push({
        userId: m.userId,
        username: await usernameOf(ctx, m.userId),
        role: m.role,
        via: m.via,
      });
    let invites: {
      _id: Id<"projectInvites">;
      username: string;
      role: string;
      createdAt: number;
    }[] = [];
    let links: {
      _id: Id<"shareLinks">;
      role: string;
      createdAt: number;
      expiresAt: number;
      uses: number;
      active: boolean;
    }[] = [];
    if (role === "owner") {
      const inv = await ctx.db
        .query("projectInvites")
        .withIndex("by_project_status", (q) => q.eq("projectId", projectId).eq("status", "pending"))
        .collect();
      invites = await Promise.all(
        inv.map(async (i) => ({
          _id: i._id,
          username: await usernameOf(ctx, i.userId),
          role: i.role,
          createdAt: i.createdAt,
        })),
      );
      const now = Date.now();
      links = (
        await ctx.db
          .query("shareLinks")
          .withIndex("by_project", (q) => q.eq("projectId", projectId))
          .collect()
      ).map((l) => ({
        _id: l._id,
        role: l.role,
        createdAt: l.createdAt,
        expiresAt: l.expiresAt,
        uses: l.uses,
        active: !l.revokedAt && l.expiresAt > now,
      }));
    }
    return { myRole: role, people, invites, links };
  },
});

export const invite = mutation({
  args: { projectId: v.id("projects"), username: v.string(), role: memberRole },
  handler: async (ctx, { projectId, username, role }) => {
    const { user, project } = await requireProject(ctx, projectId, "manage");
    const target = await userByUsername(ctx, username);
    if (!target) throw appError("NOT_FOUND", `no active user is called "${username.trim()}"`);
    if (target._id === user._id) throw appError("INVALID_INPUT", "you already have access");
    const current = await projectRole(ctx, project, target._id);
    if (current && RANK[current] >= RANK[role])
      throw appError("INVALID_STATE", `${username.trim()} already has ${current} access`);
    const pending = await ctx.db
      .query("projectInvites")
      .withIndex("by_project_status", (q) => q.eq("projectId", projectId).eq("status", "pending"))
      .collect();
    if (pending.some((i) => i.userId === target._id))
      throw appError("INVALID_STATE", "an invitation is already pending");
    await meter(ctx, user._id, "invite", { projectId });
    await ctx.db.insert("projectInvites", {
      projectId,
      userId: target._id,
      role,
      invitedBy: user._id,
      status: "pending",
      createdAt: Date.now(),
    });
    await audit(ctx, {
      projectId,
      actorId: user._id,
      action: "share.invite",
      detail: `${username.trim()} as ${role}`,
    });
  },
});

export const revokeInvite = mutation({
  args: { inviteId: v.id("projectInvites") },
  handler: async (ctx, { inviteId }) => {
    const inv = await ctx.db.get(inviteId);
    if (!inv) throw appError("NOT_FOUND", "invitation not found");
    const { user } = await requireProject(ctx, inv.projectId, "manage");
    if (inv.status !== "pending")
      throw appError("INVALID_STATE", `this invitation was ${inv.status}`);
    await ctx.db.patch(inviteId, { status: "revoked", decidedAt: Date.now() });
    await audit(ctx, {
      projectId: inv.projectId,
      actorId: user._id,
      action: "share.invite.revoke",
      detail: await usernameOf(ctx, inv.userId),
    });
  },
});

export const myInvites = query({
  args: {},
  handler: async (ctx) => {
    const user = await requireUser(ctx);
    const rows = await ctx.db
      .query("projectInvites")
      .withIndex("by_user_status", (q) => q.eq("userId", user._id).eq("status", "pending"))
      .collect();
    const out = [];
    for (const i of rows) {
      const p = await ctx.db.get(i.projectId);
      if (!p) continue;
      out.push({
        _id: i._id,
        projectName: p.name,
        role: i.role,
        from: await usernameOf(ctx, i.invitedBy),
        createdAt: i.createdAt,
      });
    }
    return out;
  },
});

export const answerInvite = mutation({
  args: { inviteId: v.id("projectInvites"), accept: v.boolean() },
  handler: async (ctx, { inviteId, accept }) => {
    const user = await requireUser(ctx);
    const inv = await ctx.db.get(inviteId);
    if (!inv || inv.userId !== user._id) throw appError("NOT_FOUND", "invitation not found");
    if (inv.status !== "pending")
      throw appError("INVALID_STATE", `this invitation was ${inv.status}`);
    const project = await ctx.db.get(inv.projectId);
    if (!project) throw appError("NOT_FOUND", "the project no longer exists");
    await ctx.db.patch(inviteId, {
      status: accept ? "accepted" : "declined",
      decidedAt: Date.now(),
    });
    if (accept) await grant(ctx, inv.projectId, user._id, inv.role, inv.invitedBy, "invite");
    await audit(ctx, {
      projectId: inv.projectId,
      actorId: user._id,
      action: accept ? "share.invite.accept" : "share.invite.decline",
      detail: inv.role,
    });
    return accept ? inv.projectId : null;
  },
});

export const setMemberRole = mutation({
  args: { projectId: v.id("projects"), userId: v.id("users"), role: memberRole },
  handler: async (ctx, { projectId, userId, role }) => {
    const { user } = await requireProject(ctx, projectId, "manage");
    const m = await ctx.db
      .query("projectMembers")
      .withIndex("by_project_user", (q) => q.eq("projectId", projectId).eq("userId", userId))
      .unique();
    if (!m) throw appError("NOT_FOUND", "not a member of this project");
    await ctx.db.patch(m._id, { role });
    await audit(ctx, {
      projectId,
      actorId: user._id,
      action: "share.member.role",
      detail: `${await usernameOf(ctx, userId)} → ${role}`,
    });
  },
});

export const removeMember = mutation({
  args: { projectId: v.id("projects"), userId: v.id("users") },
  handler: async (ctx, { projectId, userId }) => {
    const user = await requireUser(ctx);
    const self = userId === user._id;
    await requireProject(ctx, projectId, self ? "view" : "manage");
    const m = await ctx.db
      .query("projectMembers")
      .withIndex("by_project_user", (q) => q.eq("projectId", projectId).eq("userId", userId))
      .unique();
    if (!m) throw appError("NOT_FOUND", "not a member of this project");
    await ctx.db.delete(m._id);
    await audit(ctx, {
      projectId,
      actorId: user._id,
      action: self ? "share.leave" : "share.member.remove",
      detail: await usernameOf(ctx, userId),
    });
  },
});

export const createLink = mutation({
  args: {
    projectId: v.id("projects"),
    role: v.union(v.literal("viewer"), v.literal("reviewer")),
    days: v.number(),
  },
  handler: async (ctx, { projectId, role, days }) => {
    const { user, project } = await requireProject(ctx, projectId, "manage");
    if (!Number.isInteger(days) || days < 1 || days > 30)
      throw appError("INVALID_INPUT", "a link lasts 1 to 30 days");
    if (project.orgId) {
      const org = await ctx.db.get(project.orgId);
      if (org && !org.settings.allowShareLinks)
        throw appError("FORBIDDEN", "this organisation does not allow share links");
    }
    await meter(ctx, user._id, "share_link", { projectId });
    const token = newToken();
    const now = Date.now();
    await ctx.db.insert("shareLinks", {
      projectId,
      tokenHash: await sha256Hex(token),
      role,
      createdBy: user._id,
      createdAt: now,
      expiresAt: now + days * 86_400_000,
      uses: 0,
    });
    await audit(ctx, {
      projectId,
      actorId: user._id,
      action: "share.link.create",
      detail: `${role}, ${days} day(s)`,
    });
    return { token };
  },
});

export const revokeLink = mutation({
  args: { linkId: v.id("shareLinks") },
  handler: async (ctx, { linkId }) => {
    const l = await ctx.db.get(linkId);
    if (!l) throw appError("NOT_FOUND", "link not found");
    const { user } = await requireProject(ctx, l.projectId, "manage");
    await ctx.db.patch(linkId, { revokedAt: Date.now() });
    await audit(ctx, {
      projectId: l.projectId,
      actorId: user._id,
      action: "share.link.revoke",
      detail: l.role,
    });
  },
});

/** A signed-in user opens a share link: they become a viewer or reviewer of the project. */
export const redeemLink = mutation({
  args: { token: v.string() },
  handler: async (ctx, { token }) => {
    const user = await requireUser(ctx);
    if (!/^[0-9a-f]{64}$/.test(token)) throw appError("NOT_FOUND", "this link is not valid");
    const hash = await sha256Hex(token);
    const l = await ctx.db
      .query("shareLinks")
      .withIndex("by_hash", (q) => q.eq("tokenHash", hash))
      .unique();
    if (!l || l.revokedAt || l.expiresAt <= Date.now())
      throw appError("NOT_FOUND", "this link is not valid, has expired or was revoked");
    const project = await ctx.db.get(l.projectId);
    if (!project) throw appError("NOT_FOUND", "the project no longer exists");
    const current = await projectRole(ctx, project, user._id);
    if (!current || RANK[current] < RANK[l.role]) {
      await grant(ctx, l.projectId, user._id, l.role, l.createdBy, "link");
      await ctx.db.patch(l._id, { uses: l.uses + 1 });
      await audit(ctx, {
        projectId: l.projectId,
        actorId: user._id,
        action: "share.link.redeem",
        detail: l.role,
      });
    }
    return l.projectId;
  },
});
