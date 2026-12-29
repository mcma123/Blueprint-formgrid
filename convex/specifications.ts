import { v } from "convex/values";
import {
  applyComponentEdits,
  applyParameterEdits,
  describeComponentEdits,
  type ComponentEdit,
  CURRENT_SCHEMA_VERSION,
  LENGTH_UNITS,
  MECHANICAL_COMPONENT_TYPES,
  PARAMETER_GROUP,
  parseAnyBuilding,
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

const axis = v.union(v.literal("X"), v.literal("Y"), v.literal("Z"));
const angle = v.union(v.literal(0), v.literal(90), v.literal(180), v.literal(270));
const unitArg = v.optional(v.string());
const canvasEdit = v.union(
  v.object({
    componentId: v.string(),
    op: v.literal("param"),
    key: v.string(),
    value: v.union(v.number(), v.null()),
    unit: unitArg,
  }),
  v.object({
    componentId: v.string(),
    op: v.literal("placement"),
    position: v.optional(v.array(v.number())),
    unit: unitArg,
    rotation: v.optional(v.union(v.object({ axis, angleDeg: angle }), v.null())),
  }),
  v.object({ componentId: v.string(), op: v.literal("quantity"), quantity: v.number() }),
  v.object({ componentId: v.string(), op: v.literal("form"), operations: v.array(v.any()) }),
);

/**
 * Canvas edits (Phase 8): handles on the 3D model, typed dimensions, assembly moves and BOM
 * quantities, sent as one batch against the revision the user was looking at. The same gate as
 * every other source (checkSpecification) runs before the CAD worker rebuilds the design.
 */
export const applyCanvasEdits = mutation({
  args: {
    projectId: v.id("projects"),
    baseRevisionId: v.id("designRevisions"),
    edits: v.array(canvasEdit),
  },
  handler: async (ctx, args) => {
    const { project, user } = await requireProject(ctx, args.projectId, "edit");
    if (project.category === "architectural")
      throw appError("INVALID_INPUT", "building plans are edited with the floor-plan editor");
    if (project.currentRevisionId !== args.baseRevisionId)
      throw appError(
        "INVALID_STATE",
        "the design changed since you started editing; your edits were kept, check them and apply again",
      );
    if (!args.edits.length) throw appError("INVALID_INPUT", "no change to apply");
    if (args.edits.length > 100) throw appError("INVALID_INPUT", "too many edits in one batch");
    const edits: ComponentEdit[] = [];
    for (const e of args.edits) {
      if (
        (e.op === "param" || e.op === "placement") &&
        e.unit !== undefined &&
        !(LENGTH_UNITS as readonly string[]).includes(e.unit)
      )
        throw appError("INVALID_INPUT", `unknown unit "${e.unit}"`);
      if (e.op === "placement") {
        if (e.position && e.position.length !== 3)
          throw appError("INVALID_INPUT", "a position has three coordinates");
        edits.push({
          componentId: e.componentId,
          op: "placement",
          ...(e.position ? { position: e.position as [number, number, number] } : {}),
          ...(e.unit ? { unit: e.unit as (typeof LENGTH_UNITS)[number] } : {}),
          ...(e.rotation !== undefined ? { rotation: e.rotation } : {}),
        });
      } else if (e.op === "param") {
        edits.push({
          componentId: e.componentId,
          op: "param",
          key: e.key,
          value: e.value,
          ...(e.unit ? { unit: e.unit as (typeof LENGTH_UNITS)[number] } : {}),
        });
      } else if (e.op === "form") {
        edits.push({
          componentId: e.componentId,
          op: "form",
          operations: e.operations as unknown[],
        });
      } else edits.push(e);
    }
    const base = await revisionSpec(ctx, args.baseRevisionId);
    if (!base)
      throw appError("INVALID_STATE", "the current revision's specification is not readable");
    let next;
    try {
      next = applyComponentEdits(base, edits);
    } catch (e) {
      throw appError("INVALID_INPUT", e instanceof Error ? e.message : String(e));
    }
    next.requirements = [
      ...next.requirements.filter((r) => r.id !== "canvas-edit"),
      {
        id: "canvas-edit",
        text: `Edited on the canvas: ${describeComponentEdits(edits)}`.slice(0, 1000),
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
 * Floor-plan editor (Phase 8) and free-form building editor (Phase 10): the edited building
 * specification, either version, sent against the revision the user started from. A 1.0 base
 * may become 2.0 ("Make free-form"); a 2.0 building stays 2.0. Validated exactly like every
 * other building before IfcOpenShell rebuilds.
 */
export const modifyBuilding = mutation({
  args: {
    projectId: v.id("projects"),
    baseRevisionId: v.id("designRevisions"),
    spec: v.any(),
    summary: v.string(),
  },
  handler: async (ctx, args) => {
    const { project, user } = await requireProject(ctx, args.projectId, "edit");
    if (project.category !== "architectural")
      throw appError("INVALID_INPUT", "building specifications belong to architectural projects");
    if (project.currentRevisionId !== args.baseRevisionId)
      throw appError(
        "INVALID_STATE",
        "the building changed since you started editing; your edits were kept, check them and apply again",
      );
    const rev = await ctx.db.get(args.baseRevisionId);
    const baseDoc = rev ? await ctx.db.get(rev.specificationId) : null;
    const base = baseDoc ? parseAnyBuilding(baseDoc.spec) : null;
    if (!base?.ok)
      throw appError(
        "INVALID_STATE",
        "the current revision's building specification is not readable",
      );
    const parsed = parseAnyBuilding(args.spec);
    if (!parsed.ok)
      throw appError(
        "INVALID_INPUT",
        parsed.issues
          .map((i) => `${i.path}: ${i.message}`)
          .join("; ")
          .slice(0, 1500),
      );
    if (base.spec.schemaVersion === "2.0" && parsed.spec.schemaVersion !== "2.0")
      throw appError("INVALID_INPUT", "a free-form building stays free-form");
    if (
      parsed.spec.schemaVersion === base.spec.schemaVersion &&
      JSON.stringify(parsed.spec.building) === JSON.stringify(base.spec.building)
    )
      throw appError("INVALID_INPUT", "the plan has no changes");
    const summary = args.summary.replace(/\s+/g, " ").trim().slice(0, 400) || "plan edited";
    const prefix = parsed.spec.schemaVersion === "2.0" ? "Edited by hand:" : "Edited on the plan:";
    const spec = {
      ...parsed.spec,
      requirements: [
        ...parsed.spec.requirements.filter(
          (r) => !r.startsWith("Edited on the plan:") && !r.startsWith("Edited by hand:"),
        ),
        `${prefix} ${summary}`,
      ].slice(-50),
    };
    return enqueueBuildingBuild(ctx, {
      project,
      spec,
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
