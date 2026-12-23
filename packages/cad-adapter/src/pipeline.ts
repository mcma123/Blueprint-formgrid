import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import {
  hasBlockingQuestions,
  resolveMechanicalComponents,
  type DesignSpecification,
} from "@formgrid/design-schema";
import {
  validateMeasurements,
  type MeasuredCylinder,
  type ValidationReport,
} from "@formgrid/geometry-validation";
import type { CadExportFormat } from "./allowlist.js";
import type { EngineInfo } from "./engine.js";
import { CadError } from "./errors.js";
import type { CommandRegistry } from "./schemas.js";
import { CadSession, type DesignInspection, type MeasureResult } from "./session.js";
import { translateComponent, type TranslatedDesign } from "./translator.js";

export interface ProducedFile {
  kind: "native" | CadExportFormat;
  path: string;
  bytes: number;
  sha256: string;
}

export interface BuildResult {
  translated: TranslatedDesign;
  measure: MeasureResult;
  inspection: DesignInspection;
  validation: ValidationReport;
  files: ProducedFile[];
  engineVersion: string;
}

export type BuildStage = "translating" | "modelling" | "validating" | "saving" | "exporting";

export interface BuildOptions {
  engine: EngineInfo;
  registry: CommandRegistry;
  /** Project-scoped folder; the engine may touch nothing else. */
  workDir: string;
  /** Used as the file base name, e.g. the revision id. */
  fileBase: string;
  spec: DesignSpecification;
  exports?: CadExportFormat[];
  meshQuality?: "standard" | "fine" | "finest";
  onStage?: (stage: BuildStage) => void | Promise<void>;
  callTimeoutMs?: number;
}

async function describeFile(kind: ProducedFile["kind"], path: string): Promise<ProducedFile> {
  const buf = await readFile(path);
  return {
    kind,
    path,
    bytes: buf.byteLength,
    sha256: createHash("sha256").update(buf).digest("hex"),
  };
}

/**
 * Spec → real engine model → measured → validated → saved (.sc) → exported.
 * Throws CadError with a precise code on any failure; never reports success it did not measure.
 */
export async function buildFromSpec(opts: BuildOptions): Promise<BuildResult> {
  await opts.onStage?.("translating");
  if (hasBlockingQuestions(opts.spec)) {
    throw new CadError("TRANSLATION_FAILED", "the specification still has blocking questions");
  }
  const resolved = resolveMechanicalComponents(opts.spec);
  if (!resolved.ok) {
    throw new CadError(
      "TRANSLATION_FAILED",
      resolved.issues.map((i) => `${i.path}: ${i.message}`).join("; "),
      resolved.issues,
    );
  }
  const translated = translateComponent(resolved.components[0]!);

  const session = await CadSession.start({
    engine: opts.engine,
    registry: opts.registry,
    workDir: opts.workDir,
    ...(opts.callTimeoutMs ? { callTimeoutMs: opts.callTimeoutMs } : {}),
  });
  try {
    await opts.onStage?.("modelling");
    await session.runBatch(translated.commands);

    await opts.onStage?.("validating");
    const inspection = await session.inspect();
    const broken = inspection.timeline.filter((f) => f.error);
    if (broken.length) {
      throw new CadError(
        "ENGINE_ERROR",
        `features failed: ${broken.map((f) => `${f.name}: ${f.error}`).join("; ")}`,
      );
    }
    const measure = await session.measure();
    const cylinders = translated.expected.holes.length
      ? (((await session.topology(translated.bodyName)) as { cylinders?: MeasuredCylinder[] })
          .cylinders ?? [])
      : undefined;
    const validation = validateMeasurements(translated.expected, measure.bodies, {}, cylinders);

    await opts.onStage?.("saving");
    const files: ProducedFile[] = [];
    const native = await session.save(opts.fileBase);
    files.push(await describeFile("native", native.path));

    await opts.onStage?.("exporting");
    for (const format of opts.exports ?? ["glb", "step"]) {
      const out = await session.export(opts.fileBase, format, opts.meshQuality ?? "standard");
      files.push(await describeFile(format, out.path));
    }
    return {
      translated,
      measure,
      inspection,
      validation,
      files,
      engineVersion: opts.engine.version,
    };
  } finally {
    await session.close();
  }
}
