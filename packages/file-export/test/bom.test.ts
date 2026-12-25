import { describe, expect, it } from "vitest";
import { BOM_CSV_COLUMNS, bomToCsv, buildBom, csvField } from "../src/index.js";

/** Minimal RFC 4180 parser for round-trip checks. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let f = "";
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (q) {
      if (c === '"' && text[i + 1] === '"') {
        f += '"';
        i++;
      } else if (c === '"') q = false;
      else f += c;
    } else if (c === '"') q = true;
    else if (c === ",") {
      row.push(f);
      f = "";
    } else if (c === "\r" && text[i + 1] === "\n") {
      row.push(f);
      rows.push(row);
      row = [];
      f = "";
      i++;
    } else f += c;
  }
  return rows;
}

const part = {
  number: 3,
  measured: { bboxMin: [0, 0, 0], bboxMax: [100, 60, 5], volumeMm3: 30000 },
  inspection: { material: "Aluminum", massG: 81 },
  specification: {
    spec: { components: [{ id: "part", type: "plate", name: 'Bracket, "rev A"' }] },
  },
};

describe("bill of materials", () => {
  it("builds part rows from measurements and never invents supplier data", () => {
    const bom = buildBom(part);
    expect(bom.kind).toBe("parts");
    const r = bom.rows[0]!;
    expect(r.dimensions).toMatchObject({ value: "100 × 60 × 5 mm", source: "measured" });
    expect(r.massG).toMatchObject({ value: 81, source: "computed" });
    for (const k of [
      "manufacturer",
      "manufacturerPartNumber",
      "supplier",
      "supplierUrl",
      "price",
      "currency",
      "availability",
      "lastVerified",
    ] as const)
      expect(r[k]).toMatchObject({ value: null, source: "not_sourced" });
  });

  it("flags mass as not computable without a material", () => {
    const r = buildBom({ ...part, inspection: {} }).rows[0]!;
    expect(r.massG).toMatchObject({ value: null, source: "not_sourced" });
    expect(r.material.source).toBe("not_sourced");
  });

  it("schedules building elements by class and material from the IFC", () => {
    const bom = buildBom({
      number: 1,
      measured: { bboxMin: [0, 0, 0], bboxMax: [1, 1, 1], volumeMm3: 1 },
      building: {
        elements: [
          { name: "Wall 1", ifcClass: "IfcWall", material: "Brick", volumeM3: 2 },
          { name: "Wall 2", ifcClass: "IfcWall", material: "Brick", volumeM3: 1.5 },
          { name: "Wall 3", ifcClass: "IfcWall", material: "Plasterboard", volumeM3: 0.5 },
          { name: "Door D1", ifcClass: "IfcDoor", material: "Timber", volumeM3: 0.1 },
        ],
        spaces: [{ netAreaM2: 18.24 }],
      },
    });
    expect(bom.kind).toBe("building");
    const walls = bom.rows.filter((r) => r.category === "IfcWall");
    expect(walls.map((w) => [w.material.value, w.quantity.value, w.extra.value])).toEqual([
      ["Brick", 2, "3.500 m³"],
      ["Plasterboard", 1, "0.500 m³"],
    ]);
    expect(bom.notes.join(" ")).toContain("18.24 m²");
  });

  it("exports RFC 4180 CSV that round-trips", () => {
    const csv = bomToCsv(buildBom(part));
    const rows = parseCsv(csv);
    expect(rows[0]).toEqual([...BOM_CSV_COLUMNS]);
    expect(rows[1]![1]).toBe('Bracket, "rev A"');
    expect(rows[1]![10]).toBe(""); // manufacturer: empty, not invented
    expect(rows[1]!.at(-1)).toContain("supplier_fields=not_sourced");
    expect(csvField("a\nb")).toBe('"a\nb"');
  });
});
