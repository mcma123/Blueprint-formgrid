import { createServer, type Server } from "node:http";
import { agentTurnRequestSchema, type AgentTurnResponse } from "@formgrid/design-schema";
import { runDesignTurn, type DraftGenerator } from "./designAgent.js";

export interface AgentServerOptions {
  secret: string;
  /** null when no model provider is configured: every turn then answers MODEL_NOT_CONFIGURED. */
  generate: DraftGenerator | null;
  notConfiguredReason: string;
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length || !a.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

/** POST /v1/turn (bearer secret, called only by the Convex backend) and GET /health. */
export function createAgentServer(opts: AgentServerOptions): Server {
  return createServer(async (req, res) => {
    const reply = (status: number, body: object) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (req.method === "GET" && req.url === "/health") {
      reply(200, { ok: true, modelConfigured: opts.generate !== null });
      return;
    }
    if (req.method !== "POST" || req.url !== "/v1/turn") {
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
      if (size > 1_000_000) {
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
    const parsed = agentTurnRequestSchema.safeParse(body);
    if (!parsed.success) {
      reply(400, {
        kind: "error",
        code: "BAD_REQUEST",
        message: "request does not match the agent protocol",
      });
      return;
    }
    if (!opts.generate) {
      const r: AgentTurnResponse = {
        kind: "error",
        code: "MODEL_NOT_CONFIGURED",
        message: opts.notConfiguredReason,
      };
      reply(200, r);
      return;
    }
    reply(200, await runDesignTurn(parsed.data, opts.generate));
  });
}
