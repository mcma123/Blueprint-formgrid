// Mastra ships optional product telemetry; FORMGRID keeps it off unless explicitly enabled.
process.env.MASTRA_TELEMETRY_DISABLED ??= "1";

const { createMastraGenerator, DEFAULT_MODEL, modelReadiness } = await import("./designAgent.js");
const { createAgentServer } = await import("./server.js");
const { createMastraExplainer } = await import("./explainAgent.js");
const { createMastraArchitect } = await import("./architectAgent.js");
const { createMastraDrawingReader, createMastraPlanReader } = await import("./planReader.js");

const { createLogger } = await import("@formgrid/shared");
const logger = createLogger("agent");

const secret = process.env.AGENT_SECRET;
if (!secret || secret.length < 24) {
  logger.error("AGENT_SECRET must be set (at least 24 characters)");
  process.exit(1);
}
const model = process.env.AGENT_MODEL ?? DEFAULT_MODEL;
const ready = modelReadiness(model, process.env);
const generate = ready.ok ? createMastraGenerator(model) : null;
const explain = ready.ok ? createMastraExplainer(model) : null;
const architect = ready.ok ? createMastraArchitect(model) : null;
// Train mode reads plan images with TRAIN_VISION_MODEL, else the main model (it must accept images).
const visionModel = process.env.TRAIN_VISION_MODEL ?? model;
const visionReady = modelReadiness(visionModel, process.env).ok;
const readPlan = visionReady ? createMastraPlanReader(visionModel) : null;
const readDrawing = visionReady ? createMastraDrawingReader(visionModel) : null;
const port = Number(process.env.AGENT_PORT ?? 3400);
createAgentServer({
  secret,
  generate,
  explain,
  architect,
  readPlan,
  readDrawing,
  model,
  logger,
  notConfiguredReason: `No language model is configured: ${model} needs ${ready.envVar ?? "a provider key"} on the agent service. The manual parameter and building forms still work.`,
}).listen(port, process.env.AGENT_BIND ?? "127.0.0.1", () => {
  logger.info("listening", {
    url: `http://${process.env.AGENT_BIND ?? "127.0.0.1"}:${port}`,
    model,
    modelReady: ready.ok,
    ...(ready.ok ? {} : { missing: ready.envVar }),
  });
});
