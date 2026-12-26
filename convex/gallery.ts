import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { action, internalQuery, mutation, query, type QueryCtx } from "./_generated/server";
import { appError, requireProject, requireUser } from "./permissions";
import { audit, usernameOf } from "./lib/governance";
import { checkSpecification, enqueueBuild } from "./lib/build";
import { requireOperator } from "./ops";
import { DOWNLOAD_TTL_SECONDS, signer } from "./lib/storage";

/**
 * Community gallery (5.2.4). A project owner offers the current revision; an operator
 * publishes or rejects it; anyone can then see it, and signed-in users can remix it when the
 * owner allowed that. A remix copies the specification into the remixer's own new project and
 * rebuilds it there with the engine, so nothing of the original project is shared but what
 * was published. Imported files are never published (they may not be the owner's to share).
 */

const PUBLISHABLE = new Set(["geometry_validated", "requires_engineering_review"]);

function cleanText(s: string, min: number, max: number, what: string): string {
  const t = [...s]
    .map((ch) => (ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127 ? " " : ch))
    .join("")
    .trim()
    .replace(/ {2,}/g, " ");
  if (t.length < min || t.length > max)
    throw appError("INVALID_INPUT", `the ${what} must have ${min} to ${max} characters`);
  return t;
}

function card(s: Doc<"gallerySubmissions">) {
  return {
    id: s._id,
    title: s.title,
    description: s.description,
    category: s.category,
    ownerName: s.ownerName,
    allowRemix: s.allowRemix,
    validationStatus: s.validationStatus,
    sizeMm: s.sizeMm,
    remixCount: s.remixCount,
    createdAt: s.createdAt,
  };
}

/** Offers the project's current revision to the gallery (owner or manager only). */
export const submit = mutation({
  args: {
    projectId: v.id("projects"),
    title: v.string(),
    description: v.string(),
    allowRemix: v.boolean(),
  },
  handler: async (ctx, a) => {
    const { user, project } = await requireProject(ctx, a.projectId, "manage");
    if (!project.currentRevisionId)
      throw appError("INVALID_STATE", "build the design before offering it to the gallery");
    const rev = await ctx.db.get(project.currentRevisionId);
    if (!rev) throw appError("INVALID_STATE", "the current revision is missing");
    if (!PUBLISHABLE.has(rev.validationStatus))
      throw appError(
        "INVALID_STATE",
        "only a revision that passed the engine's checks can be published",
      );
    const spec = await ctx.db.get(rev.specificationId);
    const components = (spec?.spec as { components?: { source?: unknown }[] } | undefined)
      ?.components;
    if (components?.some((c) => c.source))
      throw appError("INVALID_INPUT", "designs built from imported files cannot be published");
    const existing = await ctx.db
      .query("gallerySubmissions")
      .withIndex("by_project", (q) => q.eq("projectId", project._id))
      .collect();
    if (existing.some((s) => s.status === "pending" || s.status === "published"))
      throw appError(
        "INVALID_STATE",
        "this project is already in the gallery; withdraw that entry first",
      );
    const id = await ctx.db.insert("gallerySubmissions", {
      projectId: project._id,
      revisionId: rev._id,
      specificationId: rev.specificationId,
      ownerId: user._id,
      ownerName: await usernameOf(ctx, user._id),
      title: cleanText(a.title, 3, 80, "title"),
      description: cleanText(a.description, 0, 500, "description"),
      category: project.category,
      allowRemix: a.allowRemix,
      status: "pending",
      validationStatus: rev.validationStatus,
      sizeMm: rev.measured.bboxMax.map(
        (hi, i) => Math.round((hi - rev.measured.bboxMin[i]!) * 10) / 10,
      ),
      remixCount: 0,
      createdAt: Date.now(),
    });
    await audit(ctx, {
      projectId: project._id,
      actorId: user._id,
      action: "gallery.submit",
      detail: `revision ${rev.number} offered to the gallery${a.allowRemix ? " (remix allowed)" : ""}`,
    });
    return id;
  },
});

/** The project's gallery entries (for its managers). */
export const forProject = query({
  args: { projectId: v.id("projects") },
  handler: async (ctx, { projectId }) => {
    await requireProject(ctx, projectId, "manage");
    const rows = await ctx.db
      .query("gallerySubmissions")
      .withIndex("by_project", (q) => q.eq("projectId", projectId))
      .order("desc")
      .take(20);
    return rows.map((s) => ({
      ...card(s),
      status: s.status,
      rejectReason: s.rejectReason ?? null,
    }));
  },
});

export const withdraw = mutation({
  args: { submissionId: v.id("gallerySubmissions") },
  handler: async (ctx, { submissionId }) => {
    const s = await ctx.db.get(submissionId);
    if (!s) throw appError("NOT_FOUND", "no such gallery entry");
    const { user } = await requireProject(ctx, s.projectId, "manage");
    if (s.status !== "pending" && s.status !== "published")
      throw appError("INVALID_STATE", "this entry is not in the gallery");
    await ctx.db.patch(submissionId, { status: "withdrawn", decidedAt: Date.now() });
    await audit(ctx, {
      projectId: s.projectId,
      actorId: user._id,
      action: "gallery.withdraw",
      detail: `"${s.title}" withdrawn from the gallery`,
    });
  },
});

/** Published entries, newest first; readable without signing in. */
export const published = query({
  args: {},
  handler: async (ctx) => {
    const rows = await ctx.db
      .query("gallerySubmissions")
      .withIndex("by_status_created", (q) => q.eq("status", "published"))
      .order("desc")
      .take(60);
    return rows.map(card);
  },
});

async function publishedEntry(ctx: QueryCtx, id: Id<"gallerySubmissions">) {
  const s = await ctx.db.get(id);
  if (!s || s.status !== "published") throw appError("NOT_FOUND", "no such gallery entry");
  return s;
}

/** One published entry with the revision's parameters and features (no project internals). */
export const entry = query({
  args: { submissionId: v.id("gallerySubmissions") },
  handler: async (ctx, { submissionId }) => {
    const s = await publishedEntry(ctx, submissionId);
    const rev = await ctx.db.get(s.revisionId);
    const glb = await ctx.db
      .query("artifacts")
      .withIndex("by_revision", (q) => q.eq("revisionId", s.revisionId))
      .collect();
    return {
      ...card(s),
      parameters: (rev?.parameters ?? []).slice(0, 40),
      features: (rev?.features ?? []).map((f) => f.name).slice(0, 40),
      engineVersion: rev?.engineVersion ?? null,
      hasPreview: glb.some((a) => a.kind === "glb" && a.status === "ready"),
    };
  },
});

export const previewKey = internalQuery({
  args: { submissionId: v.id("gallerySubmissions") },
  handler: async (ctx, { submissionId }) => {
    const s = await publishedEntry(ctx, submissionId);
    const files = await ctx.db
      .query("artifacts")
      .withIndex("by_revision", (q) => q.eq("revisionId", s.revisionId))
      .collect();
    const glb = files.find((a) => a.kind === "glb" && a.status === "ready");
    if (!glb) throw appError("NOT_FOUND", "this entry has no 3D preview");
    return glb.storageKey;
  },
});

/** A short-lived URL for the published revision's 3D preview (GLB) only. */
export const previewUrl = action({
  args: { submissionId: v.id("gallerySubmissions") },
  handler: async (ctx, { submissionId }): Promise<{ url: string }> => {
    const key: string = await ctx.runQuery(internal.gallery.previewKey, { submissionId });
    return {
      url: await signer().sign({ key, method: "GET", expiresInSeconds: DOWNLOAD_TTL_SECONDS }),
    };
  },
});

/** Entries waiting for moderation (operators only). */
export const moderationQueue = query({
  args: {},
  handler: async (ctx) => {
    await requireOperator(ctx);
    const rows = await ctx.db
      .query("gallerySubmissions")
      .withIndex("by_status_created", (q) => q.eq("status", "pending"))
      .order("asc")
      .take(50);
    return rows.map(card);
  },
});

export const moderate = mutation({
  args: {
    submissionId: v.id("gallerySubmissions"),
    decision: v.union(v.literal("publish"), v.literal("reject")),
    reason: v.optional(v.string()),
  },
  handler: async (ctx, { submissionId, decision, reason }) => {
    const op = await requireOperator(ctx);
    const s = await ctx.db.get(submissionId);
    if (!s || s.status !== "pending") throw appError("INVALID_STATE", "this entry is not waiting");
    const why = decision === "reject" ? cleanText(reason ?? "", 3, 300, "reason") : undefined;
    await ctx.db.patch(submissionId, {
      status: decision === "publish" ? "published" : "rejected",
      decidedAt: Date.now(),
      decidedBy: op._id,
      ...(why ? { rejectReason: why } : {}),
    });
    await audit(ctx, {
      projectId: s.projectId,
      actorId: op._id,
      action: `gallery.${decision}`,
      detail: why ? `"${s.title}" rejected: ${why}` : `"${s.title}" published`,
    });
  },
});

/** Copies a published, remixable design into a new project of the caller's and rebuilds it. */
export const remix = mutation({
  args: { submissionId: v.id("gallerySubmissions") },
  handler: async (ctx, { submissionId }) => {
    const user = await requireUser(ctx);
    const s = await publishedEntry(ctx, submissionId);
    if (!s.allowRemix) throw appError("FORBIDDEN", "the owner has not allowed remixes");
    const spec = await ctx.db.get(s.specificationId);
    const check = spec ? checkSpecification(spec.spec) : null;
    if (!check?.ok) throw appError("INVALID_STATE", "this design can no longer be rebuilt");
    const now = Date.now();
    const projectId = await ctx.db.insert("projects", {
      ownerId: user._id,
      name: `${s.title} (remix)`.slice(0, 120),
      description: `Remixed from "${s.title}" by ${s.ownerName} in the FORMGRID gallery.`,
      category: s.category,
      status: "draft",
      archived: false,
      remixedFrom: s._id,
      updatedAt: now,
    });
    await ctx.db.insert("conversations", { projectId, ownerId: user._id });
    const project = await ctx.db.get(projectId);
    await enqueueBuild(ctx, {
      project: project!,
      spec: check.spec,
      source: "manual",
      requestedBy: user._id,
    });
    await ctx.db.patch(s._id, { remixCount: s.remixCount + 1 });
    await audit(ctx, {
      projectId,
      actorId: user._id,
      action: "gallery.remix",
      detail: `remixed from gallery entry "${s.title}"`,
    });
    return projectId;
  },
});
