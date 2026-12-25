import { describe, expect, it } from "vitest";
import {
  buildBom,
  projectDocument,
  revisionGraph,
  toCypher,
  GRAPH_QUERIES,
  type VerifiedListing,
} from "../src/index.js";

const rev = {
  number: 2,
  measured: { bboxMin: [0, 0, 0], bboxMax: [100, 60, 60], volumeMm3: 1 },
  assembly: {
    parts: [
      {
        id: "plate",
        name: "Base plate",
        quantity: 1,
        bboxMin: [0, 0, 0],
        bboxMax: [100, 60, 10],
        volumeMm3: 60000,
        material: "Aluminum",
        massG: 162,
      },
      {
        id: "post",
        name: "Post",
        quantity: 2,
        bboxMin: [40, 20, 10],
        bboxMax: [60, 40, 60],
        volumeMm3: 15708,
        material: "Aluminum",
        massG: 42.4,
      },
    ],
  },
};

describe("verified listings in the BOM (4.5)", () => {
  it("fills supplier fields only from a cited listing, newest first, and keeps the rest unsourced", () => {
    const listings: VerifiedListing[] = [
      {
        componentKey: "post",
        supplier: "Old Co",
        sourceUrl: "https://old.example/p",
        price: 9,
        currency: "EUR",
        verifiedAt: 1,
        verifiedBy: "alice",
      },
      {
        componentKey: "post",
        supplier: "Example Metals",
        sourceUrl: "https://shop.example/post-20",
        price: 4.2,
        currency: "EUR",
        verifiedAt: Date.UTC(2026, 11, 25),
        verifiedBy: "alice",
      },
    ];
    const bom = buildBom(rev, listings);
    const post = bom.rows.find((r) => r.componentId === "post")!;
    expect(post.supplier).toMatchObject({ value: "Example Metals", source: "verified" });
    expect(post.supplier.note).toContain("https://shop.example/post-20");
    expect(post.price.value).toBe(4.2);
    expect(post.manufacturerPartNumber).toMatchObject({ value: null, source: "not_sourced" });
    expect(post.lastVerified.value).toBe("2026-12-25");
    expect(bom.rows.find((r) => r.componentId === "plate")!.supplier.source).toBe("not_sourced");
  });
});

describe("project documentation (4.6)", () => {
  it("separates requirements from assumptions and marks assembly steps as drafting help", () => {
    const md = projectDocument({
      projectName: "Post | plate",
      revisionNumber: 2,
      engineVersion: "0.69.1",
      validationStatus: "geometry_validated",
      findings: [{ check: "componentInterference", severity: "info", message: "no overlap" }],
      requirements: ["two posts"],
      assumptions: ["aluminium"],
      bom: buildBom(rev),
      assemblyParts: rev.assembly.parts,
    });
    expect(md).toContain("## Requirements (from the user)\n\n- two posts");
    expect(md).toContain("drafting help — not reviewed engineering instructions");
    expect(md.indexOf("Place Base plate")).toBeLessThan(md.indexOf("Place 2 × Post"));
    expect(md).toContain("nothing here is structurally certified");
    expect(md).toContain("All 1 deterministic checks passed.");
  });
});

describe("knowledge graph export (4.8, optional)", () => {
  const g = revisionGraph({
    projectId: "p1",
    projectName: "O'Brien rig",
    revisionId: "r2",
    revisionNumber: 2,
    validationStatus: "geometry_validated",
    components: [
      { id: "plate", name: "Base plate", type: "box", material: "Aluminum" },
      { id: "post", name: "Post", type: "cylinder", material: "Aluminum" },
    ],
    relationships: [{ type: "mountedOn", source: "post", target: "plate" }],
    requirements: [{ id: "r1", text: "two posts" }],
  });
  it("models the §16 node and relationship types", () => {
    expect(g.nodes.filter((n) => n.label === "Material")).toHaveLength(1);
    expect(g.rels).toContainEqual({
      from: "component:r2:post",
      to: "component:r2:plate",
      type: "DEPENDS_ON",
    });
    expect(g.rels.some((r) => r.type === "SATISFIES")).toBe(true);
  });
  it("writes idempotent, escaped Cypher", () => {
    const c = toCypher(g);
    expect(c).toContain("MERGE (n:Project {key: 'project:p1'}) SET n.name = 'O\\'Brien rig';");
    expect(c).toContain("MERGE (a)-[:DEPENDS_ON]->(b);");
    expect(c.split("\n").filter((l) => l.startsWith("CREATE"))).toEqual([]);
    expect(Object.keys(GRAPH_QUERIES)).toEqual([
      "dependencies",
      "impact",
      "hierarchy",
      "materials",
      "traceability",
      "spatial",
    ]);
  });
});
