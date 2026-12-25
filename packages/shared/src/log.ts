/**
 * Structured logging (Phase 5, 5.5.1): one JSON object per line, the same shape in every
 * service — {ts, level, service, msg, ...fields}. Secrets never reach the log: fields whose
 * name looks like a credential are replaced, and API-key-shaped strings are masked anywhere.
 * Runtime-neutral (console only), so the workers, agent, API and Convex can all use it.
 */
export type LogLevel = "debug" | "info" | "warn" | "error";
export type LogFields = Record<string, unknown>;

export interface Logger {
  debug(msg: string, fields?: LogFields): void;
  info(msg: string, fields?: LogFields): void;
  warn(msg: string, fields?: LogFields): void;
  error(msg: string, fields?: LogFields): void;
  child(fields: LogFields): Logger;
}

const SECRET_KEY = /secret|token|password|passwd|authorization|api[-_]?key|cookie|signature/i;
const SECRET_VALUE =
  /\b(sk-(?:or|ant|proj)-[A-Za-z0-9_-]{8,}|AKIA[0-9A-Z]{16}|ghp_[A-Za-z0-9]{20,}|Bearer\s+[A-Za-z0-9._-]{12,})/g;
const ORDER: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

export function redact(value: unknown, depth = 0): unknown {
  if (typeof value === "string") return value.replace(SECRET_VALUE, "[redacted]");
  if (value instanceof Error) {
    const code = (value as { code?: unknown }).code;
    return {
      name: value.name,
      message: redact(value.message),
      ...(code !== undefined ? { code } : {}),
      stack: value.stack ? redact(value.stack.split("\n").slice(0, 6).join("\n")) : undefined,
    };
  }
  if (Array.isArray(value))
    return depth > 4 ? "[…]" : value.slice(0, 50).map((v) => redact(v, depth + 1));
  if (value && typeof value === "object") {
    if (depth > 4) return "[…]";
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value))
      out[k] = SECRET_KEY.test(k) ? "[redacted]" : redact(v, depth + 1);
    return out;
  }
  return value;
}

export function createLogger(
  service: string,
  base: LogFields = {},
  opts: { level?: LogLevel; write?: (line: string, level: LogLevel) => void } = {},
): Logger {
  const min = ORDER[opts.level ?? "info"];
  const write =
    opts.write ??
    ((line: string, level: LogLevel) =>
      level === "error" || level === "warn" ? console.error(line) : console.log(line));
  const emit = (level: LogLevel, msg: string, fields?: LogFields) => {
    if (ORDER[level] < min) return;
    const rec = {
      ts: new Date().toISOString(),
      level,
      service,
      msg: redact(msg),
      ...(redact({ ...base, ...fields }) as LogFields),
    };
    write(JSON.stringify(rec), level);
  };
  return {
    debug: (m, f) => emit("debug", m, f),
    info: (m, f) => emit("info", m, f),
    warn: (m, f) => emit("warn", m, f),
    error: (m, f) => emit("error", m, f),
    child: (f) => createLogger(service, { ...base, ...f }, opts),
  };
}
