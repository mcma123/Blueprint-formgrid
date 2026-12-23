// Mastra ships optional product telemetry; FORMGRID keeps it off unless explicitly enabled.
process.env.MASTRA_TELEMETRY_DISABLED ??= "1";

const { createMastraGenerator, DEFAULT_MODEL, modelReadiness } = await import("./designAgent.js");
const { createAgentServer } = await import("./server.js");
const { createMastraExplainer } = await import("./explainAgent.js");

const secret = process.env.AGENT_SECRET;
if (!secret || secret.length < 24) {
  console.error("AGENT_SECRET must be set (at least 24 characters).");
  process.exit(1);
}
const model = process.env.AGENT_MODEL ?? DEFAULT_MODEL;
const ready = modelReadiness(model, process.env);
const generate = ready.ok ? createMastraGenerator(model) : null;
const explain = ready.ok ? createMastraExplainer(model) : null;
const port = Number(process.env.AGENT_PORT ?? 3400);
createAgentServer({
  secret,
  generate,
  explain,
  model,
  notConfiguredReason: `No language model is configured: ${model} needs ${ready.envVar ?? "a provider key"} on the agent service. The manual parameter form still works.`,
}).listen(port, "127.0.0.1", () => {
  console.log(
    `formgrid agent on http://127.0.0.1:${port} model=${model} ${ready.ok ? "ready" : `NOT CONFIGURED (${ready.envVar} missing)`}`,
  );
});
