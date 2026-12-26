import { v } from "convex/values";
import type { Id } from "./_generated/dataModel";
import { mutation } from "./_generated/server";
import { appError, requireProject } from "./permissions";
import { audit } from "./lib/governance";
import { checkSpecification, enqueueBuild } from "./lib/build";

/**
 * Import an attachment as a part (Phase 4, 4.9.1): STEP, IGES, STL, OBJ, or a 2D DXF outline
 * extruded by a thickness. The specification records the source file; the CAD worker imports
 * it with the engine, measures it, saves it natively and re-exports it. An imported part has no
 * design intent to compare with, so its best status is "requires engineering review".
 * Buildings are imported in Train mode (floor plans and IFC).
 */
const FORMATS: Record<string, "step" | "iges" | "stl" | "obj" | "dxf"> = {
  step: "step",
  stp: "step",
  igs: "iges",
  iges: "iges",
  stl: "stl",
  obj: "obj",
  dxf: "dxf",
};

export const fromAttachment = mutation({
  args: {
    projectId: v.id("projects"),
    artifactId: v.id("artifacts"),
    thickness: v.optional(v.number()),
  },
  handler: async (ctx, a) => {
    const { user, project } = await requireProject(ctx, a.projectId, "edit");
    if (project.category === "architectural")
      throw appError("INVALID_INPUT", "buildings are imported in Train mode (floor plans and IFC)");
    const art = await ctx.db.get(a.artifactId);
    if (
      !art ||
      art.projectId !== project._id ||
      art.kind !== "attachment" ||
      art.status !== "ready"
    )
      throw appError("INVALID_INPUT", "the attachment is not ready or belongs to another project");
    const format = FORMATS[art.fileName.toLowerCase().split(".").pop() ?? ""];
    if (!format)
      throw appError(
        "INVALID_INPUT",
        "only STEP, IGES, STL, OBJ and DXF files can be imported as parts",
      );
    if (format === "dxf" && !(a.thickness && a.thickness > 0 && a.thickness <= 1000))
      throw appError("INVALID_INPUT", "a DXF outline needs a thickness between 0 and 1000 mm");
    const name = art.fileName.replace(/\.[^.]+$/, "").slice(0, 80) || "Imported part";
    const check = checkSpecification({
      schemaVersion: "1.0",
      projectType: "mechanical",
      name,
      units: "mm",
      components: [
        {
          id: "part",
          type: "imported",
          name,
          parameters: format === "dxf" ? { thickness: a.thickness } : {},
          source: {
            format,
            artifactId: art._id as Id<"artifacts">,
            storageKey: art.storageKey,
            fileName: art.fileName.slice(-200),
          },
        },
      ],
      assumptions: [
        {
          id: "a1",
          text: `geometry imported from ${art.fileName.slice(-120)}; no design intent to check it against`,
          source: "system",
        },
        ...(format === "dxf"
          ? [{ id: "a2", text: `the DXF outline is extruded ${a.thickness} mm`, source: "system" }]
          : []),
      ],
    });
    if (!check.ok) throw appError("INVALID_INPUT", check.issues.join("; "));
    const r = await enqueueBuild(ctx, {
      project,
      spec: check.spec,
      source: "manual",
      requestedBy: user._id,
    });
    await audit(ctx, {
      projectId: project._id,
      actorId: user._id,
      action: "import.part",
      detail: `${art.fileName.slice(-120)} (${format})`,
    });
    return r;
  },
});
