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
  /**
   * Phase 9: a follow-up turn after a build finished. The engine's report is the last system
   * message; the agent tells the user what was built or corrects the design.
   */
  review: z.boolean().optional(),
  /** The specification of the current revision, when there is one: modifications start from it. */
  currentSpec: z.unknown().optional(),
  /** Train mode (7.3.3): the user's confirmed recreations, as reference for buildings. */
  examples: z
    .array(
      z.object({
        fileName: z.string().max(200),
        rooms: z
          .array(
            z.object({
              storey: z.string(),
              name: z.string(),
              type: z.string(),
              widthM: z.number(),
              depthM: z.number(),
            }),
          )
          .max(80),
      }),
    )
    .max(3)
    .optional(),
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

/**
 * Validation agent (§11.5): explains deterministic findings and proposes fixes. It never
 * decides a result: the request carries findings the geometry checks already produced.
 */
export const explainRequestSchema = z.object({
  projectName: z.string(),
  revisionNumber: z.number().int().positive(),
  status: z.string(),
  findings: z
    .array(
      z.object({
        check: z.string(),
        severity: z.enum(["error", "warning", "info"]),
        message: z.string().max(2000),
      }),
    )
    .max(80),
  /** Flat parameter values (mm) of the revision, for concrete fix proposals. */
  parameters: z.record(z.string(), z.number()),
});
export type ExplainRequest = z.infer<typeof explainRequestSchema>;

export const explainResponseSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("explanation"),
    summary: z.string().max(2000),
    items: z
      .array(
        z.object({
          check: z.string().max(80),
          explanation: z.string().max(1500),
          proposedFix: z.string().max(1500),
        }),
      )
      .max(40),
    model: z.string().max(120),
  }),
  z.object({ kind: z.literal("error"), code: z.string().max(64), message: z.string().max(2000) }),
]);
export type ExplainResponse = z.infer<typeof explainResponseSchema>;
