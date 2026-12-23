/**
 * Builds the landing-page demo assets WITH THE REAL ENGINE (no hand-made models):
 * apps/web/public/demo/<id>.glb, <id>.png and catalog.json (spec, measurements, engine version).
 * Usage: pnpm demo:assets
 */
import { copyFile, mkdir, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseDesignSpecification } from "@formgrid/design-schema";
import { buildFromSpec, CadSession, CommandRegistry, locateEngine } from "@formgrid/cad-adapter";

const root = resolve(import.meta.dirname, "../..");
const out = join(root, "apps/web/public/demo");
const work = join(root, ".data/demo-work");

const demos = [
  {
    id: "pi4-enclosure",
    title: "Raspberry Pi 4 enclosure",
    category: "electronics_enclosure",
    label: "Electronics",
    brief: "Design an enclosure for a Raspberry Pi 4 with ventilation and mounting holes.",
    type: "enclosure",
    parameters: {
      length: 100,
      width: 75,
      height: 35,
      wallThickness: 2.5,
      holeDiameter: 2.7,
      holeSpacingX: 58,
      holeSpacingY: 49,
      ventSlotCount: 6,
      ventSlotWidth: 3,
      ventSlotHeight: 12,
    },
  },
  {
    id: "controller-housing",
    title: "Conveyor controller housing",
    category: "industrial_machinery",
    label: "Industrial machinery",
    brief:
      "A 160 × 90 × 60 mm housing for a conveyor motor controller, 3 mm walls, M4 mounting holes and side vents.",
    type: "enclosure",
    parameters: {
      length: 160,
      width: 90,
      height: 60,
      wallThickness: 3,
      holeDiameter: 4.5,
      holeSpacingX: 130,
      holeSpacingY: 60,
      ventSlotCount: 10,
      ventSlotWidth: 4,
      ventSlotHeight: 24,
    },
  },
  {
    id: "sensor-plate",
    title: "Sensor mounting plate",
    category: "mechanical",
    label: "Mechanical",
    brief:
      "A 120 × 80 mm plate, 6 mm thick, with four M5 clearance holes on a 100 × 60 mm pattern.",
    type: "plate",
    parameters: {
      length: 120,
      width: 80,
      thickness: 6,
      holeDiameter: 5.5,
      holeSpacingX: 100,
      holeSpacingY: 60,
    },
  },
  {
    id: "roller-blank",
    title: "Conveyor roller blank",
    category: "mechanical",
    label: "Mechanical",
    brief: "A Ø40 mm roller blank, 120 mm long.",
    type: "cylinder",
    parameters: { diameter: 40, height: 120 },
  },
  {
    id: "calibration-block",
    title: "3D-print calibration block",
    category: "product",
    label: "3D-printable",
    brief: "A 50 × 25 × 10 mm calibration block for checking printer accuracy.",
    type: "box",
    parameters: { length: 50, width: 25, height: 10 },
  },
] as const;

const engine = await locateEngine();
const registry = await CommandRegistry.discover(engine, join(root, ".data/cache"));
await mkdir(out, { recursive: true });
const catalog = [];
for (const d of demos) {
  const parsed = parseDesignSpecification({
    schemaVersion: "1.0",
    projectType: d.category,
    name: d.title,
    units: "mm",
    components: [
      {
        id: "part",
        type: d.type,
        name: d.title,
        parameters: {
          ...d.parameters,
          ...("ventSlotCount" in d.parameters
            ? { ventSlotCount: { kind: "count", value: d.parameters.ventSlotCount } }
            : {}),
        },
      },
    ],
    requirements: [{ id: "r1", text: d.brief, kind: "functional", source: "user" }],
  });
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.issues));
  const dir = join(work, d.id);
  await rm(dir, { recursive: true, force: true });
  const r = await buildFromSpec({
    engine,
    registry,
    workDir: dir,
    fileBase: "design",
    spec: parsed.spec,
    exports: ["glb"],
    meshQuality: "fine",
  });
  if (r.validation.status !== "geometry_validated") throw new Error(`${d.id} failed validation`);
  await copyFile(r.files.find((f) => f.kind === "glb")!.path, join(out, `${d.id}.glb`));
  const s = await CadSession.start({ engine, registry, workDir: dir });
  try {
    await s.open("design");
    const shot = await s.screenshot("thumb");
    await copyFile(shot.path, join(out, `${d.id}.png`));
  } finally {
    await s.close();
  }
  const b = r.measure.bodies[0]!;
  catalog.push({
    id: d.id,
    title: d.title,
    category: d.category,
    label: d.label,
    brief: d.brief,
    componentType: d.type,
    parameters: d.parameters,
    engine: `SolidCraft ${r.engineVersion}`,
    measured: {
      size: [0, 1, 2].map((i) => +(b.bbox.max[i]! - b.bbox.min[i]!).toFixed(3)),
      volumeMm3: +r.measure.total.volume_mm3.toFixed(3),
      faces: b.faces,
    },
    features: r.inspection.timeline.map((f) => ({ name: f.name, type: f.type })),
    parametersMm: r.translated.parameters,
  });
  console.log(`built ${d.id}: ${catalog.at(-1)!.measured.size.join(" × ")} mm`);
}
await writeFile(
  join(out, "catalog.json"),
  JSON.stringify({ generatedAt: new Date().toISOString(), demos: catalog }, null, 2) + "\n",
);
await rm(work, { recursive: true, force: true });
