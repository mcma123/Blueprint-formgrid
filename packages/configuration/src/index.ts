import { z } from "zod";

/**
 * @formgrid/configuration: runtime configuration shared by every app.
 * The product name is configurable (FORMGRID is a working title): set PRODUCT_NAME.
 * Optional integrations default to OFF so the MVP never depends on them (§6.1, §16, §18).
 */

const flag = z
  .enum(["true", "false", "1", "0"])
  .default("false")
  .transform((v) => v === "true" || v === "1");

export const publicConfigSchema = z.object({
  PRODUCT_NAME: z.string().min(1).max(60).default("FORMGRID"),
  FEATURE_NEO4J: flag,
  FEATURE_APIFY: flag,
});

export type PublicConfig = z.output<typeof publicConfigSchema>;

/** Parse configuration from an env-like record. Throws with every problem listed if invalid. */
export function loadPublicConfig(env: Record<string, string | undefined>): PublicConfig {
  const result = publicConfigSchema.safeParse(env);
  if (!result.success) {
    const problems = result.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`Invalid configuration: ${problems}`);
  }
  return result.data;
}
