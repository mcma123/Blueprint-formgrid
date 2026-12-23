import type { Doc } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { internal } from "../_generated/api";
import { postSystemMessage } from "./chat";

/**
 * Bounded repair loop (§12 step 14): when a job the agent started fails for a design reason,
 * the agent gets ONE more turn that sees the failure in the conversation. The repair turn's
 * own jobs are never repaired again, so the loop cannot run on (it stops after
 * MAX_REPAIR_ATTEMPTS). Infrastructure failures (timeouts, crashes) are not design problems
 * and are not sent back to the agent; the job's own bounded retries cover them.
 */
export const MAX_REPAIR_ATTEMPTS = 1;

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
      `Automatic repair stopped after ${MAX_REPAIR_ATTEMPTS} attempt. The design is unchanged; adjust the request or the parameters and try again.`,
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
