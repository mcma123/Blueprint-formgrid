import { describe, expect, it } from "vitest";
import {
  validateBuilding,
  type BuildingValidationInput,
  type MeasuredBuilding,
} from "../src/index.js";

const enc = (s: string) => new TextEncoder().encode(s);
const expected: BuildingValidationInput["expected"] = {
  storeys: [{ name: "Ground floor" }],
  rooms: [{ id: "room", name: "Room", netM2: 18.24 }],
  openings: [{ id: "D1", kind: "door", widthM: 0.9, heightM: 2.1, sillM: 0 }],
  bbox: { min: [-0.1, -0.1, -0.2], max: [5.1, 4.1, 2.95] },
};
const measured = (): MeasuredBuilding => ({
  ifcSchema: "IFC4",
  lengthUnit: "METRE",
  schemaIssues: [],
  counts: { IfcProject: 1, IfcSite: 1, IfcBuilding: 1, IfcWall: 4, IfcSlab: 1, IfcRoof: 1 },
  storeys: [{ name: "Ground floor" }],
  spaces: [{ specId: "room", name: "Room", netAreaM2: 18.24 }],
  overlaps: [],
  openings: [
    {
      opening: "Opening D1",
      host: "Wall 4",
      hostedAlongWall: true,
      hostedVertically: true,
      widthM: 0.9,
      heightM: 2.1,
      fillings: [{ name: "Door D1", specId: "D1", withinOpening: true }],
    },
  ],
  materials: { "Wall 1": "Masonry", "Door D1": "Timber" },
  bboxMinM: [-0.1, -0.1, -0.2],
  bboxMaxM: [5.1, 4.1, 2.95],
});
const exports = [
  {
    kind: "ifc",
    head: enc("ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));"),
    tail: enc("ENDSEC;\nEND-ISO-10303-21;\n"),
    bytes: 5000,
  },
  {
    kind: "plan_svg",
    head: enc('<svg xmlns="http://www.w3.org/2000/svg">'),
    tail: enc("</svg>"),
    bytes: 900,
  },
];

describe("validateBuilding", () => {
  it("validates a correct single room", () => {
    const r = validateBuilding({ expected, measured: measured(), exports });
    expect(r.status).toBe("geometry_validated");
    expect(r.findings.find((f) => f.check === "area.room")?.message).toContain(
      "18.240 m² measured",
    );
  });

  it("fails on wrong areas, overlaps, unhosted openings, boundary and schema problems", () => {
    const m = measured();
    m.spaces[0]!.netAreaM2 = 18.5;
    m.overlaps.push({ a: "a", b: "b", areaM2: 0.5 });
    m.openings[0]!.hostedAlongWall = false;
    m.bboxMaxM[0] = 5.4;
    m.schemaIssues.push("IfcWall: missing attribute");
    m.lengthUnit = "MILLIMETRE";
    const r = validateBuilding({ expected, measured: m, exports });
    expect(r.status).toBe("validation_failed");
    const failed = r.findings.filter((f) => f.severity === "error").map((f) => f.check);
    expect(failed).toEqual(
      expect.arrayContaining([
        "area.room",
        "overlappingRooms",
        "openingsInHostWalls",
        "designBoundary",
        "ifcSchema",
        "units",
      ]),
    );
  });

  it("reports a missing space and a broken IFC export", () => {
    const m = measured();
    m.spaces = [];
    const bad = [{ kind: "ifc", head: enc("garbage"), tail: enc(""), bytes: 7 }];
    const r = validateBuilding({ expected, measured: m, exports: bad });
    expect(r.findings.find((f) => f.check === "requiredObjects")?.message).toContain(
      "IfcSpace for room room",
    );
    expect(r.findings.find((f) => f.check === "export.ifc")?.severity).toBe("error");
  });

  it("asks for engineering review when an element has no material", () => {
    const m = measured();
    m.materials["Wall 2"] = null;
    expect(validateBuilding({ expected, measured: m, exports }).status).toBe(
      "requires_engineering_review",
    );
  });
});
