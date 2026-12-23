import { v } from "convex/values";
import { CURRENT_SCHEMA_VERSION, MECHANICAL_COMPONENT_TYPES } from "@formgrid/design-schema";
import { mutation, query } from "./_generated/server";
import { appError, requireProject } from "./permissions";
import { checkSpecification, enqueueBuild } from "./lib/build";

/** The specification behind the project's current revision (or the latest queued one). */
export const current = query({
  args: { projectId: v.id("projects") },
  handler: async (ctx, { projectId }) => {
    const { project } = await requireProject(ctx, projectId);
    if (project.currentRevisionId) {
      const rev = await ctx.db.get(project.currentRevisionId);
      if (rev) return await ctx.db.get(rev.specificationId);
    }
    return await ctx.db
      .query("designSpecifications")
      .withIndex("by_project", (q) => q.eq("projectId", projectId))
      .order("desc")
      .first();
  },
});

/**
 * Manual path (no AI): the user fills in the parameters of a supported part type.
 * The same deterministic gate and the same engine pipeline as the agent path run.
 */
export const submitManual = mutation({
  args: {
    projectId: v.id("projects"),
    componentType: v.string(),
    name: v.optional(v.string()),
    parameters: v.record(v.string(), v.number()),
  },
  handler: async (ctx, args) => {
    const { project } = await requireProject(ctx, args.projectId);
    if (!(MECHANICAL_COMPONENT_TYPES as readonly string[]).includes(args.componentType)) {
      throw appError("INVALID_INPUT", `unsupported part type "${args.componentType}"`);
    }
    const parameters: Record<string, unknown> = {};
    for (const [k, value] of Object.entries(args.parameters)) {
      parameters[k] = k === "ventSlotCount" ? { kind: "count", value } : value;
    }
    const check = checkSpecification({
      schemaVersion: CURRENT_SCHEMA_VERSION,
      projectType: project.category === "architectural" ? "mechanical" : project.category,
      name: args.name ?? project.name,
      units: "mm",
      components: [{ id: "part", type: args.componentType, name: args.name ?? "Part", parameters }],
      requirements: [
        {
          id: "manual",
          text: `Manual parameters: ${Object.entries(args.parameters)
            .map(([k, val]) => `${k}=${val}`)
            .join(", ")}`,
          kind: "dimensional",
          source: "user",
        },
      ],
      requiredExports: ["native_design", "step", "glb"],
    });
    if (!check.ok) throw appError("INVALID_INPUT", check.issues.join("; "));
    return enqueueBuild(ctx, { project, spec: check.spec, source: "manual" });
  },
});
