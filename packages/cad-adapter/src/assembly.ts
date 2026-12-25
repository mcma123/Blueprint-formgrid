import { JOINT_DOF, resolveMechanicalComponents } from "@formgrid/design-schema";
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
import { makeDrawing, type DrawingResult } from "./drawing.js";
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

export interface AssemblyJointResult {
  id: string;
  name: string;
  type: string;
  a: string;
  b: string;
  /** Degrees of freedom the engine reports for part b after all joints. */
  dof: number | null;
  expectedDof: number;
}

export interface AssemblyResult extends DesignResult {
  assembly: {
    parts: AssemblyPartResult[];
    interferences: EngineInterference[];
    pairsChecked: number;
    joints: AssemblyJointResult[];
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

    // Joints (Phase 4): made where the parts are, so nothing moves; the engine reports DOF.
    const occurrenceOf = new Map(placed.map((p) => [p.id, p.occurrence]));
    const joints: AssemblyJointResult[] = [];
    const toMm: Record<string, number> = { mm: 1, cm: 10, m: 1000, in: 25.4, ft: 304.8 };
    for (const j of opts.spec.joints) {
      const made = await run<{ name: string }>("joint.as_built", {
        type: j.type,
        a: occurrenceOf.get(j.a)!,
        b: occurrenceOf.get(j.b)!,
        name: j.id,
        at: { frame: { origin: j.origin.map((v) => v * toMm[opts.spec.units]!), z: AXIS[j.axis] } },
      });
      joints.push({
        id: j.id,
        name: made.name,
        type: j.type,
        a: j.a,
        b: j.b,
        dof: null,
        expectedDof: JOINT_DOF[j.type] ?? 0,
      });
    }
    let jointErrors: string[] = [];
    if (joints.length) {
      const list = await session.command<{
        dof: { occurrence: number; dof: number }[];
        errors: unknown[];
        conflicts: unknown[];
        joints: { name: string; type: string }[];
      }>("joint.list", {});
      for (const j of joints) {
        j.dof = list.dof.find((d) => d.occurrence === occurrenceOf.get(j.b))?.dof ?? null;
        if (!list.joints.some((x) => x.name === j.name && x.type === j.type))
          jointErrors.push(`${j.id}: not in the engine's joint list`);
      }
      jointErrors = [
        ...jointErrors,
        ...list.errors.map((e) => JSON.stringify(e)),
        ...list.conflicts.map((c) => `conflict: ${JSON.stringify(c)}`),
      ];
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

    // Assembly drawing (4.9.2): standard views, section, title block and notes of the whole
    // assembly; per-part dimensions live in the parts' own measurements and the BOM.
    let drawing: DrawingResult | null = null;
    let drawingError: string | null = null;
    if (opts.drawing) {
      await opts.onStage?.("drawing");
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
      try {
        drawing = await makeDrawing(session, {
          ...opts.drawing,
          features: [],
          bboxMin: lo,
          bboxMax: hi,
          holes: [],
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
    if (joints.length) {
      const wrong = joints.filter(
        (j) => j.dof !== j.expectedDof && opts.spec.joints.filter((x) => x.b === j.b).length === 1,
      );
      const problems = [
        ...jointErrors,
        ...wrong.map(
          (j) =>
            `${j.id}: ${j.type} leaves ${j.b} ${j.dof ?? "?"} degrees of freedom, expected ${j.expectedDof}`,
        ),
      ];
      validation.findings.push(
        problems.length
          ? { check: "joints", severity: "error", message: problems.join("; ") }
          : {
              check: "joints",
              severity: "info",
              message: joints
                .map((j) => `${j.id}: ${j.type} ${j.a}–${j.b}, ${j.dof} DOF`)
                .join("; "),
            },
      );
      if (problems.length) validation.status = "validation_failed";
    }
    if (drawingError) {
      validation.findings.push({
        check: "drawing",
        severity: "warning",
        message: `the engine could not make the assembly drawing: ${drawingError}`,
      });
      if (validation.status === "geometry_validated")
        validation.status = "requires_engineering_review";
    } else if (drawing) {
      const bad = drawing.check.filter((c) => c.kind === "lost" || c.kind === "dangling");
      validation.findings.push(
        bad.length
          ? {
              check: "drawing",
              severity: "warning",
              message: bad.map((c) => `${c.kind}: ${c.why}`).join("; "),
            }
          : {
              check: "drawing",
              severity: "info",
              message:
                "assembly drawing: standard views and section of the whole assembly; part sizes are in the BOM",
            },
      );
    }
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
      drawing,
      files,
      material:
        totalMass !== null ? { name: "per part", massG: totalMass, densityGPerCm3: 0 } : null,
      engineVersion: opts.engine.version,
      assembly: {
        parts: placed,
        interferences: interference.interferences,
        pairsChecked: interference.pairs_intersected,
        joints,
      },
    };
  } finally {
    await session.close();
  }
}
