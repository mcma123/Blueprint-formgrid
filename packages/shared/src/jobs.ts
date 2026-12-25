/**
 * Design job lifecycle shared by Convex, the workers and the UI (§17).
 */
export const JOB_STATUSES = [
  "queued",
  "running",
  "validating",
  "exporting",
  "completed",
  "failed",
  "cancelled",
] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

export const TERMINAL_STATUSES: readonly JobStatus[] = ["completed", "failed", "cancelled"];

const TRANSITIONS: Record<JobStatus, readonly JobStatus[]> = {
  // queued → queued: a lease expired and the job is handed out again (bounded by maxAttempts).
  queued: ["running", "failed", "cancelled"],
  running: ["validating", "queued", "failed", "cancelled"],
  validating: ["exporting", "queued", "failed", "cancelled"],
  exporting: ["completed", "queued", "failed", "cancelled"],
  completed: [],
  failed: [],
  cancelled: [],
};

export function canTransition(from: JobStatus, to: JobStatus): boolean {
  return TRANSITIONS[from].includes(to);
}

export function isTerminal(s: JobStatus): boolean {
  return TERMINAL_STATUSES.includes(s);
}

/** Retry policy: infrastructure failures only, never design errors (ADR-004). */
export const MAX_JOB_ATTEMPTS = 2;
export const JOB_LEASE_MS = 3 * 60 * 1000;

/** Error codes that mean "the design is wrong", so retrying cannot help. */
export const NON_RETRYABLE_ERRORS = new Set([
  "TRANSLATION_FAILED",
  "MODIFICATION_UNSUPPORTED",
  "INVALID_PARAMS",
  "UNKNOWN_COMMAND",
  "COMMAND_NOT_ALLOWED",
  "COMMAND_DISABLED",
  "VALIDATION_FAILED",
  "UNSUPPORTED_FORMAT",
  "ENGINE_ERROR",
  // BIM worker (Phase 3): a spec the engine cannot build, or output outside the job folder,
  // fails the same way on every attempt.
  "SPEC_INVALID",
  "PATH_OUTSIDE_WORKROOT",
]);

/** Deterministic JSON (sorted keys) so equal requests hash equally. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
}

/** SHA-256 hex of the canonical form: the idempotency key of a design job. */
export async function idempotencyKey(parts: unknown): Promise<string> {
  const data = new TextEncoder().encode(canonicalJson(parts));
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
  return Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
}
