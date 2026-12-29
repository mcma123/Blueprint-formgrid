import type { Doc } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { internal } from "../_generated/api";
import { postSystemMessage } from "./chat";

/**
 * Bounded repair loop (§12 step 14; Phase 9: up to 3 attempts): when a job the agent started
 * fails for a design reason, the agent gets another turn that sees the failure in the
 * conversation. Attempts are counted along the chain, so the loop stops after
 * MAX_REPAIR_ATTEMPTS and tells the user. Infrastructure failures (timeouts, crashes) are not design problems
 * and are not sent back to the agent; the job's own bounded retries cover them.
 */
export const MAX_REPAIR_ATTEMPTS = 3;

const REPAIRABLE = new Set([
  "TRANSLATION_FAILED",
  "ENGINE_ERROR",
  "INVALID_PARAMS",
  "MODIFICATION_UNSUPPORTED",
  "VALIDATION_FAILED",
]);

export async function maybeScheduleRepair(
  ctx: MutationCtx,
  job: Doc<"designJobs">,
  code: string,
): Promise<void> {
  if (!job.messageId || !REPAIRABLE.has(code)) return;
  const origin = await ctx.db.get(job.messageId);
  if (!origin || origin.role !== "assistant") return;
  const attempt = (origin.repairAttempt ?? 0) + 1;
  if (attempt > MAX_REPAIR_ATTEMPTS) {
    await postSystemMessage(
      ctx,
      job.projectId,
      `Automatic repair stopped after ${MAX_REPAIR_ATTEMPTS} attempts. The design is unchanged; tell the agent what to change, or adjust the parameters, and try again.`,
    );
    return;
  }
  const now = Date.now();
  const replyId = await ctx.db.insert("messages", {
    conversationId: origin.conversationId,
    projectId: job.projectId,
    role: "assistant",
    content: "",
    status: "pending",
    attachmentIds: [],
    repairAttempt: attempt,
    createdAt: now,
  });
  await ctx.scheduler.runAfter(0, internal.agent.respond, { projectId: job.projectId, replyId });
}

/**
 * Render-and-converse (Phase 9): after a SUCCESSFUL build the agent started, it gets one
 * follow-up turn that reads the engine's measured report and either tells the user what was
 * built (asking whether it matches) or corrects the design. A review's own builds are not
 * reviewed again, so this adds at most one turn per user request.
 */
export async function maybeScheduleReview(ctx: MutationCtx, job: Doc<"designJobs">): Promise<void> {
  if (!job.messageId) return;
  const origin = await ctx.db.get(job.messageId);
  if (!origin || origin.role !== "assistant" || origin.buildReview) return;
  const replyId = await ctx.db.insert("messages", {
    conversationId: origin.conversationId,
    projectId: job.projectId,
    role: "assistant",
    content: "",
    status: "pending",
    attachmentIds: [],
    ...(origin.repairAttempt ? { repairAttempt: origin.repairAttempt } : {}),
    buildReview: true,
    createdAt: Date.now() + 1,
  });
  await ctx.scheduler.runAfter(0, internal.agent.respond, { projectId: job.projectId, replyId });
}
