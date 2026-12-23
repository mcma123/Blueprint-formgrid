# @formgrid/agent-tools

Empty on purpose in Phase 1. The agent needs no tool calls: it returns a typed draft
(`design-schema/agent-protocol.ts`) and the backend queues the CAD job. Tools arrive when the
agent needs to read revisions or measurements itself (Phase 2+). Raw MCP is never exposed to it.
