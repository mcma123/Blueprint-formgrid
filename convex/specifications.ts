import { v } from "convex/values";
import {
  applyParameterEdits,
  CURRENT_SCHEMA_VERSION,
  LENGTH_UNITS,
  MECHANICAL_COMPONENT_TYPES,
  PARAMETER_GROUP,
  parseBuildingSpecification,
} from "@formgrid/design-schema";
import { mutation, query } from "./_generated/server";
import { appError, requireProject } from "./permissions";
import { checkSpecification, enqueueBuild, enqueueBuildingBuild, revisionSpec } from "./lib/build";

/** The specification behind the project's current revision (or the latest queued one). */
export const current = query({
  args: { projectId: v.id("projects") },
  handler: async (ctx, { projectId }) => {
    const { project } = await requireProject(ctx, projectId, "view");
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
    const { project, user } = await requireProject(ctx, args.projectId, "edit");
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
    return enqueueBuild(ctx, {
      project,
      spec: check.spec,
      source: "manual",
      requestedBy: user._id,
    });
  },
});

/**
 * Edit parameters of the CURRENT revision from the properties panel (2.2): the edits are
 * applied to that revision's specification (unit-aware), validated, and run as an in-place
 * modification of its model. `baseRevisionId` guards against editing a stale view.
 */
export const modifyParameters = mutation({
  args: {
    projectId: v.id("projects"),
    baseRevisionId: v.id("designRevisions"),
    edits: v.array(
      v.object({
        key: v.string(),
        value: v.union(v.number(), v.null()),
        unit: v.optional(v.string()),
      }),
    ),
  },
  handler: async (ctx, args) => {
    const { project, user } = await requireProject(ctx, args.projectId, "edit");
    if (project.currentRevisionId !== args.baseRevisionId) {
      throw appError(
        "INVALID_STATE",
        "the design changed since you opened these values; they were refreshed, check them and apply again",
      );
    }
    if (!args.edits.length) throw appError("INVALID_INPUT", "no parameter changed");
    const base = await revisionSpec(ctx, args.baseRevisionId);
    if (!base)
      throw appError("INVALID_STATE", "the current revision's specification is not readable");
    for (const e of args.edits) {
      if (!(e.key in PARAMETER_GROUP))
        throw appError("INVALID_INPUT", `unknown parameter "${e.key}"`);
      if (e.unit !== undefined && !(LENGTH_UNITS as readonly string[]).includes(e.unit)) {
        throw appError("INVALID_INPUT", `unknown unit "${e.unit}"`);
      }
      if (e.value !== null && !(Number.isFinite(e.value) && e.value > 0)) {
        throw appError("INVALID_INPUT", `${e.key} must be a number greater than zero`);
      }
    }
    const next = applyParameterEdits(
      base,
      args.edits.map((e) => ({
        key: e.key,
        value: e.value,
        ...(e.unit ? { unit: e.unit as (typeof LENGTH_UNITS)[number] } : {}),
      })),
    );
    next.requirements = [
      ...next.requirements.filter((r) => r.id !== "panel-edit"),
      {
        id: "panel-edit",
        text: `Edited in the properties panel: ${args.edits
          .map(
            (e) =>
              `${e.key}=${e.value === null ? "removed" : `${e.value}${e.unit ? " " + e.unit : ""}`}`,
          )
          .join(", ")}`,
        kind: "dimensional",
        source: "user",
      },
    ];
    const check = checkSpecification(next);
    if (!check.ok) throw appError("INVALID_INPUT", check.issues.join("; "));
    return enqueueBuild(ctx, {
      project,
      spec: check.spec,
      source: "manual",
      requestedBy: user._id,
    });
  },
});

/**
 * Building form (Phase 3, no AI): a complete building specification for an architectural
 * project. The backend validates it (schema, overlaps, connectivity, openings on walls) before
 * the IfcOpenShell worker is asked to build anything.
 */
export const submitBuilding = mutation({
  args: { projectId: v.id("projects"), spec: v.any() },
  handler: async (ctx, args) => {
    const { project, user } = await requireProject(ctx, args.projectId, "edit");
    if (project.category !== "architectural")
      throw appError("INVALID_INPUT", "building specifications belong to architectural projects");
    const parsed = parseBuildingSpecification(args.spec);
    if (!parsed.ok)
      throw appError(
        "INVALID_INPUT",
        parsed.issues
          .map((i) => `${i.path}: ${i.message}`)
          .join("; ")
          .slice(0, 1500),
      );
    if (parsed.spec.unresolvedQuestions.some((q) => q.blocking))
      throw appError("INVALID_INPUT", "the specification still has blocking questions");
    return enqueueBuildingBuild(ctx, {
      project,
      spec: parsed.spec,
      source: "manual",
      requestedBy: user._id,
    });
  },
});

/**
 * A complete mechanical specification (API path, §19): single parts or assemblies (Phase 4).
 * The same deterministic gate as every other source runs before anything is queued.
 */
export const submitSpec = mutation({
  args: { projectId: v.id("projects"), spec: v.any() },
  handler: async (ctx, args) => {
    const { project, user } = await requireProject(ctx, args.projectId, "edit");
    if (project.category === "architectural")
      throw appError("INVALID_INPUT", "architectural projects take a building specification");
    const check = checkSpecification(args.spec);
    if (!check.ok) throw appError("INVALID_INPUT", check.issues.join("; ").slice(0, 1500));
    return enqueueBuild(ctx, {
      project,
      spec: check.spec,
      source: "manual",
      requestedBy: user._id,
    });
  },
});
