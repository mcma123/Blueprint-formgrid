/**
 * Engine commands a FORMGRID session may run inside a batch (ADR-002 §5).
 *
 * Geometry and parameter commands only. Anything that reads or writes files, runs
 * scripts, talks to the desktop app or changes preferences is refused: file I/O goes
 * through the session's own save/export/open methods, whose paths the worker generates.
 */
const ALLOWED_PREFIXES = ["parameters.", "solid.", "sketch."] as const;

const DENIED_PATTERN =
  /(^|\.)(export\w*|import\w*|save\w*|open\w*|load\w*|script\w*|plugin\w*|run\w*|exec\w*|library\w*)($|\.)/;

export function isCommandAllowed(id: string): boolean {
  if (!ALLOWED_PREFIXES.some((p) => id.startsWith(p))) return false;
  return !DENIED_PATTERN.test(id);
}

/** Formats an export may produce; verified end to end in Phase 0/1 (§20: nothing unverified). */
export const EXPORT_FORMATS = {
  step: { extension: "step", mime: "model/step" },
  glb: { extension: "glb", mime: "model/gltf-binary" },
  stl: { extension: "stl", mime: "model/stl" },
} as const;
export type CadExportFormat = keyof typeof EXPORT_FORMATS;
