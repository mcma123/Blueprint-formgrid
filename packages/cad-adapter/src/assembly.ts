import { resolveMechanicalComponents } from "@formgrid/design-schema";
import { placeBox, validateAssembly, type EngineInterference } from "@formgrid/geometry-validation";
import { CadError } from "./errors.js";
import { engineMaterialName } from "./materials.js";
import {
  describeFile,
  exportCheck,
  type BuildOptions,
  type DesignResult,
  type Operation,
  type ProducedFile,
} from "./pipeline.js";
import { CadSession } from "./session.js";
import { translateComponent, type TranslatedDesign } from "./translator.js";

/**
 * Assemblies (Phase 4, §5.6): every part is built inside its own SolidCraft component from the
 * same verified recipes as single parts, then its occurrence is turned and moved into place.
 * The engine measures each part where it ended up and checks every pair for interference.
 * Assemblies are rebuilt from the specification on change (no in-place diff yet).
 */

export interface AssemblyPartResult {
  id: string;
  name: string;
  bodyName: string;
  quantity: number;
  occurrence: number;
  bboxMin: [number, number, number];
  bboxMax: [number, number, number];
  volumeMm3: number;
  material?: string;
  massG?: number;
}

export interface AssemblyResult extends DesignResult {
  assembly: {
    parts: AssemblyPartResult[];
    interferences: EngineInterference[];
    pairsChecked: number;
  };
}

const AXIS: Record<"X" | "Y" | "Z", [number, number, number]> = {
  X: [1, 0, 0],
  Y: [0, 1, 0],
  Z: [0, 0, 1],
};

export async function buildAssemblyFromSpec(opts: BuildOptions): Promise<AssemblyResult> {
  await opts.onStage?.("translating");
  const resolved = resolveMechanicalComponents(opts.spec);
  if (!resolved.ok)
    throw new CadError(
      "TRANSLATION_FAILED",
      resolved.issues.map((i) => `${i.path}: ${i.message}`).join("; "),
      resolved.issues,
    );
  const parts = resolved.components.map((c) => ({ c, t: translateComponent(c) }));
  const recipe: TranslatedDesign = {
    commands: [],
    commandGroups: [],
    parameters: parts.flatMap((p) => p.t.parameters),
    bodyName: parts.map((p) => p.t.bodyName).join(", "),
    expected: { ...parts[0]!.t.expected, holes: [] },
  };
  const session = await CadSession.start({
    engine: opts.engine,
    registry: opts.registry,
    workDir: opts.workDir,
    ...(opts.callTimeoutMs ? { callTimeoutMs: opts.callTimeoutMs } : {}),
  });
  const operations: Operation[] = [];
  const run = async <T>(command: string, params: Record<string, unknown>): Promise<T> => {
    operations.push({ command, params });
    recipe.commands.push({ command, params });
    recipe.commandGroups.push("body");
    return session.command<T>(command, params);
  };
  try {
    await opts.onStage?.("modelling");
    const placed: AssemblyPartResult[] = [];
    const materials: { part: string; state: "assigned" | "unknown" | "none"; name?: string }[] = [];
    for (const { c, t } of parts) {
      const created = await run<{ occurrence: number }>("component.create", { name: t.bodyName });
      const batch = await session.runBatch(t.commands);
      operations.push(...t.commands);
      recipe.commands.push(...t.commands);
      recipe.commandGroups.push(...t.commandGroups);
      if (!batch.ok)
        throw new CadError(
          "ENGINE_ERROR",
          `building ${c.name} failed at ${batch.failed?.command}: ${batch.failed?.error}`,
        );
      await run("component.activate.parent", {});
      const rot = c.placement?.rotation;
      if (rot && rot.angleDeg !== 0)
        await run("occurrence.move", {
          occurrence: created.occurrence,
          // The design's first part is grounded; moving it needs explicit consent.
          move_grounded: true,
          axis: AXIS[rot.axis],
          angle: (rot.angleDeg * Math.PI) / 180,
          origin: [0, 0, 0],
        });
      const pos = c.placement?.position;
      if (pos && pos.some((v) => v !== 0))
        await run("occurrence.move", {
          occurrence: created.occurrence,
          move_grounded: true,
          translate: pos,
        });
      const spec = opts.spec.components.find((x) => x.id === c.id);
      const mat = spec?.materialId
        ? opts.spec.materials.find((m) => m.id === spec.materialId)
        : undefined;
      const engineName = mat ? engineMaterialName(mat.name) : null;
      if (engineName) await run("material.assign", { bodies: t.bodyName, material: engineName });
      materials.push(
        mat
          ? engineName
            ? { part: c.name, state: "assigned", name: engineName }
            : { part: c.name, state: "unknown", name: mat.name }
          : { part: c.name, state: "none" },
      );
      const box = placeBox(t.expected.bboxMin, t.expected.bboxMax, c.placement);
      placed.push({
        id: c.id,
        name: c.name,
        bodyName: t.bodyName,
        quantity: c.quantity,
        occurrence: created.occurrence,
        bboxMin: box.min,
        bboxMax: box.max,
        volumeMm3: t.expected.volumeMm3,
        ...(engineName ? { material: engineName } : {}),
      });
    }

    await opts.onStage?.("validating");
    const inspection = await session.inspect();
    const measure = await session.measure();
    for (const p of placed) {
      const d = (await session.measureBody(p.bodyName)).bodies[0];
      if (p.material && d?.mass_g !== undefined) p.massG = d.mass_g;
    }
    const interference = await session.command<{
      interferences: EngineInterference[];
      checked: number;
      budget_exceeded: boolean;
      pairs_intersected: number;
    }>("inspect.interference", {});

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

    const validation = validateAssembly({
      parts: placed.map((p) => ({
        id: p.id,
        name: p.name,
        bodyName: p.bodyName,
        bboxMin: p.bboxMin,
        bboxMax: p.bboxMax,
        volumeMm3: p.volumeMm3,
      })),
      bodies: measure.bodies,
      interferences: interference.interferences,
      pairsChecked: interference.pairs_intersected,
      interferenceComplete: !interference.budget_exceeded,
      failedFeatures: inspection.timeline
        .filter((f) => f.error)
        .map((f) => ({ name: f.name, error: String(f.error) })),
      exports: await Promise.all(files.map(exportCheck)),
      materials,
    });
    validation.findings.push({
      check: "drawing",
      severity: "info",
      message:
        "assembly drawings are not generated yet; each part's dimensions are in the model and the BOM",
    });
    const totalMass = placed.every((p) => p.massG !== undefined)
      ? placed.reduce((a, p) => a + (p.massG ?? 0), 0)
      : null;
    return {
      translated: recipe,
      operations,
      features: [],
      measure,
      detail: null,
      inspection,
      validation,
      drawing: null,
      files,
      material:
        totalMass !== null ? { name: "per part", massG: totalMass, densityGPerCm3: 0 } : null,
      engineVersion: opts.engine.version,
      assembly: {
        parts: placed,
        interferences: interference.interferences,
        pairsChecked: interference.pairs_intersected,
      },
    };
  } finally {
    await session.close();
  }
}
