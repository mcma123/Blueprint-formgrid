import type { FeatureGroup } from "@formgrid/design-schema";
import type { DrawingFormat } from "./allowlist.js";
import { CadError } from "./errors.js";
import type { CadSession, WrittenFile } from "./session.js";

/**
 * Technical drawing of one revision, made by the engine's own drawing module (§14.2):
 * orthographic views projected from the B-rep, hidden lines dashed, dimensions taken from
 * the model's features, a section view, an ISO title block and a revision row. The drawing
 * is regenerated for every revision, so it can never show an older model (§14.4).
 */

export interface FeatureRef {
  group: FeatureGroup;
  /** Engine timeline feature id and name (names are what timeline commands take). */
  id: number;
  name: string;
}

export interface DrawingRequest {
  title: string;
  partNumber: string;
  revision: number;
  /** ISO date, e.g. 2026-12-23. */
  date: string;
  description: string;
  features: FeatureRef[];
  /** Measured bounding box (mm). */
  bboxMin: [number, number, number];
  bboxMax: [number, number, number];
  /** Engine-measured vertical hole centres and diameters. */
  holes: { x: number; y: number; diameter: number }[];
  fileBase: string;
}

export interface DrawingFile extends WrittenFile {
  kind: "drawing_svg" | "drawing_svg_blueprint" | "drawing_pdf" | "drawing_dxf";
}

export interface DrawingResult {
  drawingId: string;
  sheetId: string;
  views: number;
  dimensions: number;
  section: boolean;
  /** The engine's `drawing.check` findings, as it reports them. */
  check: { kind: string; why: string }[];
  /** Steps that were skipped, with the engine's reason (never hidden). */
  notes: string[];
  files: DrawingFile[];
}

interface DrawingInspect {
  sheets: { id: string; views: { id: string; kind: string }[] }[];
}

const NAME = /[^A-Za-z0-9 _-]/g;

const fmtMm = (n: number) => String(+n.toFixed(3));

export async function makeDrawing(s: CadSession, req: DrawingRequest): Promise<DrawingResult> {
  const notes: string[] = [];

  // Drawings saved in the parent design describe the parent's geometry: replace them.
  const list = await s.command<{ drawings: { id: string }[] }>("drawing.list");
  for (const d of list.drawings) await s.command("drawing.delete", { drawing: d.id });

  const title = req.title.replace(NAME, "").trim().slice(0, 60) || "Part";
  await s.command("component.rename", { component: 0, name: title });

  const created = await s.command<{ id: string; sheets: { id: string }[] }>("drawing.create", {
    template: "iso-a3-part",
    standard_views: false,
    projection: "first",
    units: "mm",
    tangent_edges: "hide",
    reply: "short",
    name: title,
  });
  const sheetId = created.sheets[0]?.id;
  if (!sheetId) throw new CadError("ENGINE_ERROR", "the engine created a drawing without a sheet");
  // Front, side and top only: the fourth quadrant takes section A–A, so no view overlaps
  // (the engine's drawing check reported an isometric + section overlap in the spike).
  const std = await s.command<{
    view: string;
    right: string;
    top: string;
    scale: { text: string };
  }>("drawing.view.standard", { sheet: sheetId, iso: false, gap_mm: 18 });
  const layout = await fitLayout(s, std);
  if (!layout.fits)
    notes.push(`no scale leaves a clear quadrant for section A–A; drawn at ${layout.scale}`);
  const base = { id: std.view };
  const side = { id: std.right };
  const top = { id: std.top };
  const inspect = await s.command<DrawingInspect>("drawing.inspect");
  const views = inspect.sheets.find((x) => x.id === sheetId)?.views ?? [];

  for (const v of [base, side, top]) {
    await s.command("drawing.view.edit", { view: v.id, set: { visual_style: "visible_hidden" } });
  }

  // Dimensions from each feature group's first feature. Holes read best in the top view,
  // the body in the front view; the engine skips what is already shown or not edge-on.
  const firstOf = (g: FeatureGroup) => req.features.find((f) => f.group === g);
  const order: Record<FeatureGroup, { id: string }[]> = {
    body: [base, top, side],
    shell: [base, side, top],
    holes: [top, base, side],
    vents: [base, top, side],
  };
  let dimensions = 0;
  for (const group of ["body", "shell", "holes", "vents"] as FeatureGroup[]) {
    const f = firstOf(group);
    if (!f) continue;
    for (const v of order[group]) {
      const r = await s.command<{ added: unknown[] }>("drawing.dimension.from_model", {
        view: v.id,
        feature: f.name,
      });
      dimensions += r.added.length;
    }
  }

  // Section A–A on the front view: a vertical cut through the first hole column, or the
  // middle of the part, so holes and walls show in section.
  const x = req.holes[0]?.x ?? (req.bboxMin[0] + req.bboxMax[0]) / 2;
  let section = false;
  try {
    await s.command("drawing.view.section", {
      parent: base.id,
      line: {
        kind: "full",
        points: [
          [x, req.bboxMin[2] - 10],
          [x, req.bboxMax[2] + 10],
        ],
        arrows: "left",
      },
      // The free quadrant found by fitLayout: under the side view, beside the top view.
      place: { at: layout.sectionAt },
    });
    section = true;
  } catch (e) {
    notes.push(`section view skipped: ${e instanceof Error ? e.message : String(e)}`);
  }

  if (req.holes.length) {
    const d = req.holes[0]!.diameter;
    const same = req.holes.every((h) => Math.abs(h.diameter - d) < 1e-6);
    const centres = req.holes.map((h) => `(${fmtMm(h.x)}, ${fmtMm(h.y)})`).join(" ");
    await s.command("drawing.note.add", {
      anchor: { sheet: sheetId },
      at: [25, 34],
      cap_mm: 3.5,
      content: `${req.holes.length}× Ø${same ? fmtMm(d) : "various"} THRU. Centres X,Y from part origin (engine-measured): ${centres}`,
      wrap_mm: 205,
    });
  }
  await s.command("drawing.note.add", {
    anchor: { sheet: sheetId },
    at: [25, 22],
    cap_mm: 2.5,
    content: `Generated by FORMGRID from engine geometry, revision ${req.revision}. Geometry-derived drafting output: not engineering-reviewed, not approved for manufacture.`,
    wrap_mm: 205,
  });

  await s.command("drawing.properties.set", {
    values: {
      part_number: req.partNumber,
      revision: String(req.revision),
      description: req.description.slice(0, 200),
    },
  });
  await s.command("drawing.revision.add", {
    set: {
      revision: String(req.revision),
      description: req.description.slice(0, 80),
      date: req.date,
      designer: "FORMGRID (generated)",
    },
  });

  const checked = await s.command<{ findings?: { kind: string; why: string }[] }>("drawing.check");
  const check = (checked.findings ?? []).map((f) => ({ kind: f.kind, why: f.why }));

  const files: DrawingFile[] = [];
  const out = async (
    kind: DrawingFile["kind"],
    format: DrawingFormat,
    name: string,
    paper?: "white" | "blueprint",
  ) => {
    const w = await s.exportDrawing(name, format, { sheet: sheetId, ...(paper ? { paper } : {}) });
    files.push({ ...w, kind });
  };
  await out("drawing_svg", "svg", `${req.fileBase}-drawing`);
  await out("drawing_svg_blueprint", "svg", `${req.fileBase}-drawing-blueprint`, "blueprint");
  await out("drawing_pdf", "pdf", `${req.fileBase}-drawing`);
  await out("drawing_dxf", "dxf", `${req.fileBase}-drawing`);

  return {
    drawingId: created.id,
    sheetId,
    views: views.length + (section ? 1 : 0),
    dimensions,
    section,
    check,
    notes,
    files,
  };
}

type Box = { min: [number, number]; max: [number, number] };

/** A3 landscape drawing area inside the border, and the ISO title block (paper mm). */
const SHEET: Box = { min: [20, 10], max: [410, 287] };
const TITLE_BLOCK: Box = { min: [228, 10], max: [410, 73] };
/** Room each view keeps for its dimensions and labels. */
const VIEW_MARGIN = 14;

const grow = (b: Box, m: number): Box => ({
  min: [b.min[0] - m, b.min[1] - m],
  max: [b.max[0] + m, b.max[1] + m],
});
const overlaps = (a: Box, b: Box) =>
  a.min[0] < b.max[0] && b.min[0] < a.max[0] && a.min[1] < b.max[1] && b.min[1] < a.max[1];
const inside = (a: Box, b: Box) =>
  a.min[0] >= b.min[0] && a.min[1] >= b.min[1] && a.max[0] <= b.max[0] && a.max[1] <= b.max[1];

/**
 * Pick the largest standard scale (from the engine's own list) at which section A–A, the
 * size of the side view, fits the free quadrant (under the side view, beside the top view)
 * without touching another view, the border or the title block. Positions come from the
 * engine's `boundary_mm`; nothing about its layout is assumed.
 */
async function fitLayout(
  s: CadSession,
  std: { view: string; right: string; top: string; scale: { text: string } },
): Promise<{ scale: string; sectionAt: [number, number]; fits: boolean }> {
  const box = async (id: string) => {
    const v = await s.command<{
      boundary_mm: { min: [number, number]; max: [number, number] };
      choices: { scale: string[] };
    }>("drawing.view.inspect", { view: id });
    return { b: v.boundary_mm as Box, scales: v.choices.scale };
  };
  let scale = std.scale.text;
  for (let attempt = 0; attempt < 8; attempt++) {
    const front = await box(std.view);
    const side = await box(std.right);
    const top = await box(std.top);
    const w = side.b.max[0] - side.b.min[0];
    const h = side.b.max[1] - side.b.min[1];
    const at: [number, number] = [
      (side.b.min[0] + side.b.max[0]) / 2,
      (top.b.min[1] + top.b.max[1]) / 2,
    ];
    const section = grow(
      { min: [at[0] - w / 2, at[1] - h / 2], max: [at[0] + w / 2, at[1] + h / 2] },
      VIEW_MARGIN,
    );
    const others = [front.b, side.b, top.b].map((b) => grow(b, VIEW_MARGIN));
    const fits =
      inside(section, SHEET) &&
      !overlaps(section, TITLE_BLOCK) &&
      others.every((o) => !overlaps(section, o));
    const i = front.scales.indexOf(scale);
    if (fits || i < 0 || i >= front.scales.length - 1) return { scale, sectionAt: at, fits };
    scale = front.scales[i + 1]!;
    await s.command("drawing.view.edit", { view: std.view, set: { scale } });
  }
  const side = await box(std.right);
  const top = await box(std.top);
  return {
    scale,
    sectionAt: [(side.b.min[0] + side.b.max[0]) / 2, (top.b.min[1] + top.b.max[1]) / 2],
    fits: false,
  };
}
