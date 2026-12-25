/**
 * Engineering knowledge graph (§16, Phase 4; OPTIONAL). CAD/BIM files stay authoritative; this
 * is the relationship layer derived from one revision, exportable as Cypher for Neo4j. Nothing
 * in the platform needs it: it is produced on request and pushed only when NEO4J_* is set.
 */
export const NODE_LABELS = [
  "Project",
  "DesignRevision",
  "Component",
  "Assembly",
  "Material",
  "Requirement",
  "Parameter",
  "Building",
  "BuildingStorey",
  "Room",
  "Wall",
  "Constraint",
  "Supplier",
  "Part",
  "EngineeringStandard",
] as const;
export const REL_TYPES = [
  "CONTAINS",
  "CONNECTS_TO",
  "DEPENDS_ON",
  "SUPPORTS",
  "ADJACENT_TO",
  "PART_OF",
  "MADE_OF",
  "SATISFIES",
  "VIOLATES",
  "REQUIRES",
  "AFFECTS",
  "SUPPLIED_BY",
] as const;

export interface GraphNode {
  key: string;
  label: (typeof NODE_LABELS)[number];
  props: Record<string, string | number | boolean>;
}
export interface GraphRel {
  from: string;
  to: string;
  type: (typeof REL_TYPES)[number];
}
export interface Graph {
  nodes: GraphNode[];
  rels: GraphRel[];
}

export interface GraphInput {
  projectId: string;
  projectName: string;
  revisionId: string;
  revisionNumber: number;
  validationStatus: string;
  components: { id: string; name: string; type: string; material?: string | undefined }[];
  relationships: { type: string; source: string; target: string }[];
  requirements: { id: string; text: string }[];
  building?:
    | {
        storeys: { name: string }[];
        rooms: { id: string; name: string; storey: string; netAreaM2: number }[];
        walls: { name: string; storey: string; material?: string | undefined }[];
      }
    | undefined;
  violated?: string[];
}

const REL_MAP: Record<string, GraphRel["type"]> = {
  mountedOn: "DEPENDS_ON",
  attachedTo: "DEPENDS_ON",
  partOf: "PART_OF",
  contains: "CONTAINS",
  connectsTo: "CONNECTS_TO",
  adjacentTo: "ADJACENT_TO",
};

export function revisionGraph(g: GraphInput): Graph {
  const nodes = new Map<string, GraphNode>();
  const rels: GraphRel[] = [];
  const node = (key: string, label: GraphNode["label"], props: GraphNode["props"]) => {
    if (!nodes.has(key)) nodes.set(key, { key, label, props });
    return key;
  };
  const p = node(`project:${g.projectId}`, "Project", { name: g.projectName });
  const r = node(`revision:${g.revisionId}`, "DesignRevision", {
    number: g.revisionNumber,
    validation: g.validationStatus,
  });
  rels.push({ from: p, to: r, type: "CONTAINS" });
  for (const req of g.requirements) {
    const q = node(`req:${g.revisionId}:${req.id}`, "Requirement", {
      text: req.text.slice(0, 300),
    });
    rels.push({
      from: r,
      to: q,
      type: (g.violated ?? []).includes(req.id) ? "VIOLATES" : "SATISFIES",
    });
  }
  for (const c of g.components) {
    const k = node(`component:${g.revisionId}:${c.id}`, "Component", {
      name: c.name,
      type: c.type,
    });
    rels.push({ from: r, to: k, type: "CONTAINS" });
    if (c.material)
      rels.push({
        from: k,
        to: node(`material:${c.material}`, "Material", { name: c.material }),
        type: "MADE_OF",
      });
  }
  for (const rel of g.relationships) {
    const t = REL_MAP[rel.type] ?? "CONNECTS_TO";
    rels.push({
      from: `component:${g.revisionId}:${rel.source}`,
      to: `component:${g.revisionId}:${rel.target}`,
      type: t,
    });
  }
  if (g.building) {
    const b = node(`building:${g.revisionId}`, "Building", { name: g.projectName });
    rels.push({ from: r, to: b, type: "CONTAINS" });
    for (const s of g.building.storeys) {
      const sk = node(`storey:${g.revisionId}:${s.name}`, "BuildingStorey", { name: s.name });
      rels.push({ from: b, to: sk, type: "CONTAINS" });
    }
    for (const room of g.building.rooms) {
      const rk = node(`room:${g.revisionId}:${room.id}`, "Room", {
        name: room.name,
        netAreaM2: +room.netAreaM2.toFixed(3),
      });
      rels.push({ from: `storey:${g.revisionId}:${room.storey}`, to: rk, type: "CONTAINS" });
    }
    for (const w of g.building.walls) {
      const wk = node(`wall:${g.revisionId}:${w.name}`, "Wall", { name: w.name });
      rels.push({ from: `storey:${g.revisionId}:${w.storey}`, to: wk, type: "CONTAINS" });
      if (w.material)
        rels.push({
          from: wk,
          to: node(`material:${w.material}`, "Material", { name: w.material }),
          type: "MADE_OF",
        });
    }
  }
  return {
    nodes: [...nodes.values()],
    rels: rels.filter((x) => nodes.has(x.from) && nodes.has(x.to)),
  };
}

const lit = (v: string | number | boolean) =>
  typeof v === "string" ? `'${v.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'` : String(v);

/** Idempotent Cypher (MERGE on a stable key), safe to re-run for the same revision. */
export function toCypher(graph: Graph): string {
  const out: string[] = [];
  for (const n of graph.nodes) {
    const props = Object.entries(n.props).map(([k, v]) => `n.${k} = ${lit(v)}`);
    out.push(
      `MERGE (n:${n.label} {key: ${lit(n.key)}})${props.length ? ` SET ${props.join(", ")}` : ""};`,
    );
  }
  for (const r of graph.rels)
    out.push(
      `MATCH (a {key: ${lit(r.from)}}), (b {key: ${lit(r.to)}}) MERGE (a)-[:${r.type}]->(b);`,
    );
  return out.join("\n") + "\n";
}

/** Query templates for the §16 questions (parameter $rev is a revision key). */
export const GRAPH_QUERIES = {
  dependencies:
    "MATCH (c:Component)-[:DEPENDS_ON*1..]->(d:Component) WHERE c.key STARTS WITH $rev RETURN c.name, d.name",
  impact:
    "MATCH (d:Component {key: $component})<-[:DEPENDS_ON|CONNECTS_TO*1..]-(c:Component) RETURN DISTINCT c.name",
  hierarchy: "MATCH path = (:DesignRevision {key: $rev})-[:CONTAINS*]->(x) RETURN path",
  materials:
    "MATCH (x)-[:MADE_OF]->(m:Material) WHERE x.key CONTAINS $rev RETURN m.name, count(x) AS uses",
  traceability:
    "MATCH (r:DesignRevision {key: $rev})-[s:SATISFIES|VIOLATES]->(q:Requirement) RETURN q.text, type(s)",
  spatial:
    "MATCH (s:BuildingStorey)-[:CONTAINS]->(room:Room) WHERE s.key CONTAINS $rev RETURN s.name, room.name, room.netAreaM2",
} as const;
