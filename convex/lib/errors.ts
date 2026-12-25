import type { Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";

/**
 * Error tracking (5.5.3): failures are grouped by service + code + a normalised message (ids,
 * numbers, paths and hex removed), with a count, first/last seen and one sample job.
 */
export function normalise(message: string): string {
  return message
    .replace(/[A-Za-z]:\\[^\s"']+|\/[^\s"']*\/[^\s"']+/g, "<path>")
    .replace(/\b[0-9a-f]{16,}\b/gi, "<hex>")
    .replace(/\b[a-z0-9]{24,40}\b/g, "<id>")
    .replace(/-?\d+(\.\d+)?/g, "<n>")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 300);
}

export async function recordError(
  ctx: MutationCtx,
  service: string,
  error: { code: string; message: string },
  jobId?: Id<"designJobs">,
): Promise<void> {
  const fingerprint = `${service}|${error.code}|${normalise(error.message)}`;
  const now = Date.now();
  const g = await ctx.db
    .query("errorEvents")
    .withIndex("by_fingerprint", (q) => q.eq("fingerprint", fingerprint))
    .unique();
  if (g) {
    await ctx.db.patch(g._id, {
      count: g.count + 1,
      lastSeen: now,
      message: error.message.slice(0, 1000),
      ...(jobId ? { sampleJobId: jobId } : {}),
    });
    return;
  }
  await ctx.db.insert("errorEvents", {
    service,
    code: error.code.slice(0, 64),
    fingerprint,
    message: error.message.slice(0, 1000),
    count: 1,
    firstSeen: now,
    lastSeen: now,
    ...(jobId ? { sampleJobId: jobId } : {}),
  });
}
