/**
 * Architect agent tests with scripted drafts (no model): programme → layout → validated
 * building spec, bounded repair, honest errors, and routing by project category.
 */
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import {
  parseBuildingSpecification,
  parseFormBuilding,
  type AgentTurnRequest,
} from "@formgrid/design-schema";
import {
  createAgentServer,
  MAX_ARCHITECT_MODEL_CALLS,
  runArchitectTurn,
  type BuildingDraft,
} from "../src/index.js";

const req: AgentTurnRequest = {
  projectId: "p1",
  projectName: "House",
  category: "architectural",
  history: [
    {
      role: "user",
      content: "Design a three-bedroom modern house with a double garage",
      attachments: [],
    },
  ],
};
const house: BuildingDraft = {
  kind: "specification",
  summary: "A single-storey three-bedroom house with a double garage.",
  questions: [],
  formJson: null,
  programme: {
    name: "Three-bedroom modern house",
    rooms: [
      { name: "Living room", type: "living", areaM2: null, storey: null },
      { name: "Kitchen", type: "kitchen", areaM2: null, storey: null },
      { name: "Double garage", type: "garage", areaM2: null, storey: null },
      { name: "Bedroom 1", type: "bedroom", areaM2: null, storey: null },
      { name: "Bedroom 2", type: "bedroom", areaM2: null, storey: null },
      { name: "Bedroom 3", type: "bedroom", areaM2: null, storey: null },
      { name: "Bathroom", type: "bathroom", areaM2: null, storey: null },
      { name: "Hall", type: "hall", areaM2: null, storey: null },
    ],
    storeyHeightMm: null,
    exteriorWallMm: null,
    interiorWallMm: null,
    garageCars: 2,
    storeys: null,
  },
  alternative: 0,
  requirements: ["three bedrooms", "double garage", "modern"],
  assumptions: ["single storey"],
};

describe("runArchitectTurn", () => {
  it("turns a room programme into a validated building specification", async () => {
    const r = await runArchitectTurn(req, async () => house);
    expect(r.kind).toBe("specification");
    if (r.kind !== "specification") return;
    const p = parseBuildingSpecification(r.spec);
    expect(p.ok).toBe(true);
    if (!p.ok) return;
    const rooms = p.spec.building.storeys[0]!.rooms;
    expect(rooms.filter((x) => x.type === "bedroom")).toHaveLength(3);
    expect(rooms.filter((x) => x.type === "hall")).toHaveLength(1); // added by the layout, not doubled
    expect(p.spec.requirements).toEqual(["three bedrooms", "double garage", "modern"]);
    expect(p.spec.assumptions.join(" ")).toContain("default for a bedroom");
    expect(r.summary).toContain("Layout: public rooms to the south");
  });

  it("lays out a programme mislabelled as a clarification without questions", async () => {
    const r = await runArchitectTurn(req, async () => ({
      ...house,
      kind: "clarification",
      questions: [],
    }));
    expect(r.kind).toBe("specification");
  });

  it("lays out a two-storey house when the brief asks for an upstairs", async () => {
    const r = await runArchitectTurn(req, async () => ({
      ...house,
      programme: { ...house.programme!, storeys: 2 },
    }));
    expect(r.kind).toBe("specification");
    if (r.kind !== "specification") return;
    const p = parseBuildingSpecification(r.spec);
    expect(p.ok).toBe(true);
    if (!p.ok) return;
    expect(p.spec.building.storeys).toHaveLength(2);
    expect(p.spec.building.stairs).toHaveLength(1);
    expect(p.spec.building.storeys[1]!.rooms.filter((x) => x.type === "bedroom")).toHaveLength(3);
  });

  it("uses the requested alternative", async () => {
    const r = await runArchitectTurn(req, async () => ({ ...house, alternative: 1 }));
    expect(r.kind === "specification" && r.summary).toContain("bedrooms to the south");
  });

  it("repairs once, then stops with an honest error", async () => {
    let calls = 0;
    const r = await runArchitectTurn(req, async () => {
      calls++;
      return { ...house, programme: { ...house.programme!, rooms: [] } };
    });
    expect(calls).toBe(MAX_ARCHITECT_MODEL_CALLS);
    expect(r).toMatchObject({ kind: "error", code: "SPEC_REPAIR_FAILED" });
  });

  it("passes unsupported requests and model failures through honestly", async () => {
    expect(
      await runArchitectTurn(req, async () => ({
        ...house,
        kind: "unsupported",
        summary: "Two storeys are Phase 4.",
        programme: null,
      })),
    ).toEqual({ kind: "unsupported", summary: "Two storeys are Phase 4." });
    expect(
      await runArchitectTurn(req, async () => {
        throw new Error("rate limited");
      }),
    ).toMatchObject({ kind: "error", code: "MODEL_CALL_FAILED" });
  });
});

const circle = (r: number) => ({ shape: "circle", center: [0, 0], radius: r });
const rotunda = {
  name: "Rotunda",
  building: {
    levels: [{ id: "L0", name: "Ground", elevation: 0, height: 4 }],
    elements: [
      {
        id: "S0",
        role: "slab",
        level: "L0",
        geometry: { type: "extrusion", outline: circle(8.15), base: -0.2, height: 0.2 },
      },
      {
        id: "W1",
        role: "wall",
        level: "L0",
        geometry: {
          type: "wall",
          thickness: 0.3,
          height: 4,
          path: {
            start: [8, 0],
            segments: [
              { type: "arc", through: [0, 8], to: [-8, 0] },
              { type: "arc", through: [0, -8], to: [8, 0] },
            ],
          },
        },
      },
      {
        id: "R1",
        role: "roof",
        level: "L0",
        geometry: { type: "dome", center: [0, 0], base: 4, radius: 8.15, rise: 5, thickness: 0.15 },
        cuts: [{ type: "extrusion", outline: circle(1), base: 8, height: 2 }],
      },
    ],
    spaces: [{ id: "H", name: "Hall", type: "hall", level: "L0", outline: circle(7.85) }],
    openings: [{ id: "D1", kind: "door", host: "W1", distance: 1, width: 1.2, height: 2.4 }],
  },
};
const formDraft: BuildingDraft = {
  ...house,
  kind: "form",
  summary: "A round hall under a dome with an oculus.",
  programme: null,
  formJson: JSON.stringify(rotunda),
  requirements: ["cylindrical building with a dome"],
  assumptions: ["dome rise 5 m"],
};

describe("free-form buildings (Phase 9)", () => {
  it("validates an authored building: curved walls, a dome with a cut, an opening on an arc", async () => {
    const r = await runArchitectTurn(req, async () => formDraft);
    expect(r.kind).toBe("specification");
    if (r.kind !== "specification") return;
    const p = parseFormBuilding(r.spec);
    expect(p.ok).toBe(true);
    if (!p.ok) return;
    expect(p.spec.building.elements.map((e) => e.geometry.type)).toEqual([
      "extrusion",
      "wall",
      "dome",
    ]);
    expect(p.spec.requirements).toEqual(["cylindrical building with a dome"]);
    expect(r.summary).not.toContain("Layout:");
  });

  it("sends validation issues and the previous draft back, then accepts the fix", async () => {
    const prompts: string[] = [];
    const bad = structuredClone(rotunda);
    bad.building.openings[0]!.distance = 1000; // beyond the wall's length
    const r = await runArchitectTurn(req, async (prompt) => {
      prompts.push(prompt);
      return prompts.length === 1 ? { ...formDraft, formJson: JSON.stringify(bad) } : formDraft;
    });
    expect(r.kind).toBe("specification");
    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toContain("does not fit its");
    expect(prompts[1]).toContain("<previous_draft>");
  });

  it("reports invalid JSON and unknown references as issues, never as a build", async () => {
    let calls = 0;
    const r = await runArchitectTurn(req, async () => {
      calls++;
      return calls === 1
        ? { ...formDraft, formJson: "{not json" }
        : {
            ...formDraft,
            formJson: JSON.stringify({
              ...rotunda,
              building: {
                ...rotunda.building,
                openings: [
                  { id: "D9", kind: "door", host: "nope", distance: 1, width: 1, height: 2 },
                ],
              },
            }),
          };
    });
    expect(calls).toBe(MAX_ARCHITECT_MODEL_CALLS);
    expect(r).toMatchObject({ kind: "error", code: "SPEC_REPAIR_FAILED" });
    if (r.kind === "error") expect(r.message).toContain("is not a wall element");
  });

  it("treats a mislabelled draft that carries formJson as free-form", async () => {
    const r = await runArchitectTurn(req, async () => ({ ...formDraft, kind: "unsupported" }));
    expect(r.kind).toBe("specification");
  });
});

describe("agent server routing", () => {
  it("sends architectural projects to the architect and others to the design agent", async () => {
    const seen: string[] = [];
    const server = createAgentServer({
      secret: "s".repeat(32),
      generate: async () => {
        seen.push("design");
        throw new Error("not used");
      },
      architect: async () => {
        seen.push("architect");
        return house;
      },
      notConfiguredReason: "n/a",
    }).listen(0);
    const port = (server.address() as AddressInfo).port;
    const post = (body: object) =>
      fetch(`http://127.0.0.1:${port}/v1/turn`, {
        method: "POST",
        headers: { authorization: `Bearer ${"s".repeat(32)}`, "content-type": "application/json" },
        body: JSON.stringify(body),
      }).then((r) => r.json() as Promise<{ kind: string }>);
    try {
      expect((await post(req)).kind).toBe("specification");
      expect((await post({ ...req, category: "mechanical" })).kind).toBe("error");
      expect(seen).toEqual(["architect", "design"]);
    } finally {
      server.close();
    }
  });

  it("answers MODEL_NOT_CONFIGURED for buildings when no model is configured", async () => {
    const server = createAgentServer({
      secret: "s".repeat(32),
      generate: null,
      architect: null,
      notConfiguredReason: "no key",
    }).listen(0);
    const port = (server.address() as AddressInfo).port;
    try {
      const r = await fetch(`http://127.0.0.1:${port}/v1/turn`, {
        method: "POST",
        headers: { authorization: `Bearer ${"s".repeat(32)}`, "content-type": "application/json" },
        body: JSON.stringify(req),
      }).then((x) => x.json());
      expect(r).toEqual({ kind: "error", code: "MODEL_NOT_CONFIGURED", message: "no key" });
    } finally {
      server.close();
    }
  });
});
