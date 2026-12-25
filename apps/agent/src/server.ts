import { createServer, type Server } from "node:http";
import { createLogger, type Logger } from "@formgrid/shared";
import {
  agentTurnRequestSchema,
  explainRequestSchema,
  type AgentTurnResponse,
} from "@formgrid/design-schema";
import { runDesignTurn, type DraftGenerator } from "./designAgent.js";
import { runExplain, type ExplanationGenerator } from "./explainAgent.js";
import { runArchitectTurn, type BuildingDraftGenerator } from "./architectAgent.js";
import type { DrawingReader, PlanReader } from "./planReader.js";

export interface AgentServerOptions {
  secret: string;
  /** null when no model provider is configured: every turn then answers MODEL_NOT_CONFIGURED. */
  generate: DraftGenerator | null;
  /** Validation agent; null when no model provider is configured. */
  explain?: ExplanationGenerator | null;
  /** Architectural design agent (Phase 3) for projects in the "architectural" category. */
  architect?: BuildingDraftGenerator | null;
  /** Train mode plan reader (vision); null when no model is configured. */
  readPlan?: PlanReader | null;
  /** Train mode part-drawing reader (vision); null when no model is configured. */
  readDrawing?: DrawingReader | null;
  model?: string;
  notConfiguredReason: string;
  /** Structured request log (5.5.1); silent by default in tests. */
  logger?: Logger;
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length || !a.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

/** POST /v1/turn and /v1/explain (bearer secret, called only by the Convex backend), GET /health. */
export function createAgentServer(opts: AgentServerOptions): Server {
  const log = opts.logger ?? createLogger("agent", {}, { write: () => undefined });
  return createServer(async (req, res) => {
    const t0 = Date.now();
    const reply = (status: number, body: object) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
      const b = body as { kind?: string; code?: string };
      if (req.url !== "/health")
        (status >= 500 || b.kind === "error" ? log.warn : log.info)("request", {
          method: req.method,
          path: req.url,
          status,
          ms: Date.now() - t0,
          ...(b.kind ? { kind: b.kind } : {}),
          ...(b.code ? { code: b.code } : {}),
        });
    };
    if (req.method === "GET" && req.url === "/health") {
      reply(200, { ok: true, modelConfigured: opts.generate !== null });
      return;
    }
    if (
      req.method !== "POST" ||
      (req.url !== "/v1/turn" && req.url !== "/v1/explain" && req.url !== "/v1/read-plan")
    ) {
      reply(404, { code: "NOT_FOUND" });
      return;
    }
    const auth = req.headers.authorization ?? "";
    if (!timingSafeEqual(auth, `Bearer ${opts.secret}`)) {
      reply(401, { code: "UNAUTHENTICATED" });
      return;
    }
    let raw = "";
    let size = 0;
    for await (const chunk of req) {
      size += (chunk as Buffer).byteLength;
      if (size > (req.url === "/v1/read-plan" ? 14_000_000 : 1_000_000)) {
        reply(413, { code: "TOO_LARGE" });
        return;
      }
      raw += chunk;
    }
    let body: unknown;
    try {
      body = JSON.parse(raw);
    } catch {
      reply(400, { code: "BAD_JSON" });
      return;
    }
    if (req.url === "/v1/read-plan") {
      const b = body as {
        data?: unknown;
        mediaType?: unknown;
        width?: unknown;
        height?: unknown;
        mode?: unknown;
      };
      const part = b.mode === "part";
      const ok =
        typeof b.data === "string" &&
        /^[A-Za-z0-9+/=]+$/.test(b.data.slice(0, 200)) &&
        (b.mediaType === "image/png" || b.mediaType === "image/jpeg") &&
        Number.isInteger(b.width) &&
        Number.isInteger(b.height) &&
        (b.width as number) > 0 &&
        (b.height as number) > 0 &&
        (b.width as number) * (b.height as number) <= 25_000_000;
      if (!ok) {
        reply(400, {
          kind: "error",
          code: "BAD_REQUEST",
          message: "expected {data (base64), mediaType png|jpeg, width, height}",
        });
        return;
      }
      if (part ? !opts.readDrawing : !opts.readPlan) {
        reply(200, {
          kind: "error",
          code: "MODEL_NOT_CONFIGURED",
          message: opts.notConfiguredReason,
        });
        return;
      }
      try {
        const img = {
          data: b.data as string,
          mediaType: b.mediaType as "image/png" | "image/jpeg",
          width: b.width as number,
          height: b.height as number,
        };
        const reading = part ? await opts.readDrawing!(img) : await opts.readPlan!(img);
        reply(200, { kind: "reading", reading });
      } catch (e) {
        reply(200, {
          kind: "error",
          code: "MODEL_ERROR",
          message: (e instanceof Error ? e.message : String(e)).slice(0, 300),
        });
      }
      return;
    }
    if (req.url === "/v1/explain") {
      const ex = explainRequestSchema.safeParse(body);
      if (!ex.success) {
        reply(400, {
          kind: "error",
          code: "BAD_REQUEST",
          message: "request does not match the explain protocol",
        });
        return;
      }
      if (!opts.explain) {
        reply(200, {
          kind: "error",
          code: "MODEL_NOT_CONFIGURED",
          message: opts.notConfiguredReason,
        });
        return;
      }
      reply(200, await runExplain(ex.data, opts.explain, opts.model ?? "unknown"));
      return;
    }
    const parsed = agentTurnRequestSchema.safeParse(body);
    if (!parsed.success) {
      reply(400, {
        kind: "error",
        code: "BAD_REQUEST",
        message: "request does not match the agent protocol",
      });
      return;
    }
    const architectural = parsed.data.category === "architectural";
    if (architectural ? !opts.architect : !opts.generate) {
      const r: AgentTurnResponse = {
        kind: "error",
        code: "MODEL_NOT_CONFIGURED",
        message: opts.notConfiguredReason,
      };
      reply(200, r);
      return;
    }
    reply(
      200,
      architectural
        ? await runArchitectTurn(parsed.data, opts.architect!)
        : await runDesignTurn(parsed.data, opts.generate!),
    );
  });
}
