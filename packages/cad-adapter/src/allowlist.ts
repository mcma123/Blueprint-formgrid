/**
 * Engine commands a FORMGRID session may run (ADR-002 §5).
 *
 * Geometry, parameter and drawing-authoring commands only, plus the few Phase 2 edits
 * (removing whole features, assigning a library material, naming the design). Anything that
 * reads or writes files, runs scripts, talks to the desktop app, prints or changes
 * preferences is refused here. File I/O goes through the session's own typed methods, whose
 * paths the worker generates inside the job's work dir.
 *
 * Commands are only ever built by the deterministic translator and drawing generator; the
 * LLM never writes engine commands. This list is defence in depth on top of that.
 */
const ALLOWED_PREFIXES = ["parameters.", "solid.", "sketch.", "drawing."] as const;

const ALLOWED_EXACT = new Set([
  "timeline.delete",
  "material.assign",
  "material.list",
  "component.rename",
  // Assemblies (Phase 4): each part in its own component, placed, checked for interference.
  "component.create",
  "component.activate.parent",
  "component.list",
  "occurrence.move",
  "inspect.interference",
  "assembly.mass_properties",
  "joint.as_built",
  "joint.list",
]);

const DENIED_PATTERN =
  /(^|\.|_)(export\w*|import\w*|save\w*|open\w*|load\w*|script\w*|plugin\w*|run\w*|exec\w*|library\w*|print\w*|logo|image\w*|replace_model|template\w*|insert_\w+)($|\.|_)/;

export function isCommandAllowed(id: string): boolean {
  if (DENIED_PATTERN.test(id)) return false;
  return ALLOWED_EXACT.has(id) || ALLOWED_PREFIXES.some((p) => id.startsWith(p));
}

/** Model formats an export may produce; each verified end to end before it is listed (§20). */
export const EXPORT_FORMATS = {
  step: { extension: "step", mime: "model/step" },
  glb: { extension: "glb", mime: "model/gltf-binary" },
  stl: { extension: "stl", mime: "model/stl" },
  // Phase 4 (4.9): written by the engine's export tool, each signature-checked before it is stored.
  iges: { extension: "igs", mime: "model/iges" },
  obj: { extension: "obj", mime: "model/obj" },
  "3mf": { extension: "3mf", mime: "model/3mf" },
} as const;
export type CadExportFormat = keyof typeof EXPORT_FORMATS;

/** Drawing sheet formats (engine `drawing.export`), verified in Phase 2. */
export const DRAWING_FORMATS = {
  svg: { extension: "svg", mime: "image/svg+xml" },
  pdf: { extension: "pdf", mime: "application/pdf" },
  dxf: { extension: "dxf", mime: "image/vnd.dxf" },
} as const;
export type DrawingFormat = keyof typeof DRAWING_FORMATS;
