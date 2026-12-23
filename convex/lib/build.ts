import {
  hasBlockingQuestions,
  parseDesignSpecification,
  resolveMechanicalComponents,
  type DesignSpecification,
} from "@formgrid/design-schema";
import { idempotencyKey, MAX_JOB_ATTEMPTS } from "@formgrid/shared";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";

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

/**
 * Store a validated spec and queue a CAD job for it, once (idempotency key over project,
 * parent revision and spec). A repeated request returns the existing job.
 */
export async function enqueueBuild(
  ctx: MutationCtx,
  args: {
    project: Doc<"projects">;
    spec: DesignSpecification;
    source: "agent" | "manual";
    messageId?: Id<"messages">;
  },
): Promise<{
  jobId: Id<"designJobs">;
  specificationId: Id<"designSpecifications">;
  deduplicated: boolean;
}> {
  const { project, spec } = args;
  const key = await idempotencyKey({
    projectId: project._id,
    parent: project.currentRevisionId ?? null,
    spec,
  });
  const existing = await ctx.db
    .query("designJobs")
    .withIndex("by_project_idempotency", (q) =>
      q.eq("projectId", project._id).eq("idempotencyKey", key),
    )
    .collect();
  const live = existing.find((j) => j.status !== "failed" && j.status !== "cancelled");
  if (live) return { jobId: live._id, specificationId: live.specificationId, deduplicated: true };

  const now = Date.now();
  const specificationId = await ctx.db.insert("designSpecifications", {
    projectId: project._id,
    schemaVersion: spec.schemaVersion,
    spec,
    source: args.source,
    ...(args.messageId ? { messageId: args.messageId } : {}),
    createdAt: now,
  });
  const jobId = await ctx.db.insert("designJobs", {
    projectId: project._id,
    ownerId: project.ownerId,
    type: "cad_generate",
    status: "queued",
    stage: "queued",
    progress: 0,
    engine: "solidcraft",
    attempt: 0,
    maxAttempts: MAX_JOB_ATTEMPTS,
    idempotencyKey: key,
    specificationId,
    ...(project.currentRevisionId ? { parentRevisionId: project.currentRevisionId } : {}),
    ...(args.messageId ? { messageId: args.messageId } : {}),
    cancelRequested: false,
    meshQuality: project.meshQuality ?? "standard",
    log: [{ at: now, stage: "queued", message: `queued from ${args.source} specification` }],
    createdAt: now,
  });
  await ctx.db.patch(project._id, { status: "generating", currentJobId: jobId, updatedAt: now });
  return { jobId, specificationId, deduplicated: false };
}
