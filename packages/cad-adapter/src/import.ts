import { copyFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import { validateImport } from "@formgrid/geometry-validation";
import { CadError } from "./errors.js";
import {
  describeFile,
  exportCheck,
  type BuildOptions,
  type DesignResult,
  type ProducedFile,
} from "./pipeline.js";
import { CadSession } from "./session.js";

/**
 * Import (Phase 4, 4.9.1): a STEP, IGES, STL or OBJ file is copied into the job folder, read by
 * the engine (file.insert_step / file.insert_mesh), measured, saved as a native design and re-exported. There is no
 * specification to compare against, so the result is never "geometry validated": at best it
 * needs engineering review, with every measurement recorded.
 */
export const IMPORT_FORMATS = ["step", "stp", "igs", "iges", "stl", "obj", "dxf"] as const;
export type ImportFormat = (typeof IMPORT_FORMATS)[number];

export async function importFromFile(
  opts: Omit<BuildOptions, "spec"> & {
    sourcePath: string;
    format: ImportFormat;
    thickness?: number;
    bodyName?: string;
  },
): Promise<DesignResult> {
  if (!IMPORT_FORMATS.includes(opts.format))
    throw new CadError("UNSUPPORTED_FORMAT", `cannot import .${opts.format}`);
  await copyFile(opts.sourcePath, join(opts.workDir, `source.${opts.format}`));
  const session = await CadSession.start({
    engine: opts.engine,
    registry: opts.registry,
    workDir: opts.workDir,
    ...(opts.callTimeoutMs ? { callTimeoutMs: opts.callTimeoutMs } : {}),
  });
  try {
    await opts.onStage?.("modelling");
    let imported: unknown;
    if (opts.format === "dxf") {
      if (!opts.thickness || !(opts.thickness > 0))
        throw new CadError("UNSUPPORTED_FORMAT", "a DXF outline needs a thickness");
      imported = await session.importDxfOutline(
        await readFile(opts.sourcePath, "utf8"),
        opts.thickness,
        opts.bodyName ?? "Imported part",
      );
    } else imported = await session.importFile("source", opts.format);
    await opts.onStage?.("validating");
    const inspection = await session.inspect();
    const measure = await session.measure();
    if (!measure.bodies.length)
      throw new CadError("ENGINE_ERROR", "the imported file contains no bodies");
    await opts.onStage?.("saving");
    const files: ProducedFile[] = [];
    const native = await session.save(opts.fileBase);
    files.push(await describeFile("native", native.path));
    await opts.onStage?.("exporting");
    // A mesh (STL/OBJ) has no solid faces: STEP and IGES need a B-rep, so they are not offered.
    const mesh = ["stl", "obj"].includes(opts.format);
    const wanted = opts.exports ?? ["glb", "step", "stl"];
    const skipped: string[] = mesh ? wanted.filter((f) => f === "step" || f === "iges") : [];
    for (const format of wanted.filter((f) => !skipped.includes(f))) {
      const out = await session.export(opts.fileBase, format, opts.meshQuality ?? "standard");
      files.push(await describeFile(format, out.path));
    }
    const meshNote = skipped.length
      ? [
          {
            check: "exports",
            severity: "info" as const,
            message: `a mesh import has no solid faces, so ${skipped.map((f) => f.toUpperCase()).join(" and ")} are not produced (GLB, STL, OBJ and 3MF are)`,
          },
        ]
      : [];
    const validation = validateImport({
      format: opts.format,
      bodies: measure.bodies,
      exports: await Promise.all(files.map(exportCheck)),
    });
    validation.findings.push(...meshNote);
    const lo = [0, 1, 2].map((i) => Math.min(...measure.bodies.map((b) => b.bbox.min[i]!))) as [
      number,
      number,
      number,
    ];
    const hi = [0, 1, 2].map((i) => Math.max(...measure.bodies.map((b) => b.bbox.max[i]!))) as [
      number,
      number,
      number,
    ];
    return {
      translated: {
        commands: [{ command: "file.insert_step", params: { path: `source.${opts.format}` } }],
        commandGroups: ["body"],
        parameters: [],
        bodyName: measure.bodies.map((b) => b.name).join(", "),
        expected: {
          bboxMin: lo,
          bboxMax: hi,
          volumeMm3: measure.total.volume_mm3,
          bodyCount: 1,
          holes: [],
        },
      },
      operations: [
        {
          command: "file.insert_step",
          params: { path: `source.${opts.format}`, result: imported },
        },
      ],
      features: [],
      measure,
      detail: null,
      inspection,
      validation,
      drawing: null,
      files,
      material: null,
      engineVersion: opts.engine.version,
    };
  } finally {
    await session.close();
  }
}
