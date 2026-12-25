/**
 * Probe the vision plan reader on one image (Train mode, 7.1.3). Calls the configured model
 * directly; prints the reading. Usage: tsx infrastructure/scripts/probe-plan-reader.ts plan.png [--part]
 */
import { readFileSync } from "node:fs";
import { createMastraDrawingReader, createMastraPlanReader } from "../../apps/agent/src/planReader.js";
process.env.MASTRA_TELEMETRY_DISABLED ??= "1";
const file = process.argv[2]!;
const buf = readFileSync(file);
const width = buf.readUInt32BE(16);
const height = buf.readUInt32BE(20);
const model = process.env.TRAIN_VISION_MODEL ?? process.env.AGENT_MODEL!;
const t0 = Date.now();
const read = process.argv[3] === "--part" ? createMastraDrawingReader(model) : createMastraPlanReader(model);
const r = await read({ data: buf.toString("base64"), mediaType: "image/png", width, height });
console.log(JSON.stringify({ model, ms: Date.now() - t0, ...r }, null, 1));
