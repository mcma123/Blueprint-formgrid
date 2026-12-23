/**
 * Phase 2 against the REAL SolidCraft engine: in-place modification of a saved revision,
 * engine-made drawings, materials and whole-design validation (§12, §13, §14.2, §25).
 * Set FORMGRID_REQUIRE_ENGINE=1 (CI does) to fail instead of skip when the engine is missing.
 */
import { readFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import {
  applyParameterEdits,
  parseDesignSpecification,
  type DesignSpecification,
} from "@formgrid/design-schema";
import {
  buildFromSpec,
  CadError,
  CommandRegistry,
  locateEngine,
  modifyFromSpec,
  type DesignResult,
  type EngineInfo,
} from "../src/index.js";

const root = resolve(import.meta.dirname, "..");
const work = join(root, ".test-work", "phase2");
const cache = join(root, ".cache");

let engine: EngineInfo | undefined;
try {
  engine = await locateEngine();
} catch (e) {
  if (process.env.FORMGRID_REQUIRE_ENGINE === "1") throw e;
  console.warn(`SKIPPING engine tests: ${String(e)}`);
}

function spec(
  type: string,
  parameters: Record<string, unknown>,
  extra: Record<string, unknown> = {},
): DesignSpecification {
  const r = parseDesignSpecification({
    schemaVersion: "1.0",
    projectType: "mechanical",
    name: "Reference part",
    units: "mm",
    components: [{ id: "part", type, name: "Part", parameters, ...extra }],
    ...("materials" in extra ? { materials: extra.materials } : {}),
  });
  if (!r.ok) throw new Error(JSON.stringify(r.issues));
  return r.spec;
}

const drawing = (revision: number) => ({
  title: "Reference part",
  partNumber: "FG-TEST",
  revision,
  date: "2026-12-23",
  description: `Revision ${revision}`,
});

const finding = (r: DesignResult, check: string) =>
  r.validation.findings.find((f) => f.check === check);

describe.skipIf(!engine)("Phase 2 on the real engine", () => {
  let registry: CommandRegistry;
  beforeAll(async () => {
    await rm(work, { recursive: true, force: true });
    registry = await CommandRegistry.discover(engine!, cache);
  }, 180_000);

  const base = (dir: string) => ({ engine: engine!, registry, workDir: join(work, dir) });

  it("reference: plate with mounting holes, aluminium, with an engine drawing", async () => {
    const s = spec(
      "plate",
      { length: 100, width: 60, thickness: 5, holeDiameter: 6, holeSpacingX: 80, holeSpacingY: 40 },
      { materialId: "al", materials: [{ id: "al", name: "Aluminium", source: "user" }] },
    );
    const r = await buildFromSpec({
      ...base("plate"),
      fileBase: "rev1",
      spec: s,
      drawing: drawing(1),
    });
    expect(r.validation.status).toBe("geometry_validated");
    const volume = 100 * 60 * 5 - 4 * Math.PI * 9 * 5;
    expect(r.measure.total.volume_mm3).toBeCloseTo(volume, 6);
    expect(finding(r, "holePositions")?.severity).toBe("info");
    // Mass from the engine's own Aluminum density (2.7 g/cm³).
    expect(r.material?.name).toBe("Aluminum");
    expect(r.material!.massG).toBeCloseTo((volume / 1000) * 2.7, 6);
    // Every file verified, drawing included.
    const kinds = r.files.map((f) => f.kind).sort();
    expect(kinds).toEqual(
      [
        "drawing_dxf",
        "drawing_pdf",
        "drawing_svg",
        "drawing_svg_blueprint",
        "glb",
        "native",
        "step",
        "stl",
      ].sort(),
    );
    for (const k of kinds) expect(finding(r, `export.${k}`)?.severity, k).toBe("info");
    expect(r.drawing!.views).toBe(4); // front, side, top + section A–A
    expect(r.drawing!.section).toBe(true);
    expect(r.drawing!.dimensions).toBeGreaterThanOrEqual(4); // L, W, H, hole Ø
    const svg = await readFile(r.files.find((f) => f.kind === "drawing_svg")!.path, "utf8");
    expect(svg).toMatch(/<svg/);
    // Text is drawn as outlines; the engine tags each dimension group in the SVG.
    expect((svg.match(/data-kind="dimension"/g) ?? []).length).toBe(r.drawing!.dimensions);
    expect(finding(r, "drawing")?.severity).toBe("info");
  }, 240_000);

  it("modifies in place: increase the shaft diameter by 15 mm", async () => {
    const parent = spec("cylinder", { diameter: 20, height: 80 });
    const p = await buildFromSpec({ ...base("shaft"), fileBase: "rev1", spec: parent });
    const next = applyParameterEdits(parent, [{ key: "diameter", value: 35 }]);
    const r = await modifyFromSpec({
      ...base("shaft"),
      fileBase: "rev2",
      spec: next,
      parentSpec: parent,
      parentFileBase: "rev1",
      parentFeatures: p.features,
      drawing: drawing(2),
    });
    expect(r.validation.status).toBe("geometry_validated");
    expect(r.measure.total.volume_mm3).toBeCloseTo(Math.PI * 17.5 ** 2 * 80, 6);
    // The parent model was edited, not rebuilt: one open, one parameter set, no new features.
    expect(r.operations.map((o) => o.command)).toEqual(["open", "set_parameter"]);
    expect(r.features).toEqual(p.features);
  }, 240_000);

  it("modifies in place: add four mounting holes, then remove them", async () => {
    const plain = spec("plate", { length: 100, width: 60, thickness: 5 });
    const p = await buildFromSpec({ ...base("holes"), fileBase: "rev1", spec: plain });
    const holed = applyParameterEdits(plain, [
      { key: "holeDiameter", value: 4 },
      { key: "holeSpacingX", value: 80 },
      { key: "holeSpacingY", value: 40 },
    ]);
    const r2 = await modifyFromSpec({
      ...base("holes"),
      fileBase: "rev2",
      spec: holed,
      parentSpec: plain,
      parentFileBase: "rev1",
      parentFeatures: p.features,
    });
    expect(r2.validation.status).toBe("geometry_validated");
    expect(r2.measure.total.volume_mm3).toBeCloseTo(30000 - 4 * Math.PI * 4 * 5, 6);
    expect(r2.features.filter((f) => f.group === "holes")).toHaveLength(4);
    expect(r2.operations.filter((o) => o.command === "solid.hole")).toHaveLength(4);

    const r3 = await modifyFromSpec({
      ...base("holes"),
      fileBase: "rev3",
      spec: plain,
      parentSpec: holed,
      parentFileBase: "rev2",
      parentFeatures: r2.features,
      drawing: drawing(3),
    });
    expect(r3.validation.status).toBe("geometry_validated");
    expect(r3.measure.total.volume_mm3).toBeCloseTo(30000, 6);
    expect(r3.operations.map((o) => o.command)).toContain("timeline.delete");
    expect(r3.features.every((f) => f.group === "body")).toBe(true);
  }, 300_000);

  it("replaces the vent group when the slot count changes, and edits values in place", async () => {
    const encl = spec("enclosure", {
      length: 100,
      width: 75,
      height: 35,
      wallThickness: 2.5,
      ventSlotCount: { kind: "count", value: 6 },
      ventSlotWidth: 3,
      ventSlotHeight: 12,
    });
    const p = await buildFromSpec({ ...base("vents"), fileBase: "rev1", spec: encl });
    const next = applyParameterEdits(encl, [
      { key: "ventSlotCount", value: 4 },
      { key: "length", value: 130 },
    ]);
    // Parent feature map deliberately omitted: rebuilt from the deterministic recipe.
    const r = await modifyFromSpec({
      ...base("vents"),
      fileBase: "rev2",
      spec: next,
      parentSpec: encl,
      parentFileBase: "rev1",
    });
    expect(r.validation.status).toBe("geometry_validated");
    expect(r.features.filter((f) => f.group === "vents")).toHaveLength(8);
    const t = 2.5;
    const expected = 130 * 75 * 35 - (130 - 2 * t) * (75 - 2 * t) * (35 - t) - 2 * 4 * 3 * 12 * t;
    expect(r.measure.total.volume_mm3).toBeCloseTo(expected, 4);
    expect(p.features.filter((f) => f.group === "vents")).toHaveLength(12);
  }, 300_000);

  it("refuses a change of part type as a modification", async () => {
    const plate = spec("plate", { length: 10, width: 10, thickness: 2 });
    await buildFromSpec({ ...base("type"), fileBase: "rev1", spec: plate });
    const err = await modifyFromSpec({
      ...base("type"),
      fileBase: "rev2",
      spec: spec("cylinder", { diameter: 5, height: 5 }),
      parentSpec: plate,
      parentFileBase: "rev1",
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CadError);
    expect((err as CadError).code).toBe("MODIFICATION_UNSUPPORTED");
  }, 180_000);
});
