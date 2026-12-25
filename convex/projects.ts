import { v } from "convex/values";
import { paginationOptsValidator } from "convex/server";
import { internal } from "./_generated/api";
import { mutation, query } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import { appError, projectRole, requireProject, requireUser } from "./permissions";
import { audit, usernameOf } from "./lib/governance";
import { meshQuality, projectCategory } from "./schema";
import { enqueueBuild, checkSpecification } from "./lib/build";
import { postUserMessage } from "./lib/chat";

const cleanName = (s: string) => {
  const n = s.trim().replace(/\s+/g, " ");
  if (n.length < 1 || n.length > 120)
    throw appError("INVALID_INPUT", "a project name has 1 to 120 characters");
  return n;
};

export const create = mutation({
  args: {
    name: v.string(),
    category: projectCategory,
    description: v.optional(v.string()),
    /** Optional first prompt: stored as the first chat message and sent to the agent. */
    prompt: v.optional(v.string()),
    meshQuality: v.optional(meshQuality),
  },
  handler: async (ctx, args) => {
    const user = await requireUser(ctx);
    const now = Date.now();
    const projectId = await ctx.db.insert("projects", {
      ownerId: user._id,
      name: cleanName(args.name),
      ...(args.description ? { description: args.description.slice(0, 2000) } : {}),
      category: args.category,
      status: "draft",
      archived: false,
      meshQuality: args.meshQuality ?? "standard",
      updatedAt: now,
    });
    await ctx.db.insert("conversations", { projectId, ownerId: user._id });
    if (args.prompt && args.prompt.trim()) {
      await postUserMessage(ctx, {
        projectId,
        content: args.prompt,
        attachmentIds: [],
        authorId: user._id,
      });
    }
    return projectId;
  },
});

export const list = query({
  args: {
    search: v.optional(v.string()),
    archived: v.optional(v.boolean()),
    category: v.optional(projectCategory),
    paginationOpts: paginationOptsValidator,
  },
  handler: async (ctx, args) => {
    const user = await requireUser(ctx);
    const archived = args.archived ?? false;
    const base = args.search?.trim()
      ? ctx.db
          .query("projects")
          .withSearchIndex("search_name", (q) =>
            q.search("name", args.search!.trim()).eq("ownerId", user._id).eq("archived", archived),
          )
      : ctx.db
          .query("projects")
          .withIndex("by_owner_archived_updated", (q) =>
            q.eq("ownerId", user._id).eq("archived", archived),
          )
          .order("desc");
    const filtered = args.category
      ? base.filter((q) => q.eq(q.field("category"), args.category!))
      : base;
    const page = await filtered.paginate(args.paginationOpts);
    const withJobs = await Promise.all(
      page.page.map(async (p) => {
        const job = p.currentJobId ? await ctx.db.get(p.currentJobId) : null;
        const rev = p.currentRevisionId ? await ctx.db.get(p.currentRevisionId) : null;
        return {
          ...p,
          job: job ? { status: job.status, stage: job.stage, progress: job.progress } : null,
          revision: rev ? { number: rev.number, validationStatus: rev.validationStatus } : null,
        };
      }),
    );
    return { ...page, page: withJobs };
  },
});

/**
 * Projects the caller can open but does not own (5.2.2): accepted invites, share links and
 * their organisations' projects, most recently updated first.
 */
export const listShared = query({
  args: {},
  handler: async (ctx) => {
    const user = await requireUser(ctx);
    const ids = new Map<string, { role: string; via: string }>();
    for (const m of await ctx.db
      .query("projectMembers")
      .withIndex("by_user", (q) => q.eq("userId", user._id))
      .collect())
      ids.set(m.projectId, { role: m.role, via: m.via === "link" ? "share link" : "invitation" });
    const orgs = await ctx.db
      .query("orgMembers")
      .withIndex("by_user", (q) => q.eq("userId", user._id))
      .collect();
    const out = [];
    for (const om of orgs) {
      const org = await ctx.db.get(om.orgId);
      const rows = await ctx.db
        .query("projects")
        .withIndex("by_org_archived_updated", (q) => q.eq("orgId", om.orgId).eq("archived", false))
        .order("desc")
        .take(100);
      for (const pr of rows)
        if (pr.ownerId !== user._id && !ids.has(pr._id))
          ids.set(pr._id, {
            role: om.role === "member" ? "editor" : "owner",
            via: `organisation ${org?.name ?? ""}`.trim(),
          });
    }
    for (const [id, info] of ids) {
      const pr = await ctx.db.get(id as Id<"projects">);
      if (!pr || pr.archived || pr.ownerId === user._id) continue;
      const role = await projectRole(ctx, pr, user._id);
      if (!role) continue;
      const rev = pr.currentRevisionId ? await ctx.db.get(pr.currentRevisionId) : null;
      out.push({
        _id: pr._id,
        name: pr.name,
        category: pr.category,
        status: pr.status,
        updatedAt: pr.updatedAt,
        role,
        via: info.via,
        owner: await usernameOf(ctx, pr.ownerId),
        revision: rev ? { number: rev.number, validationStatus: rev.validationStatus } : null,
      });
    }
    return out.sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 100);
  },
});

export const get = query({
  args: { projectId: v.id("projects") },
  handler: async (ctx, { projectId }) => {
    const { project, role, user } = await requireProject(ctx, projectId, "view");
    const org = project.orgId ? await ctx.db.get(project.orgId) : null;
    return { ...project, role, isOwner: project.ownerId === user._id, orgName: org?.name ?? null };
  },
});

export const rename = mutation({
  args: { projectId: v.id("projects"), name: v.string() },
  handler: async (ctx, { projectId, name }) => {
    await requireProject(ctx, projectId, "edit");
    await ctx.db.patch(projectId, { name: cleanName(name), updatedAt: Date.now() });
  },
});

export const setMeshQuality = mutation({
  args: { projectId: v.id("projects"), meshQuality },
  handler: async (ctx, { projectId, meshQuality: q }) => {
    await requireProject(ctx, projectId, "edit");
    await ctx.db.patch(projectId, { meshQuality: q, updatedAt: Date.now() });
  },
});

export const setArchived = mutation({
  args: { projectId: v.id("projects"), archived: v.boolean() },
  handler: async (ctx, { projectId, archived }) => {
    const { user, project } = await requireProject(ctx, projectId, "manage");
    await ctx.db.patch(projectId, { archived, updatedAt: Date.now() });
    await audit(ctx, {
      projectId,
      ...(project.orgId ? { orgId: project.orgId } : {}),
      actorId: user._id,
      action: archived ? "project.archive" : "project.unarchive",
      detail: project.name,
    });
  },
});

/**
 * Duplicate = a new project with the same current specification, rebuilt by the engine.
 * Files are not copied byte for byte; the copy gets its own engine-generated revision.
 */
export const duplicate = mutation({
  args: { projectId: v.id("projects") },
  handler: async (ctx, { projectId }) => {
    const { user, project } = await requireProject(ctx, projectId, "edit");
    const now = Date.now();
    const copyId = await ctx.db.insert("projects", {
      ownerId: user._id,
      name: cleanName(`${project.name} (copy)`.slice(0, 120)),
      ...(project.description ? { description: project.description } : {}),
      category: project.category,
      status: "draft",
      archived: false,
      updatedAt: now,
    });
    await ctx.db.insert("conversations", { projectId: copyId, ownerId: user._id });
    if (project.currentRevisionId) {
      const rev = await ctx.db.get(project.currentRevisionId);
      const spec = rev ? await ctx.db.get(rev.specificationId) : null;
      const check = spec ? checkSpecification(spec.spec) : null;
      const copy = await ctx.db.get(copyId);
      if (check?.ok && copy)
        await enqueueBuild(ctx, {
          project: copy,
          spec: check.spec,
          source: "manual",
          requestedBy: user._id,
        });
    }
    return copyId;
  },
});

/** Deletes the project, its records and (asynchronously) its stored files. */
export const remove = mutation({
  args: { projectId: v.id("projects") },
  handler: async (ctx, { projectId }) => {
    const { user: removedByUser, project: removed } = await requireProject(
      ctx,
      projectId,
      "manage",
    );
    const removedBy = removedByUser._id;
    const keys: string[] = [];
    for (const a of await ctx.db
      .query("artifacts")
      .withIndex("by_project", (q) => q.eq("projectId", projectId))
      .collect()) {
      // A restored revision shares its files with the revision it restores: purge each once.
      if (!keys.includes(a.storageKey)) keys.push(a.storageKey);
      await ctx.db.delete(a._id);
    }
    const revisions = await ctx.db
      .query("designRevisions")
      .withIndex("by_project_number", (q) => q.eq("projectId", projectId))
      .collect();
    for (const r of revisions) {
      for (const rep of await ctx.db
        .query("validationReports")
        .withIndex("by_revision", (q) => q.eq("revisionId", r._id))
        .collect()) {
        await ctx.db.delete(rep._id);
      }
      for (const t of ["components", "relationships"] as const)
        for (const row of await ctx.db
          .query(t)
          .withIndex("by_revision", (q) => q.eq("revisionId", r._id))
          .collect())
          await ctx.db.delete(row._id);
      await ctx.db.delete(r._id);
    }
    for (const l of await ctx.db
      .query("partListings")
      .withIndex("by_project", (q) => q.eq("projectId", projectId))
      .collect()) {
      await ctx.db.delete(l._id);
    }
    for (const p of await ctx.db
      .query("proposedChanges")
      .withIndex("by_project_status", (q) => q.eq("projectId", projectId))
      .collect()) {
      await ctx.db.delete(p._id);
    }
    for (const t of ["designJobs", "designSpecifications", "designDocuments"] as const) {
      const rows =
        t === "designJobs"
          ? await ctx.db
              .query(t)
              .withIndex("by_project_created", (q) => q.eq("projectId", projectId))
              .collect()
          : await ctx.db
              .query(t)
              .withIndex("by_project", (q) => q.eq("projectId", projectId))
              .collect();
      for (const row of rows) await ctx.db.delete(row._id);
    }
    for (const c of await ctx.db
      .query("conversations")
      .withIndex("by_project", (q) => q.eq("projectId", projectId))
      .collect()) {
      for (const m of await ctx.db
        .query("messages")
        .withIndex("by_conversation", (q) => q.eq("conversationId", c._id))
        .collect()) {
        await ctx.db.delete(m._id);
      }
      await ctx.db.delete(c._id);
    }
    // Train mode rows go too; an example kept from this project loses its source drawing (the
    // file is purged below), so it is removed with it.
    for (const s of await ctx.db
      .query("trainSources")
      .withIndex("by_project", (q) => q.eq("projectId", projectId))
      .collect()) {
      for (const j of await ctx.db
        .query("trainJobs")
        .withIndex("by_source", (q) => q.eq("sourceId", s._id))
        .collect())
        await ctx.db.delete(j._id);
      if (s.exampleId) await ctx.db.delete(s.exampleId);
      await ctx.db.delete(s._id);
    }
    // Phase 5 collaboration rows go with the project; the audit log stays (accountability).
    for (const t of ["projectMembers", "shareLinks"] as const)
      for (const row of await ctx.db
        .query(t)
        .withIndex("by_project", (q) => q.eq("projectId", projectId))
        .collect())
        await ctx.db.delete(row._id);
    for (const row of await ctx.db
      .query("reviews")
      .withIndex("by_project", (q) => q.eq("projectId", projectId))
      .collect())
      await ctx.db.delete(row._id);
    for (const status of ["pending", "accepted", "declined", "revoked"] as const)
      for (const row of await ctx.db
        .query("projectInvites")
        .withIndex("by_project_status", (q) => q.eq("projectId", projectId).eq("status", status))
        .collect())
        await ctx.db.delete(row._id);
    await audit(ctx, {
      projectId,
      ...(removed.orgId ? { orgId: removed.orgId } : {}),
      actorId: removedBy,
      action: "project.delete",
      detail: removed.name,
    });
    await ctx.db.delete(projectId);
    if (keys.length) await ctx.scheduler.runAfter(0, internal.artifacts.purgeObjects, { keys });
  },
});
