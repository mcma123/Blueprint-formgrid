import {
  parseBuildingSpecification,
  type BuildingSpecification,
  diffSpecifications,
  hasBlockingQuestions,
  parseDesignSpecification,
  resolveMechanicalComponents,
  type DesignSpecification,
  type SpecDiff,
} from "@formgrid/design-schema";
import { idempotencyKey, MAX_JOB_ATTEMPTS } from "@formgrid/shared";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { appError } from "../permissions";
import { meter } from "./governance";

export type SpecCheck = { ok: true; spec: DesignSpecification } | { ok: false; issues: string[] };

/**
 * Deterministic gate between ANY spec source (LLM or form) and the engine (§12 step 8).
 * The schema and the buildability rules run here, in the backend, never only in the agent.
 */
export function checkSpecification(input: unknown): SpecCheck {
  const parsed = parseDesignSpecification(input);
  if (!parsed.ok) return { ok: false, issues: parsed.issues.map((i) => `${i.path}: ${i.message}`) };
  if (hasBlockingQuestions(parsed.spec)) {
    return { ok: false, issues: ["the specification still has blocking questions"] };
  }
  const resolved = resolveMechanicalComponents(parsed.spec);
  if (!resolved.ok)
    return { ok: false, issues: resolved.issues.map((i) => `${i.path}: ${i.message}`) };
  return { ok: true, spec: parsed.spec };
}

export type ChangeSummary = Doc<"proposedChanges">["change"];

export function summarize(diff: SpecDiff): ChangeSummary {
  return {
    typeChanged: diff.typeChanged,
    fromType: diff.fromType,
    toType: diff.toType,
    changes: diff.all.map((c) => ({
      key: c.key,
      group: c.group,
      ...(c.from !== undefined ? { from: c.from } : {}),
      ...(c.to !== undefined ? { to: c.to } : {}),
    })),
    addedGroups: diff.addedGroups,
    removedGroups: diff.removedGroups,
    materialChanged: diff.materialChanged,
  };
}

/** The specification behind a revision (validated JSON as stored). */
export async function revisionSpec(
  ctx: QueryCtx,
  revisionId: Id<"designRevisions">,
): Promise<DesignSpecification | null> {
  const rev = await ctx.db.get(revisionId);
  const spec = rev ? await ctx.db.get(rev.specificationId) : null;
  const parsed = spec ? parseDesignSpecification(spec.spec) : null;
  return parsed?.ok ? parsed.spec : null;
}

export type BuildPlan =
  | { kind: "create" }
  | { kind: "modify"; parent: Id<"designRevisions">; change: ChangeSummary }
  | { kind: "rebuild"; parent: Id<"designRevisions">; change?: ChangeSummary; reason: string };

/**
 * How a spec reaches the engine (§12): against the project's current revision it is a
 * modification of that model when the part type is unchanged, otherwise an explicit rebuild
 * (still a child revision in the history). A spec identical to the current one is refused.
 */
export async function planBuild(
  ctx: QueryCtx,
  project: Doc<"projects">,
  spec: DesignSpecification,
): Promise<BuildPlan> {
  if (!project.currentRevisionId) return { kind: "create" };
  const parentSpec = await revisionSpec(ctx, project.currentRevisionId);
  if (!parentSpec) {
    return {
      kind: "rebuild",
      parent: project.currentRevisionId,
      reason: "the current revision's specification is not readable",
    };
  }
  const d = diffSpecifications(parentSpec, spec);
  if (!d.ok) return { kind: "rebuild", parent: project.currentRevisionId, reason: d.reason };
  if (d.diff.empty) {
    throw appError("NO_CHANGE", "this specification is identical to the current revision");
  }
  if (d.diff.typeChanged) {
    return {
      kind: "rebuild",
      parent: project.currentRevisionId,
      change: summarize(d.diff),
      reason: `the part type changes from ${d.diff.fromType} to ${d.diff.toType}`,
    };
  }
  return { kind: "modify", parent: project.currentRevisionId, change: summarize(d.diff) };
}

/**
 * Store a validated spec and queue a CAD job for it, once (idempotency key over project,
 * parent revision, job type and spec). A repeated request returns the existing job.
 */
export async function enqueueBuild(
  ctx: MutationCtx,
  args: {
    project: Doc<"projects">;
    spec: DesignSpecification;
    source: "agent" | "manual";
    messageId?: Id<"messages">;
    /** The user who asked for it: metered and rate-limited (5.4.2–3). */
    requestedBy?: Id<"users">;
  },
): Promise<{
  jobId: Id<"designJobs">;
  specificationId: Id<"designSpecifications">;
  deduplicated: boolean;
  plan: BuildPlan["kind"];
}> {
  const { project, spec } = args;
  // Imported parts (4.9.1): the source must be a ready attachment of this very project, so no
  // specification (manual or agent) can point a worker at another project's files.
  for (const c of spec.components) {
    if (!c.source) continue;
    const a = await ctx.db.get(c.source.artifactId as Id<"artifacts">).catch(() => null);
    if (
      !a ||
      a.projectId !== project._id ||
      a.kind !== "attachment" ||
      a.status !== "ready" ||
      a.storageKey !== c.source.storageKey
    )
      throw appError(
        "INVALID_INPUT",
        "an imported part's source must be a ready attachment of this project",
      );
  }
  const plan = await planBuild(ctx, project, spec);
  return queueJob(ctx, {
    ...args,
    plan,
    type: plan.kind === "modify" ? "cad_modify" : "cad_generate",
    engine: "solidcraft",
  });
}

/**
 * Buildings (Phase 3): the IFC is regenerated from the validated building specification for
 * every revision (deterministic), so a change is an explicit rebuild, never an in-place edit.
 */
export async function enqueueBuildingBuild(
  ctx: MutationCtx,
  args: {
    project: Doc<"projects">;
    spec: BuildingSpecification;
    source: "agent" | "manual";
    messageId?: Id<"messages">;
    /** The user who asked for it: metered and rate-limited (5.4.2–3). */
    requestedBy?: Id<"users">;
  },
): ReturnType<typeof queueJob> {
  const { project, spec } = args;
  let plan: BuildPlan = { kind: "create" };
  if (project.currentRevisionId) {
    const rev = await ctx.db.get(project.currentRevisionId);
    const parentDoc = rev ? await ctx.db.get(rev.specificationId) : null;
    const parent = parentDoc ? parseBuildingSpecification(parentDoc.spec) : null;
    if (parent?.ok && JSON.stringify(parent.spec) === JSON.stringify(spec))
      throw appError(
        "NO_CHANGE",
        "this building specification is identical to the current revision",
      );
    plan = {
      kind: "rebuild",
      parent: project.currentRevisionId,
      reason: "the IFC model is regenerated from the edited building specification",
    };
  }
  return queueJob(ctx, { ...args, plan, type: "bim_generate", engine: "ifcopenshell" });
}

/** Store a validated spec and queue one job for it (idempotent over project, parent, type, spec). */
async function queueJob(
  ctx: MutationCtx,
  args: {
    project: Doc<"projects">;
    spec: DesignSpecification | BuildingSpecification;
    source: "agent" | "manual";
    messageId?: Id<"messages">;
    /** The user who asked for it: metered and rate-limited (5.4.2–3). */
    requestedBy?: Id<"users">;
    plan: BuildPlan;
    type: Doc<"designJobs">["type"];
    engine: Doc<"designJobs">["engine"];
  },
): Promise<{
  jobId: Id<"designJobs">;
  specificationId: Id<"designSpecifications">;
  deduplicated: boolean;
  plan: BuildPlan["kind"];
}> {
  const { project, spec, plan, type } = args;
  const key = await idempotencyKey({
    projectId: project._id,
    parent: project.currentRevisionId ?? null,
    type,
    spec,
  });
  const existing = await ctx.db
    .query("designJobs")
    .withIndex("by_project_idempotency", (q) =>
      q.eq("projectId", project._id).eq("idempotencyKey", key),
    )
    .collect();
  const live = existing.find((j) => j.status !== "failed" && j.status !== "cancelled");
  if (live)
    return {
      jobId: live._id,
      specificationId: live.specificationId,
      deduplicated: true,
      plan: plan.kind,
    };

  // A new job (never a deduplicated repeat) is metered to whoever asked for it.
  await meter(ctx, args.requestedBy ?? project.ownerId, "job", {
    projectId: project._id,
    limit: args.requestedBy !== undefined,
  });
  const now = Date.now();
  const specificationId = await ctx.db.insert("designSpecifications", {
    projectId: project._id,
    schemaVersion: spec.schemaVersion,
    spec,
    source: args.source,
    ...(args.messageId ? { messageId: args.messageId } : {}),
    createdAt: now,
  });
  const what =
    plan.kind === "create"
      ? "build"
      : plan.kind === "modify"
        ? "modification of the current revision"
        : `rebuild (${plan.reason})`;
  const jobId = await ctx.db.insert("designJobs", {
    projectId: project._id,
    ownerId: project.ownerId,
    ...(args.requestedBy ? { requestedBy: args.requestedBy } : {}),
    type,
    status: "queued",
    stage: "queued",
    progress: 0,
    engine: args.engine,
    attempt: 0,
    maxAttempts: MAX_JOB_ATTEMPTS,
    idempotencyKey: key,
    specificationId,
    ...(plan.kind !== "create" ? { parentRevisionId: plan.parent } : {}),
    ...(plan.kind !== "create" && plan.change ? { change: plan.change } : {}),
    ...(args.messageId ? { messageId: args.messageId } : {}),
    cancelRequested: false,
    meshQuality: project.meshQuality ?? "standard",
    log: [
      { at: now, stage: "queued", message: `queued ${what} from ${args.source} specification` },
    ],
    createdAt: now,
  });
  await ctx.db.patch(project._id, { status: "generating", currentJobId: jobId, updatedAt: now });
  return { jobId, specificationId, deduplicated: false, plan: plan.kind };
}
