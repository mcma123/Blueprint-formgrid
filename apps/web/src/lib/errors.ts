import { ConvexError } from "convex/values";

/** Human-readable text for a backend error, keeping the machine code visible (§19). */
export function errorText(e: unknown): { code: string; message: string } {
  if (e instanceof ConvexError) {
    const d = e.data as { code?: string; message?: string } | string;
    if (typeof d === "object" && d)
      return { code: d.code ?? "ERROR", message: d.message ?? "Something went wrong" };
    return { code: "ERROR", message: String(d) };
  }
  if (e instanceof Error) {
    const m = /ConvexError: (\{.*\})/.exec(e.message);
    if (m) {
      try {
        const d = JSON.parse(m[1]!) as { code?: string; message?: string };
        return { code: d.code ?? "ERROR", message: d.message ?? e.message };
      } catch {
        /* fall through */
      }
    }
    return {
      code: "ERROR",
      message: e.message.replace(/^\[Request ID: [^\]]+\] /, "").slice(0, 400),
    };
  }
  return { code: "ERROR", message: String(e) };
}
