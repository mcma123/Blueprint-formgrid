import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import {
  COUNT_PARAMETERS,
  componentMaterial,
  diffSpecifications,
  flattenRecipe,
  hasBlockingQuestions,
  resolveMechanicalComponents,
  type DesignSpecification,
  type FeatureGroup,
  type SpecDiff,
} from "@formgrid/design-schema";
import {
  validateDesign,
  type DesignConstraint,
  type DesignValidationReport,
  type MeasuredCylinder,
} from "@formgrid/geometry-validation";
import type { CadExportFormat } from "./allowlist.js";
import { makeDrawing, type DrawingFile, type DrawingResult, type FeatureRef } from "./drawing.js";
import type { EngineInfo } from "./engine.js";
import { CadError } from "./errors.js";
import { engineMaterialName } from "./materials.js";
import type { CommandRegistry, EngineCommand } from "./schemas.js";
import {
  CadSession,
  type BatchResult,
  type BodyDetail,
  type DesignInspection,
  type MeasureResult,
} from "./session.js";
import { translateComponent, type TranslatedDesign } from "./translator.js";

export type { FeatureRef } from "./drawing.js";

export interface ProducedFile {
  kind: "native" | CadExportFormat | DrawingFile["kind"];
  path: string;
  bytes: number;
  sha256: string;
}

/** One step this revision ran in the engine, as recorded for review (§5.8, 2.3.7). */
export interface Operation {
  command: string;
  params: unknown;
}

export interface DesignResult {
  /** The from-scratch recipe of this revision (reproduces it in an empty design). */
  translated: TranslatedDesign;
  /** What actually ran for this revision (a build runs the recipe; a modification, the diff). */
  operations: Operation[];
  features: FeatureRef[];
  diff?: SpecDiff;
  measure: MeasureResult;
  detail: BodyDetail | null;
  inspection: DesignInspection;
  validation: DesignValidationReport;
  drawing: DrawingResult | null;
  files: ProducedFile[];
  material: { name: string; massG: number; densityGPerCm3: number } | null;
  engineVersion: string;
}

export type BuildStage =
  "translating" | "modelling" | "validating" | "drawing" | "saving" | "exporting";

export interface DrawingInfo {
  title: string;
  partNumber: string;
  revision: number;
  date: string;
  description: string;
}

export interface BuildOptions {
  engine: EngineInfo;
  registry: CommandRegistry;
  /** Project-scoped folder; the engine may touch nothing else. */
  workDir: string;
  /** Used as the file base name. */
  fileBase: string;
  spec: DesignSpecification;
  exports?: CadExportFormat[];
  meshQuality?: "standard" | "fine" | "finest";
  onStage?: (stage: BuildStage) => void | Promise<void>;
  callTimeoutMs?: number;
  /** Title block data. Without it, no drawing is made. */
  drawing?: DrawingInfo;
  /** Imported parts (4.9.1): the source file, already downloaded into the job folder. */
  importSourcePath?: string;
}

export interface ModifyOptions extends BuildOptions {
  /** Base name of the parent's native file, already placed in `workDir`. */
  parentFileBase: string;
  parentSpec: DesignSpecification;
  /** Feature map stored with the parent; reconstructed from the recipe when absent. */
  parentFeatures?: FeatureRef[];
}

export async function describeFile(
  kind: ProducedFile["kind"],
  path: string,
): Promise<ProducedFile> {
  const buf = await readFile(path);
  return {
    kind,
    path,
    bytes: buf.byteLength,
    sha256: createHash("sha256").update(buf).digest("hex"),
  };
}

function translate(spec: DesignSpecification): TranslatedDesign {
  if (hasBlockingQuestions(spec)) {
    throw new CadError("TRANSLATION_FAILED", "the specification still has blocking questions");
  }
  const resolved = resolveMechanicalComponents(spec);
  if (!resolved.ok) {
    throw new CadError(
      "TRANSLATION_FAILED",
      resolved.issues.map((i) => `${i.path}: ${i.message}`).join("; "),
      resolved.issues,
    );
  }
  return translateComponent(resolved.components[0]!);
}

/** Feature ids the engine gave each feature command of a batch. */
function featuresFrom(batch: BatchResult, groups: FeatureGroup[], offset = 0): FeatureRef[] {
  const out: FeatureRef[] = [];
  batch.results.forEach((r, i) => {
    const f = r as { feature?: number; name?: string } | null;
    if (f && typeof f.feature === "number") {
      out.push({ group: groups[i + offset]!, id: f.feature, name: f.name ?? String(f.feature) });
    }
  });
  return out;
}

/**
 * Spec → real engine model → measured → validated → drawn → saved (.sc) → exported.
 * Throws CadError with a precise code on any failure; never reports success it did not measure.
 */
export async function buildFromSpec(opts: BuildOptions): Promise<DesignResult> {
  const only = opts.spec.components.length === 1 ? opts.spec.components[0] : undefined;
  if (only?.type === "imported") {
    // Imported part: geometry from its source file, measured and re-exported by the engine.
    if (!only.source || !opts.importSourcePath)
      throw new CadError("UNSUPPORTED_FORMAT", "the imported part's source file is missing");
    const t = only.parameters.thickness;
    const thickness =
      typeof t === "number"
        ? t
        : t && typeof t === "object" && "value" in t
          ? Number(t.value)
          : undefined;
    const { importFromFile } = await import("./import.js");
    const result = await importFromFile({
      ...opts,
      sourcePath: opts.importSourcePath,
      format: only.source.format,
      ...(thickness ? { thickness } : {}),
      bodyName: (only.name ?? "Imported part").slice(0, 60),
    });
    return result;
  }
  await opts.onStage?.("translating");
  const translated = translate(opts.spec);
  return withSession(opts, async (session) => {
    await opts.onStage?.("modelling");
    const batch = await session.runBatch(translated.commands);
    return {
      translated,
      operations: translated.commands,
      features: featuresFrom(batch, translated.commandGroups),
    };
  });
}

/**
 * Modify the parent revision's native design in place (§12: never a rebuild from scratch):
 * changed values are set as engine parameters, removed feature groups are deleted from the
 * timeline, new groups are added as one batch. A change of part type is not a modification.
 */
export async function modifyFromSpec(opts: ModifyOptions): Promise<DesignResult> {
  await opts.onStage?.("translating");
  const translated = translate(opts.spec);
  const parentT = translate(opts.parentSpec);
  const d = diffSpecifications(opts.parentSpec, opts.spec);
  if (!d.ok) throw new CadError("MODIFICATION_UNSUPPORTED", d.reason);
  const diff = d.diff;
  if (diff.typeChanged) {
    throw new CadError(
      "MODIFICATION_UNSUPPORTED",
      `changing a ${diff.fromType} into a ${diff.toType} is a new design, not a modification of this one`,
    );
  }

  return withSession(
    opts,
    async (session) => {
      await opts.onStage?.("modelling");
      const operations: Operation[] = [
        { command: "open", params: { file: `${opts.parentFileBase}.sc`, role: "parent revision" } },
      ];
      await session.open(opts.parentFileBase);
      const inspection = await session.inspect();
      const parentFeatures =
        opts.parentFeatures ?? reconstructFeatures(parentT, inspection.timeline);

      // A count change (vent slots) changes how many features exist: replace that group.
      const replaced = new Set<FeatureGroup>(
        diff.changed.filter((c) => COUNT_PARAMETERS.has(c.key)).map((c) => c.group),
      );
      const remove = new Set<FeatureGroup>([...diff.removedGroups, ...replaced]);
      const add = new Set<FeatureGroup>([...diff.addedGroups, ...replaced]);

      const gone = parentFeatures.filter((f) => remove.has(f.group));
      if (gone.length) {
        const params = { features: gone.map((f) => f.name) };
        await session.command("timeline.delete", params);
        operations.push({ command: "timeline.delete", params });
        for (const p of parentT.parameters.filter((x) => remove.has(x.group))) {
          await session.command("parameters.delete", { name: p.name });
          operations.push({ command: "parameters.delete", params: { name: p.name } });
        }
      }

      const byKey = new Map(translated.parameters.map((p) => [p.key, p]));
      for (const c of diff.changed) {
        if (remove.has(c.group) || COUNT_PARAMETERS.has(c.key)) continue;
        const p = byKey.get(c.key);
        if (!p) continue;
        const value = `${+p.valueMm.toFixed(6)} mm`;
        await session.setParameter(p.name, value);
        operations.push({ command: "set_parameter", params: { name: p.name, value } });
      }

      let added: FeatureRef[] = [];
      const idx = translated.commandGroups
        .map((g, i) => (add.has(g) ? i : -1))
        .filter((i) => i >= 0);
      if (idx.length) {
        const cmds = idx.map((i) => translated.commands[i]!);
        const batch = await session.runBatch(cmds);
        added = featuresFrom(
          batch,
          idx.map((i) => translated.commandGroups[i]!),
        );
        operations.push(...cmds);
      }
      return {
        translated,
        operations,
        features: [...parentFeatures.filter((f) => !remove.has(f.group)), ...added],
      };
    },
    diff,
  );
}

/**
 * For parents saved before feature maps were stored: the translator is deterministic, so the
 * nth feature command produced the nth timeline feature. Refuses when the counts disagree.
 */
function reconstructFeatures(
  t: TranslatedDesign,
  timeline: { id: number; name: string }[],
): FeatureRef[] {
  const featureCmds = t.commands
    .map((c, i) => ({ c, g: t.commandGroups[i]! }))
    .filter(({ c }) => !c.command.startsWith("parameters."));
  if (featureCmds.length !== timeline.length) {
    throw new CadError(
      "MODIFICATION_UNSUPPORTED",
      `the parent design has ${timeline.length} features but its recipe has ${featureCmds.length}; it cannot be modified safely`,
    );
  }
  return featureCmds.map(({ g }, i) => ({
    group: g,
    id: timeline[i]!.id,
    name: timeline[i]!.name,
  }));
}

async function withSession(
  opts: BuildOptions,
  model: (
    s: CadSession,
  ) => Promise<{ translated: TranslatedDesign; operations: Operation[]; features: FeatureRef[] }>,
  diff?: SpecDiff,
): Promise<DesignResult> {
  const session = await CadSession.start({
    engine: opts.engine,
    registry: opts.registry,
    workDir: opts.workDir,
    ...(opts.callTimeoutMs ? { callTimeoutMs: opts.callTimeoutMs } : {}),
  });
  try {
    const { translated, operations, features } = await model(session);

    // Material: only a library material the engine knows; never a guessed density.
    const wanted = componentMaterial(opts.spec);
    const engineName = wanted ? engineMaterialName(wanted.name) : null;
    if (engineName) {
      const params = { bodies: translated.bodyName, material: engineName };
      await session.command("material.assign", params);
      operations.push({ command: "material.assign", params });
    }

    await opts.onStage?.("validating");
    const inspection = await session.inspect();
    const measure = await session.measure();
    const cylinders = translated.expected.holes.length
      ? (((await session.topology(translated.bodyName)) as { cylinders?: MeasuredCylinder[] })
          .cylinders ?? [])
      : undefined;
    const detail = measure.bodies.length
      ? ((await session.measureBody(translated.bodyName)).bodies[0] ?? null)
      : null;
    const material =
      engineName && detail?.mass_g !== undefined
        ? {
            name: engineName,
            massG: detail.mass_g,
            densityGPerCm3: detail.density_g_cm3 ?? 0,
          }
        : null;

    let drawing: DrawingResult | null = null;
    let drawingError: string | null = null;
    if (opts.drawing) {
      await opts.onStage?.("drawing");
      const b = measure.bodies;
      const bboxMin = [0, 1, 2].map((i) => Math.min(...b.map((x) => x.bbox.min[i]!))) as [
        number,
        number,
        number,
      ];
      const bboxMax = [0, 1, 2].map((i) => Math.max(...b.map((x) => x.bbox.max[i]!))) as [
        number,
        number,
        number,
      ];
      const holes = measuredHoles(cylinders ?? []);
      try {
        drawing = await makeDrawing(session, {
          ...opts.drawing,
          features,
          bboxMin,
          bboxMax,
          holes,
          fileBase: opts.fileBase,
        });
      } catch (e) {
        if (e instanceof CadError && (e.code === "TIMEOUT" || e.code === "ENGINE_CRASHED")) throw e;
        drawingError = e instanceof Error ? e.message : String(e);
      }
    }

    await opts.onStage?.("saving");
    const files: ProducedFile[] = [];
    const designName = opts.drawing?.title
      .replace(/[^A-Za-z0-9 _-]/g, "")
      .trim()
      .slice(0, 60);
    const native = designName
      ? await session.saveNamed(opts.fileBase, designName)
      : await session.save(opts.fileBase);
    files.push(await describeFile("native", native.path));

    await opts.onStage?.("exporting");
    for (const format of opts.exports ?? ["glb", "step", "stl"]) {
      const out = await session.export(opts.fileBase, format, opts.meshQuality ?? "standard");
      files.push(await describeFile(format, out.path));
    }
    for (const f of drawing?.files ?? []) files.push(await describeFile(f.kind, f.path));

    const resolved = resolveMechanicalComponents(opts.spec);
    const specParameters = resolved.ok ? flattenRecipe(resolved.components[0]!.recipe) : {};
    const validation = validateDesign({
      expected: translated.expected,
      bodies: measure.bodies,
      cylinders,
      specParameters,
      expectedEngineParameters: translated.parameters,
      engineParameters: inspection.params,
      engineUnits: inspection.units,
      failedFeatures: inspection.timeline
        .filter((f) => f.error)
        .map((f) => ({ name: f.name, error: String(f.error) })),
      constraints: opts.spec.constraints as DesignConstraint[],
      exports: await Promise.all(files.map(exportCheck)),
      drawing: drawing ? drawing.check : undefined,
      material: material
        ? { state: "assigned", name: material.name, massG: material.massG }
        : wanted
          ? { state: "unknown", name: wanted.name }
          : { state: "none" },
    });
    if (drawingError) {
      validation.findings.push({
        check: "drawing",
        severity: "warning",
        message: `the engine could not make the drawing: ${drawingError}`,
      });
      if (validation.status === "geometry_validated")
        validation.status = "requires_engineering_review";
    }
    if (drawing?.notes.length) {
      validation.findings.push({
        check: "drawing.notes",
        severity: "info",
        message: drawing.notes.join("; "),
      });
    }

    return {
      translated,
      operations,
      features,
      ...(diff ? { diff } : {}),
      measure,
      detail,
      inspection,
      validation,
      drawing,
      files,
      material,
      engineVersion: opts.engine.version,
    };
  } finally {
    await session.close();
  }
}

/** Distinct vertical cylinders (through holes) as centre and diameter, rounded to 1 µm. */
function measuredHoles(cyl: MeasuredCylinder[]): { x: number; y: number; diameter: number }[] {
  const seen = new Map<string, { x: number; y: number; diameter: number }>();
  for (const c of cyl) {
    if (Math.abs(Math.abs(c.axis[2]) - 1) > 1e-9) continue;
    const h = {
      x: Math.round(c.origin[0] * 1000) / 1000,
      y: Math.round(c.origin[1] * 1000) / 1000,
      diameter: Math.round(c.radius * 2000) / 1000,
    };
    seen.set(`${h.x},${h.y},${h.diameter}`, h);
  }
  return [...seen.values()].sort((a, b) => a.x - b.x || a.y - b.y);
}

export async function exportCheck(f: ProducedFile) {
  const buf = await readFile(f.path);
  return {
    kind: f.kind,
    head: new Uint8Array(buf.subarray(0, 512)),
    tail: new Uint8Array(buf.subarray(Math.max(0, buf.byteLength - 64))),
    bytes: buf.byteLength,
  };
}

export type { EngineCommand };
