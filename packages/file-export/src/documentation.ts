import type { Bom } from "./bom.js";

/**
 * Project documentation (§11.7, Phase 4): a Markdown record of one revision, assembled
 * deterministically from stored data. Assembly steps are drafting help, marked as such, never
 * presented as reviewed engineering instructions.
 */
export interface DocInput {
  projectName: string;
  revisionNumber: number;
  engineVersion: string;
  validationStatus: string;
  findings: { check: string; severity: string; message: string }[];
  requirements: string[];
  assumptions: string[];
  bom: Bom;
  /** Assembly parts in placement order (lowest first), when the revision is an assembly. */
  assemblyParts?: { name: string; quantity: number; bboxMin: number[] }[] | undefined;
  rooms?: { name: string; storey: string; netAreaM2: number }[] | undefined;
}

const esc = (s: string) => s.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");

export function projectDocument(d: DocInput): string {
  const L: string[] = [];
  L.push(`# ${d.projectName} — revision ${d.revisionNumber}`, "");
  L.push(
    `Engine: ${d.engineVersion}. Validation: **${d.validationStatus.replace(/_/g, " ")}**.`,
    "",
    "> Generated drafting documentation. Geometry was checked deterministically against the specification; nothing here is structurally certified, manufacturing-approved or construction-ready.",
    "",
  );
  L.push(
    "## Requirements (from the user)",
    "",
    ...(d.requirements.length ? d.requirements.map((r) => `- ${r}`) : ["- none recorded"]),
    "",
  );
  L.push(
    "## Assumptions (made by the system)",
    "",
    ...(d.assumptions.length ? d.assumptions.map((a) => `- ${a}`) : ["- none"]),
    "",
  );
  if (d.rooms?.length) {
    L.push("## Room schedule", "", "| Room | Storey | Net area (m²) |", "|---|---|---:|");
    for (const r of d.rooms)
      L.push(`| ${esc(r.name)} | ${esc(r.storey)} | ${r.netAreaM2.toFixed(2)} |`);
    L.push(`| **Total** | | **${d.rooms.reduce((a, r) => a + r.netAreaM2, 0).toFixed(2)}** |`, "");
  }
  L.push(`## ${d.bom.kind === "building" ? "Quantities" : "Component schedule"}`, "");
  L.push("| ID | Name | Qty | Material | Size / volume | Supplier |", "|---|---|---:|---|---|---|");
  for (const r of d.bom.rows) {
    const size = d.bom.kind === "building" ? r.extra.value : r.dimensions.value;
    L.push(
      `| ${esc(r.componentId)} | ${esc(r.name)} | ${r.quantity.value ?? ""} | ${esc(r.material.value ?? "—")} | ${esc(String(size ?? "—"))} | ${r.supplier.value ? esc(`${r.supplier.value} (verified)`) : "not sourced"} |`,
    );
  }
  L.push("", ...d.bom.notes.map((n) => `- ${n}`), "");
  if (d.assemblyParts?.length) {
    L.push(
      "## Assembly sequence (drafting help — not reviewed engineering instructions)",
      "",
      "Order from the lowest part up, as placed in the model. Check fit, fixings and safety before use.",
      "",
    );
    const order = [...d.assemblyParts].sort((a, b) => (a.bboxMin[2] ?? 0) - (b.bboxMin[2] ?? 0));
    order.forEach((p, i) =>
      L.push(
        `${i + 1}. Place ${p.quantity > 1 ? `${p.quantity} × ` : ""}${p.name} at [${p.bboxMin.map((v) => +v.toFixed(1)).join(", ")}] mm.`,
      ),
    );
    L.push("");
  }
  const issues = d.findings.filter((f) => f.severity !== "info");
  L.push(
    "## Validation",
    "",
    issues.length ? "Findings to review:" : `All ${d.findings.length} deterministic checks passed.`,
    "",
  );
  for (const f of issues) L.push(`- **${f.severity}** ${esc(f.check)}: ${esc(f.message)}`);
  L.push("");
  return L.join("\n");
}
