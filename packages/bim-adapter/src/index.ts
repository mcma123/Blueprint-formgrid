/**
 * @formgrid/bim-adapter: typed client for the Python IfcOpenShell BIM worker (§9, Phase 3).
 *
 * Runs `python -I -m formgrid_bim build` from the pinned virtual environment, inside one job's
 * working directory, with a minimal environment and a hard timeout. Nothing but the spec file
 * goes in; the IFC, GLB, drawings and a measurement report come out. The report is validated
 * before anyone uses it; pass/fail decisions are made by @formgrid/geometry-validation.
 */
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import {
  backendFromEnv,
  ExecutionError,
  LocalProcessBackend,
  type ExecutionBackend,
} from "@formgrid/execution";

export type BimErrorCode =
  | "SPEC_INVALID"
  | "ENGINE_ERROR"
  | "ENGINE_UNAVAILABLE"
  | "TIMEOUT"
  | "BAD_OUTPUT"
  | "PATH_OUTSIDE_WORKROOT";

export class BimError extends Error {
  readonly code: BimErrorCode;
  constructor(code: BimErrorCode, message: string) {
    super(message);
    this.name = "BimError";
    this.code = code;
  }
}

export const BIM_FILE_KINDS = ["ifc", "glb", "plan_svg", "elevations_svg", "section_svg"] as const;
export type BimFileKind = (typeof BIM_FILE_KINDS)[number];
export const BIM_FILES: Record<BimFileKind, { mime: string; label: string }> = {
  ifc: { mime: "application/x-step", label: "IFC4 building model" },
  glb: { mime: "model/gltf-binary", label: "GLB mesh (viewer)" },
  plan_svg: { mime: "image/svg+xml", label: "Floor plan (SVG)" },
  elevations_svg: { mime: "image/svg+xml", label: "Elevations (SVG)" },
  section_svg: { mime: "image/svg+xml", label: "Section A–A (SVG)" },
};

const num = z.number();
const pair = z.tuple([num, num]);
export const bimReportSchema = z.object({
  ifcSchema: z.string(),
  ifcopenshellVersion: z.string(),
  lengthUnit: z.string(),
  storeys: z.array(
    z.object({
      name: z.string(),
      elevationM: num.nullable(),
      specId: z.string().nullable().optional(),
    }),
  ),
  counts: z.record(z.string(), num),
  spaces: z.array(
    z.object({
      globalId: z.string(),
      specId: z.string().nullable(),
      name: z.string(),
      type: z.string().nullable(),
      storey: z.string(),
      netAreaM2: num,
      qtoNetFloorAreaM2: num.nullable().optional(),
      heightM: num,
      outline: z.array(pair),
    }),
  ),
  overlaps: z.array(z.object({ a: z.string().nullable(), b: z.string().nullable(), areaM2: num })),
  openings: z.array(
    z.object({
      opening: z.string(),
      host: z.string().nullable(),
      hostedAlongWall: z.boolean(),
      hostedVertically: z.boolean(),
      widthM: num.optional(),
      heightM: num.optional(),
      fillings: z.array(
        z.object({
          name: z.string(),
          ifcClass: z.string(),
          specId: z.string().nullable().optional(),
          withinOpening: z.boolean(),
        }),
      ),
    }),
  ),
  materials: z.record(z.string(), z.string().nullable()),
  elements: z.array(
    z.object({
      name: z.string(),
      ifcClass: z.string(),
      globalId: z.string(),
      storey: z.string(),
      specId: z.string().nullable(),
      volumeM3: num,
    }),
  ),
  stairs: z
    .array(
      z.object({
        specId: z.string().nullable(),
        name: z.string(),
        storey: z.string(),
        zMinM: num,
        zMaxM: num,
        risers: num.nullable().optional(),
      }),
    )
    .default([]),
  bboxMinM: z.array(num).length(3),
  bboxMaxM: z.array(num).length(3),
  physicalVolumeM3: num,
  schemaIssues: z.array(z.string()),
  operations: z.array(z.object({ op: z.string(), args: z.unknown(), result: z.unknown() })),
  plannedSpaceAreasM2: z.record(z.string(), num),
  walls: z.record(
    z.string(),
    z.array(
      z.object({
        name: z.string(),
        exterior: z.boolean(),
        thicknessM: num,
        lengthM: num,
        p1: pair,
        p2: pair,
      }),
    ),
  ),
  drawings: z.object({
    plans: z.array(
      z.object({
        storey: z.string(),
        storeyId: z.string(),
        file: z.string(),
        scale: num,
        cutHeightM: num,
      }),
    ),
    elevations: z.object({ scale: num, views: z.array(z.string()) }),
    section: z.object({ scale: num, cutYM: num, cutPolygons: num }),
  }),
  timingsS: z.object({ build: num, total: num }),
});
export type BimReport = z.infer<typeof bimReportSchema>;

const resultSchema = z.union([
  z.object({
    ok: z.literal(true),
    files: z.array(
      z.object({
        kind: z.enum(BIM_FILE_KINDS),
        path: z.string(),
        bytes: num,
        sha256: z.string().length(64),
      }),
    ),
    report: z.string(),
  }),
  z.object({ ok: z.literal(false), error: z.object({ code: z.string(), message: z.string() }) }),
]);

export interface BimFile {
  kind: BimFileKind;
  path: string; // absolute
  bytes: number;
  sha256: string;
}

/** The worker's virtual environment (uv sync in apps/bim-worker), or BIM_PYTHON. */
export function locatePython(env: NodeJS.ProcessEnv = process.env): string {
  if (env.BIM_PYTHON) return env.BIM_PYTHON;
  const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
  const venv = join(repo, "apps", "bim-worker", ".venv");
  const py =
    process.platform === "win32"
      ? join(venv, "Scripts", "python.exe")
      : join(venv, "bin", "python");
  if (!existsSync(py))
    throw new BimError(
      "ENGINE_UNAVAILABLE",
      `no BIM worker environment at ${py}: run "uv sync" in apps/bim-worker`,
    );
  return py;
}

/**
 * The BIM engine runs through the generic execution adapter (4.5.2): locally by default, or on a
 * remote compute service when FORMGRID_COMPUTE_URL and FORMGRID_COMPUTE_TOKEN are set.
 */
function backendFor(python: string): ExecutionBackend {
  const local = new LocalProcessBackend({
    formgrid_bim: {
      command: python,
      args: ["-I", "-m", "formgrid_bim"],
      env: { PYTHONHASHSEED: "0", PYTHONDONTWRITEBYTECODE: "1", PYTHONUTF8: "1" },
    },
  });
  return backendFromEnv(local);
}

async function run(
  python: string,
  args: (string | { file: string })[],
  jobDir: string,
  timeoutMs: number,
  io: { inputs?: string[]; outputDir?: string } = {},
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  try {
    return await backendFor(python).run({
      tool: "formgrid_bim",
      args,
      jobDir,
      inputs: io.inputs ?? [],
      ...(io.outputDir ? { outputDir: io.outputDir } : {}),
      timeoutMs,
    });
  } catch (e) {
    if (e instanceof ExecutionError)
      throw new BimError(
        e.code === "TIMEOUT"
          ? "TIMEOUT"
          : e.code === "PATH_OUTSIDE_JOB"
            ? "PATH_OUTSIDE_WORKROOT"
            : "ENGINE_UNAVAILABLE",
        e.code === "TIMEOUT" ? `the BIM engine did not finish within ${timeoutMs} ms` : e.message,
      );
    throw e;
  }
}

export async function bimEngineVersion(
  python = locatePython(),
): Promise<{ ifcopenshell: string; python: string }> {
  const r = await run(python, ["version"], process.cwd(), 60_000);
  const v = z
    .object({ ok: z.literal(true), ifcopenshell: z.string(), python: z.string() })
    .safeParse(JSON.parse(r.stdout.trim().split("\n").pop() || "{}"));
  if (!v.success)
    throw new BimError(
      "ENGINE_UNAVAILABLE",
      `unexpected version output: ${r.stdout.slice(0, 200)}`,
    );
  return { ifcopenshell: v.data.ifcopenshell, python: v.data.python };
}

export interface BuildRequest {
  spec: unknown;
  /** Each job's directory must sit inside this root; the engine touches nothing else. */
  workRoot: string;
  jobDir: string;
  revision: number;
  timeoutMs?: number;
  python?: string;
}

export async function runBimBuild(
  req: BuildRequest,
): Promise<{ files: BimFile[]; report: BimReport }> {
  const root = resolve(req.workRoot);
  const dir = resolve(req.jobDir);
  if (!(dir + sep).startsWith(root + sep) || dir === root)
    throw new BimError("PATH_OUTSIDE_WORKROOT", "the job directory must be inside the work root");
  await mkdir(dir, { recursive: true });
  const specPath = join(dir, "spec.json");
  const out = join(dir, "out");
  await writeFile(specPath, JSON.stringify(req.spec), "utf8");
  const python = req.python ?? locatePython();
  const r = await run(
    python,
    [
      "build",
      "--spec",
      { file: "spec.json" },
      "--out",
      { file: "out" },
      "--revision",
      String(req.revision),
    ],
    dir,
    req.timeoutMs ?? 180_000,
    { inputs: ["spec.json"], outputDir: "out" },
  );
  const last = r.stdout.trim().split("\n").pop() ?? "";
  let parsed: z.infer<typeof resultSchema>;
  try {
    parsed = resultSchema.parse(JSON.parse(last));
  } catch {
    throw new BimError(
      "BAD_OUTPUT",
      `the BIM engine exited with code ${r.code} without a result: ${(r.stderr || r.stdout).slice(-600)}`,
    );
  }
  if (!parsed.ok) {
    const code = parsed.error.code === "SPEC_INVALID" ? "SPEC_INVALID" : "ENGINE_ERROR";
    throw new BimError(code, parsed.error.message);
  }
  const files = parsed.files.map((f) => {
    const abs = resolve(out, f.path);
    if (!(abs + sep).startsWith(out + sep) && !abs.startsWith(out + sep))
      throw new BimError(
        "PATH_OUTSIDE_WORKROOT",
        `engine named a file outside its output: ${f.path}`,
      );
    return { kind: f.kind, path: abs, bytes: f.bytes, sha256: f.sha256 };
  });
  const report = bimReportSchema.safeParse(
    JSON.parse(await readFile(join(out, parsed.report), "utf8")),
  );
  if (!report.success)
    throw new BimError(
      "BAD_OUTPUT",
      `the measurement report has an unexpected shape: ${report.error.message.slice(0, 400)}`,
    );
  return { files, report: report.data };
}

const lastJson = (stdout: string): unknown => {
  try {
    return JSON.parse(stdout.trim().split("\n").pop() || "null");
  } catch {
    return null;
  }
};

const ifcImportSchema = z.object({
  ok: z.literal(true),
  report: z.object({
    schema: z.string(),
    lengthUnit: z.string().nullable().optional(),
    storeys: z.array(z.object({ name: z.string(), elevation: z.number().nullable() })),
    spaces: z.array(
      z.object({
        name: z.string(),
        longName: z.string().nullable(),
        storey: z.string(),
        areaM2: z.number(),
      }),
    ),
    totalSpaceAreaM2: z.number(),
    elementCounts: z.record(z.string(), z.number()),
    schemaIssues: z.array(z.string()),
    findings: z.array(
      z.object({
        check: z.string(),
        severity: z.enum(["info", "warning", "error"]),
        message: z.string(),
      }),
    ),
    status: z.enum(["requires_engineering_review", "validation_failed"]),
  }),
});
export type IfcImportReport = z.infer<typeof ifcImportSchema>["report"];

/** Reads an untrusted IFC file with IfcOpenShell (4.9.1): measured summary + GLB preview. */
export async function runIfcImport(req: {
  workRoot: string;
  jobDir: string;
  ifcBytes: Uint8Array;
  timeoutMs?: number;
  python?: string;
}): Promise<{ report: IfcImportReport; files: { kind: string; path: string }[] }> {
  const root = resolve(req.workRoot);
  const dir = resolve(req.jobDir);
  if (!(dir + sep).startsWith(root + sep) || dir === root)
    throw new BimError("PATH_OUTSIDE_WORKROOT", "the job directory must be inside the work root");
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "source.ifc"), req.ifcBytes);
  const r = await run(
    req.python ?? locatePython(),
    ["import-ifc", "--file", { file: "source.ifc" }, "--out", { file: "imported" }],
    dir,
    req.timeoutMs ?? 180_000,
    { inputs: ["source.ifc"], outputDir: "imported" },
  );
  const raw = lastJson(r.stdout) as { ok?: boolean; error?: { message?: string } } | null;
  if (raw && raw.ok === false)
    throw new BimError("SPEC_INVALID", raw.error?.message ?? "the IFC file was refused");
  const parsed = ifcImportSchema.safeParse(raw);
  if (!parsed.success)
    throw new BimError(
      "BAD_OUTPUT",
      `the IFC import gave no result (exit ${r.code}): ${(r.stderr || r.stdout).slice(-400)}`,
    );
  const out = join(dir, "imported");
  return {
    report: parsed.data.report,
    files: [
      { kind: "report", path: join(out, "import-report.json") },
      ...(existsSync(join(out, "preview.glb"))
        ? [{ kind: "glb", path: join(out, "preview.glb") }]
        : []),
    ],
  };
}

const layoutSchema = z.object({
  ok: z.literal(true),
  feasible: z.boolean(),
  status: z.string(),
  optimal: z.boolean().optional(),
  rooms: z
    .array(
      z.object({
        name: z.string(),
        x: z.number(),
        y: z.number(),
        width: z.number(),
        depth: z.number(),
        areaM2: z.number(),
      }),
    )
    .optional(),
  usedAreaM2: z.number().optional(),
  footprintAreaM2: z.number().optional(),
  checks: z.array(z.object({ check: z.string(), ok: z.boolean() }).passthrough()).optional(),
  message: z.string().optional(),
});
export type LayoutResult = z.infer<typeof layoutSchema>;

export interface LayoutRequest {
  width: number;
  depth: number;
  rooms: { name: string; minArea: number; minSide?: number; maxAspect?: number }[];
  adjacent?: [string, string][];
  minShared?: number;
}

/** OR-Tools CP-SAT room layout (4.7.2); every result carries independent shapely checks. */
export async function runLayoutOptimisation(req: {
  workRoot: string;
  jobDir: string;
  request: LayoutRequest;
  timeoutMs?: number;
  python?: string;
}): Promise<LayoutResult> {
  const root = resolve(req.workRoot);
  const dir = resolve(req.jobDir);
  if (!(dir + sep).startsWith(root + sep) || dir === root)
    throw new BimError("PATH_OUTSIDE_WORKROOT", "the job directory must be inside the work root");
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "layout.json"), JSON.stringify(req.request), "utf8");
  const r = await run(
    req.python ?? locatePython(),
    ["optimise-layout", "--request", { file: "layout.json" }],
    dir,
    req.timeoutMs ?? 60_000,
    {
      inputs: ["layout.json"],
    },
  );
  const raw = lastJson(r.stdout) as { ok?: boolean; error?: { message?: string } } | null;
  if (raw && raw.ok === false)
    throw new BimError("SPEC_INVALID", raw.error?.message ?? "the layout request was refused");
  const parsed = layoutSchema.safeParse(raw);
  if (!parsed.success)
    throw new BimError(
      "BAD_OUTPUT",
      `the optimiser gave no result (exit ${r.code}): ${(r.stderr || r.stdout).slice(-400)}`,
    );
  if (parsed.data.feasible && parsed.data.checks?.some((c) => !c.ok))
    throw new BimError("ENGINE_ERROR", "the optimiser's layout failed an independent check");
  return parsed.data;
}

/**
 * Train mode (Phase 7): read a drawing (DXF, SVG, IFC, PDF; PNG/JPEG with vision hints) into an
 * extracted plan, or for a part drawing (`mode: "part"`) an extracted part. A scanned PDF yields
 * `raster` (its page image) for the vision path instead.
 */
export async function runIngest(req: {
  workRoot: string;
  jobDir: string;
  bytes: Uint8Array;
  kind: "dxf" | "svg" | "ifc" | "png" | "jpg" | "pdf";
  mode?: "plan" | "part";
  hints?: unknown;
  timeoutMs?: number;
  python?: string;
}): Promise<{ plan?: unknown; raster?: { mediaType: string; data: string } }> {
  const root = resolve(req.workRoot);
  const dir = resolve(req.jobDir);
  if (!(dir + sep).startsWith(root + sep) || dir === root)
    throw new BimError("PATH_OUTSIDE_WORKROOT", "the job directory must be inside the work root");
  await mkdir(dir, { recursive: true });
  const file = `source.${req.kind}`;
  await writeFile(join(dir, file), req.bytes);
  const inputs = [file];
  const part = req.mode === "part";
  const args: (string | { file: string })[] = part
    ? ["ingest-part", "--file", { file }]
    : ["ingest", "--file", { file }, "--kind", req.kind];
  if (req.hints !== undefined) {
    await writeFile(join(dir, "hints.json"), JSON.stringify(req.hints), "utf8");
    inputs.push("hints.json");
    args.push("--hints", { file: "hints.json" });
  }
  const r = await run(req.python ?? locatePython(), args, dir, req.timeoutMs ?? 180_000, {
    inputs,
  });
  const raw = lastJson(r.stdout) as {
    ok?: boolean;
    plan?: unknown;
    raster?: { mediaType: string; data: string };
    error?: { message?: string };
  } | null;
  if (raw?.ok === true) return raw.raster ? { raster: raw.raster } : { plan: raw.plan };
  if (raw && raw.ok === false)
    throw new BimError("SPEC_INVALID", raw.error?.message ?? "the drawing could not be read");
  throw new BimError(
    "BAD_OUTPUT",
    `ingest gave no result (exit ${r.code}): ${(r.stderr || r.stdout).slice(-400)}`,
  );
}

/** Train mode: rasterise a DXF drawing (outlined text included) so a vision model can read it. */
export async function runRenderDrawing(req: {
  workRoot: string;
  jobDir: string;
  bytes: Uint8Array;
  timeoutMs?: number;
  python?: string;
}): Promise<{ png: Uint8Array; width: number; height: number }> {
  const root = resolve(req.workRoot);
  const dir = resolve(req.jobDir);
  if (!(dir + sep).startsWith(root + sep) || dir === root)
    throw new BimError("PATH_OUTSIDE_WORKROOT", "the job directory must be inside the work root");
  await mkdir(join(dir, "out"), { recursive: true });
  await writeFile(join(dir, "source.dxf"), req.bytes);
  const r = await run(
    req.python ?? locatePython(),
    ["render-drawing", "--file", { file: "source.dxf" }, "--out", { file: "out/render.png" }],
    dir,
    req.timeoutMs ?? 180_000,
    { inputs: ["source.dxf"], outputDir: "out" },
  );
  const raw = lastJson(r.stdout) as {
    ok?: boolean;
    width?: number;
    height?: number;
    error?: { message?: string };
  } | null;
  if (!raw?.ok)
    throw new BimError(
      raw ? "SPEC_INVALID" : "BAD_OUTPUT",
      raw?.error?.message ?? `render gave no result (exit ${r.code})`,
    );
  return {
    png: new Uint8Array(await readFile(join(dir, "out", "render.png"))),
    width: raw.width ?? 0,
    height: raw.height ?? 0,
  };
}
