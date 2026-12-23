import { z } from "zod";

/**
 * Contract between the application backend (Convex) and the agent service (apps/agent).
 * Both sides validate with these schemas; neither trusts the other's JSON blindly.
 */

export const agentHistoryMessageSchema = z.object({
  role: z.enum(["user", "assistant", "system"]),
  content: z.string().max(20_000),
  /** Attachment METADATA only. File contents are never put into the prompt in Phase 1. */
  attachments: z
    .array(z.object({ fileName: z.string(), mimeType: z.string(), bytes: z.number() }))
    .default([]),
});

export const agentTurnRequestSchema = z.object({
  projectId: z.string(),
  projectName: z.string(),
  category: z.string(),
  history: z.array(agentHistoryMessageSchema).max(60),
  /** The specification of the current revision, when there is one: modifications start from it. */
  currentSpec: z.unknown().optional(),
});
export type AgentTurnRequest = z.infer<typeof agentTurnRequestSchema>;

export const agentTurnResponseSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("specification"),
    summary: z.string().max(4000),
    /** Validated again by the backend before any job is queued. */
    spec: z.unknown(),
  }),
  z.object({
    kind: z.literal("clarification"),
    summary: z.string().max(4000),
    questions: z.array(z.string().max(500)).min(1).max(5),
  }),
  z.object({
    kind: z.literal("unsupported"),
    summary: z.string().max(4000),
  }),
  z.object({
    kind: z.literal("error"),
    code: z.string().max(64),
    message: z.string().max(2000),
  }),
]);
export type AgentTurnResponse = z.infer<typeof agentTurnResponseSchema>;
