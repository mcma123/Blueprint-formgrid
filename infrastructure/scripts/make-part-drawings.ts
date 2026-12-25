/**
 * Ground truth for Train mode part recreation (7.2.5): the CAD engine draws reference parts
 * (standard views, dimensions, title block) as DXF; their specifications are the truth.
 * Usage: tsx infrastructure/scripts/make-part-drawings.ts
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildFromSpec, CommandRegistry, locateEngine } from "../../packages/cad-adapter/src/index.js";
import { parseDesignSpecification } from "../../packages/design-schema/src/index.js";

const out = "packages/recreate/fixtures/parts";
const parts: Record<string, { type: string; parameters: Record<string, number> }> = {
  plate: { type: "plate", parameters: { length: 120, width: 80, thickness: 6 } },
  cylinder: { type: "cylinder", parameters: { diameter: 40, height: 60 } },
  tube: { type: "tube", parameters: { outerDiameter: 40, innerDiameter: 30, height: 50 } },
  box: { type: "box", parameters: { length: 80, width: 50, height: 30 } },
  shaft: { type: "shaft", parameters: { diameter1: 30, length1: 40, diameter2: 20, length2: 50 } },
};
const engine = await locateEngine();
const registry = await CommandRegistry.discover(engine, join(process.cwd(), ".test-work", "cache"));
for (const [name, p] of Object.entries(parts)) {
  const raw = {
    schemaVersion: "1.0",
    projectType: "mechanical",
    name,
    units: "mm",
    components: [
      {
        id: "part",
        type: p.type,
        name,
        parameters:
          name === "plate"
            ? { ...p.parameters, holeDiameter: 6, holeSpacingX: 100, holeSpacingY: 60 }
            : p.parameters,
      },
    ],
  };
  const r = parseDesignSpecification(raw);
  if (!r.ok) throw new Error(`${name}: ${JSON.stringify(r.issues)}`);
  const dir = mkdtempSync(join(tmpdir(), "fg-partdraw-"));
  try {
    const b = await buildFromSpec({
      engine, registry, workDir: dir, fileBase: "design", spec: r.spec, exports: ["step"],
      drawing: { title: name, partNumber: `FG-${name.toUpperCase()}`, revision: 1, date: "2026-12-25", description: name },
    });
    // DXF only, gzipped: the glyph-outline text makes each drawing ~2 MB.
    const dxf = b.files.find((f) => f.kind === "drawing_dxf");
    if (dxf) writeFileSync(join(out, `${name}.dxf.gz`), gzipSync(readFileSync(dxf.path), { level: 9 }));
    writeFileSync(join(out, `${name}.spec.json`), JSON.stringify(raw, null, 1));
    console.log(name, b.validation.status, b.files.map((f) => f.kind).join(","));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
