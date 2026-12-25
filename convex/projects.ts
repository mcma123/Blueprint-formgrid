import { v } from "convex/values";
import { paginationOptsValidator } from "convex/server";
import { internal } from "./_generated/api";
import { mutation, query } from "./_generated/server";
import { appError, requireProject, requireUser } from "./permissions";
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
      await postUserMessage(ctx, { projectId, content: args.prompt, attachmentIds: [] });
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

export const get = query({
  args: { projectId: v.id("projects") },
  handler: async (ctx, { projectId }) => {
    const { project } = await requireProject(ctx, projectId);
    return project;
  },
});

export const rename = mutation({
  args: { projectId: v.id("projects"), name: v.string() },
  handler: async (ctx, { projectId, name }) => {
    await requireProject(ctx, projectId);
    await ctx.db.patch(projectId, { name: cleanName(name), updatedAt: Date.now() });
  },
});

export const setMeshQuality = mutation({
  args: { projectId: v.id("projects"), meshQuality },
  handler: async (ctx, { projectId, meshQuality: q }) => {
    await requireProject(ctx, projectId);
    await ctx.db.patch(projectId, { meshQuality: q, updatedAt: Date.now() });
  },
});

export const setArchived = mutation({
  args: { projectId: v.id("projects"), archived: v.boolean() },
  handler: async (ctx, { projectId, archived }) => {
    await requireProject(ctx, projectId);
    await ctx.db.patch(projectId, { archived, updatedAt: Date.now() });
  },
});

/**
 * Duplicate = a new project with the same current specification, rebuilt by the engine.
 * Files are not copied byte for byte; the copy gets its own engine-generated revision.
 */
export const duplicate = mutation({
  args: { projectId: v.id("projects") },
  handler: async (ctx, { projectId }) => {
    const { user, project } = await requireProject(ctx, projectId);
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
        await enqueueBuild(ctx, { project: copy, spec: check.spec, source: "manual" });
    }
    return copyId;
  },
});

/** Deletes the project, its records and (asynchronously) its stored files. */
export const remove = mutation({
  args: { projectId: v.id("projects") },
  handler: async (ctx, { projectId }) => {
    await requireProject(ctx, projectId);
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
    await ctx.db.delete(projectId);
    if (keys.length) await ctx.scheduler.runAfter(0, internal.artifacts.purgeObjects, { keys });
  },
});
