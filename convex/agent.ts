import { v } from "convex/values";
import {
  agentTurnResponseSchema,
  parseAnyBuilding,
  parseBuildingSpecification,
  type AgentTurnRequest,
} from "@formgrid/design-schema";
import { internal } from "./_generated/api";
import { env, internalAction, internalMutation, internalQuery } from "./_generated/server";
import { checkSpecification, enqueueBuild, enqueueBuildingBuild } from "./lib/build";
import { createProposal } from "./proposals";

/**
 * Agent turn (§12): the backend asks the agent service (apps/agent, Mastra) for a
 * structured result, then validates it itself before anything reaches the engine.
 * The agent never talks to the engine and never sees other projects.
 */

export const context = internalQuery({
  args: { projectId: v.id("projects"), replyId: v.id("messages") },
  handler: async (ctx, { projectId, replyId }) => {
    const project = await ctx.db.get(projectId);
    const reply = await ctx.db.get(replyId);
    if (!project || !reply) return null;
    const msgs = await ctx.db
      .query("messages")
      .withIndex("by_conversation", (q) => q.eq("conversationId", reply.conversationId))
      .order("desc")
      .take(41);
    const history = await Promise.all(
      msgs
        .filter((m) => m._id !== replyId && m.status !== "pending")
        .reverse()
        .slice(-40)
        .map(async (m) => ({
          role: m.role,
          content: m.error
            ? `${m.content}\n[error ${m.error.code}: ${m.error.message}]`
            : m.content,
          attachments: (await Promise.all(m.attachmentIds.map((id) => ctx.db.get(id))))
            .filter((a) => a !== null)
            .map((a) => ({ fileName: a.fileName, mimeType: a.mimeType, bytes: a.bytes ?? 0 })),
        })),
    );
    let currentSpec: unknown;
    if (project.currentRevisionId) {
      const rev = await ctx.db.get(project.currentRevisionId);
      const spec = rev ? await ctx.db.get(rev.specificationId) : null;
      currentSpec = spec?.spec;
    }
    // Train mode (7.3.3): for buildings, up to three of the owner's confirmed recreations.
    let examples: AgentTurnRequest["examples"];
    if (project.category === "architectural") {
      const rows = (
        await ctx.db
          .query("trainExamples")
          .withIndex("by_owner", (q) => q.eq("ownerId", project.ownerId))
          .order("desc")
          .take(20)
      ).filter((e) => e.consent && !e.heldOut && e.projectId !== projectId);
      examples = rows.slice(0, 3).map((e) => {
        const p = parseBuildingSpecification(e.spec);
        return {
          fileName: e.fileName.slice(-200),
          rooms: p.ok
            ? p.spec.building.storeys
                .flatMap((st) =>
                  st.rooms.map((r) => ({
                    storey: st.name,
                    name: r.name,
                    type: r.type,
                    widthM: r.width / 1000,
                    depthM: r.depth / 1000,
                  })),
                )
                .slice(0, 80)
            : [],
        };
      });
    }
    const request: AgentTurnRequest = {
      projectId,
      projectName: project.name,
      category: project.category,
      history,
      ...(reply.buildReview ? { review: true } : {}),
      ...(currentSpec !== undefined ? { currentSpec } : {}),
      ...(examples?.length ? { examples } : {}),
    };
    return request;
  },
});

export const respond = internalAction({
  args: { projectId: v.id("projects"), replyId: v.id("messages") },
  handler: async (ctx, { projectId, replyId }) => {
    const fail = (code: string, message: string) =>
      ctx.runMutation(internal.agent.applyTurn, {
        projectId,
        replyId,
        result: { kind: "error", code, message },
      });

    const url = env.AGENT_URL;
    const secret = env.AGENT_SECRET;
    if (!url || !secret) {
      await fail(
        "AGENT_NOT_CONFIGURED",
        "The AI agent service is not configured on this deployment (AGENT_URL / AGENT_SECRET). You can still build with the manual parameter form.",
      );
      return;
    }
    const request = await ctx.runQuery(internal.agent.context, { projectId, replyId });
    if (!request) return;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 150_000);
    let body: unknown;
    try {
      const res = await fetch(`${url.replace(/\/$/, "")}/v1/turn`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${secret}` },
        body: JSON.stringify(request),
        signal: controller.signal,
      });
      body = await res.json().catch(() => null);
      if (!res.ok && !(body && typeof body === "object" && "kind" in body)) {
        await fail("AGENT_HTTP_ERROR", `the agent service answered HTTP ${res.status}`);
        return;
      }
    } catch (e) {
      await fail(
        "AGENT_UNREACHABLE",
        `the agent service could not be reached: ${String(e).slice(0, 300)}`,
      );
      return;
    } finally {
      clearTimeout(timer);
    }
    const parsed = agentTurnResponseSchema.safeParse(body);
    if (!parsed.success) {
      await fail("AGENT_BAD_RESPONSE", "the agent service returned a malformed answer");
      return;
    }
    await ctx.runMutation(internal.agent.applyTurn, { projectId, replyId, result: parsed.data });
  },
});

export const applyTurn = internalMutation({
  args: { projectId: v.id("projects"), replyId: v.id("messages"), result: v.any() },
  handler: async (ctx, { projectId, replyId, result }) => {
    const parsed = agentTurnResponseSchema.safeParse(result);
    const project = await ctx.db.get(projectId);
    const reply = await ctx.db.get(replyId);
    if (!project || !reply) return;
    // A reply is answered once: a late result (for example a slow failure) never overwrites
    // a reply that already completed or failed.
    if (reply.status !== "pending") return;
    if (!parsed.success) {
      await ctx.db.patch(replyId, {
        status: "error",
        error: { code: "AGENT_BAD_RESPONSE", message: "malformed agent answer" },
      });
      return;
    }
    const r = parsed.data;
    switch (r.kind) {
      case "error":
        await ctx.db.patch(replyId, {
          status: "error",
          content: r.message,
          error: { code: r.code, message: r.message },
        });
        return;
      case "clarification":
        await ctx.db.patch(replyId, {
          status: "complete",
          content: r.summary,
          questions: r.questions,
        });
        return;
      case "unsupported":
        await ctx.db.patch(replyId, { status: "complete", content: r.summary });
        return;
      case "specification": {
        if (project.category === "architectural") {
          // Buildings (Phase 3): the same backend gate as the building form, then an IFC job.
          // The IFC is regenerated per revision, so a change is queued as a rebuild (the
          // previous revision stays restorable); proposal cards cover part edits only for now.
          const b = parseAnyBuilding(r.spec);
          if (!b.ok) {
            await ctx.db.patch(replyId, {
              status: "error",
              content: r.summary,
              error: {
                code: "SPEC_INVALID",
                message:
                  `The building specification did not pass validation, so nothing was built: ${b.issues
                    .map((i) => `${i.path}: ${i.message}`)
                    .join("; ")}`.slice(0, 2000),
              },
            });
            return;
          }
          try {
            const { jobId, specificationId } = await enqueueBuildingBuild(ctx, {
              project,
              spec: b.spec,
              source: "agent",
              messageId: replyId,
            });
            await ctx.db.patch(replyId, {
              status: "complete",
              content: r.summary,
              specificationId,
              jobId,
              assumptions: b.spec.assumptions,
            });
          } catch (e) {
            const data = (e as { data?: { code?: string; message?: string } }).data;
            await ctx.db.patch(replyId, {
              status: data?.code === "NO_CHANGE" ? "complete" : "error",
              content:
                data?.code === "NO_CHANGE"
                  ? reply.buildReview
                    ? r.summary
                    : `${r.summary}\n\nThat matches the current revision exactly, so there is nothing to change.`
                  : r.summary,
              ...(data?.code === "NO_CHANGE"
                ? {}
                : {
                    error: {
                      code: data?.code ?? "ENQUEUE_FAILED",
                      message: data?.message ?? String(e),
                    },
                  }),
            });
          }
          return;
        }
        const check = checkSpecification(r.spec);
        if (!check.ok) {
          const message = `The specification did not pass validation, so nothing was built: ${check.issues.join("; ")}`;
          await ctx.db.patch(replyId, {
            status: "error",
            content: r.summary,
            error: { code: "SPEC_INVALID", message: message.slice(0, 2000) },
          });
          return;
        }
        const assumptions = check.spec.assumptions.map((a) => a.text);
        // With a model already built, a change is proposed against it and waits for the
        // user (§12: modify the existing revision; §5.3 pending changes).
        if (project.currentRevisionId) {
          try {
            const proposalId = await createProposal(ctx, {
              project,
              spec: check.spec,
              summary: r.summary,
              source: "agent",
              messageId: replyId,
            });
            await ctx.db.patch(replyId, {
              status: "complete",
              content: r.summary,
              proposalId,
              assumptions,
            });
          } catch (e) {
            const data = (e as { data?: { code?: string; message?: string } }).data;
            await ctx.db.patch(replyId, {
              status: data?.code === "NO_CHANGE" ? "complete" : "error",
              content:
                data?.code === "NO_CHANGE"
                  ? `${r.summary}\n\nThat matches the current revision exactly, so there is nothing to change.`
                  : r.summary,
              ...(data?.code === "NO_CHANGE"
                ? {}
                : {
                    error: {
                      code: data?.code ?? "PROPOSAL_FAILED",
                      message: data?.message ?? String(e),
                    },
                  }),
            });
          }
          return;
        }
        const { jobId, specificationId } = await enqueueBuild(ctx, {
          project,
          spec: check.spec,
          source: "agent",
          messageId: replyId,
        });
        await ctx.db.patch(replyId, {
          status: "complete",
          content: r.summary,
          specificationId,
          jobId,
          assumptions,
        });
        return;
      }
    }
  },
});
