import { v } from "convex/values";
import { explainResponseSchema, type ExplainRequest } from "@formgrid/design-schema";
import { internal } from "./_generated/api";
import { action, env, internalMutation, internalQuery } from "./_generated/server";
import { appError, requireProjectChild } from "./permissions";

/**
 * Validation agent hook (§11.5). The deterministic report is the result; this only attaches
 * an advisory explanation with proposed fixes, which the user can turn into a change.
 */

export const explainContext = internalQuery({
  args: { revisionId: v.id("designRevisions") },
  handler: async (ctx, { revisionId }) => {
    const { doc: rev, project } = await requireProjectChild(ctx, revisionId, "view");
    const report = await ctx.db
      .query("validationReports")
      .withIndex("by_revision", (q) => q.eq("revisionId", revisionId))
      .first();
    if (!report) throw appError("NOT_FOUND", "this revision has no validation report");
    const request: ExplainRequest = {
      projectName: project.name,
      revisionNumber: rev.number,
      status: report.result,
      findings: report.findings.slice(0, 80).map((f) => ({
        check: f.check,
        severity: f.severity,
        message: f.message.slice(0, 2000),
      })),
      parameters: Object.fromEntries(rev.parameters.map((p) => [p.key, p.valueMm])),
    };
    return { reportId: report._id, request };
  },
});

export const storeExplanation = internalMutation({
  args: {
    reportId: v.id("validationReports"),
    explanation: v.object({
      summary: v.string(),
      items: v.array(
        v.object({ check: v.string(), explanation: v.string(), proposedFix: v.string() }),
      ),
      model: v.string(),
      createdAt: v.number(),
    }),
  },
  handler: async (ctx, { reportId, explanation }) => {
    await ctx.db.patch(reportId, { explanation });
  },
});

export const explain = action({
  args: { revisionId: v.id("designRevisions") },
  handler: async (
    ctx,
    { revisionId },
  ): Promise<{ ok: true } | { ok: false; code: string; message: string }> => {
    const { reportId, request } = await ctx.runQuery(internal.validation.explainContext, {
      revisionId,
    });
    const url = env.AGENT_URL;
    const secret = env.AGENT_SECRET;
    if (!url || !secret) {
      return {
        ok: false,
        code: "AGENT_NOT_CONFIGURED",
        message:
          "The AI agent service is not configured. The deterministic findings above are the full result.",
      };
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 120_000);
    let body: unknown;
    try {
      const res = await fetch(`${url.replace(/\/$/, "")}/v1/explain`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${secret}` },
        body: JSON.stringify(request),
        signal: controller.signal,
      });
      body = await res.json().catch(() => null);
    } catch (e) {
      return {
        ok: false,
        code: "AGENT_UNREACHABLE",
        message: `the agent service could not be reached: ${String(e).slice(0, 300)}`,
      };
    } finally {
      clearTimeout(timer);
    }
    const parsed = explainResponseSchema.safeParse(body);
    if (!parsed.success) {
      return {
        ok: false,
        code: "AGENT_BAD_RESPONSE",
        message: "the agent service returned a malformed answer",
      };
    }
    if (parsed.data.kind === "error") {
      return { ok: false, code: parsed.data.code, message: parsed.data.message };
    }
    const { summary, items, model } = parsed.data;
    await ctx.runMutation(internal.validation.storeExplanation, {
      reportId,
      explanation: { summary, items, model, createdAt: Date.now() },
    });
    return { ok: true };
  },
});
