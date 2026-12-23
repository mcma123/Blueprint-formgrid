# @formgrid/agent

Mastra agent service (Phase 1). `POST /v1/turn` (bearer `AGENT_SECRET`, called only by Convex)
turns a project conversation into a small structured draft, converts it to a design
specification and validates it with `@formgrid/design-schema`. One bounded repair attempt;
never a loop. It never writes engine commands and never talks to the engine.

- Model: `AGENT_MODEL` (default `anthropic/claude-sonnet-5-5`), key from the provider's env var.
  Without a key every turn answers `MODEL_NOT_CONFIGURED` honestly.
- Mastra telemetry is disabled by default (`MASTRA_TELEMETRY_DISABLED=1`).
- Run: `pnpm --filter @formgrid/agent dev`. Tests use scripted drafts; they do not measure model quality.
