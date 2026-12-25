/**
 * @formgrid/bim-adapter: typed client for the Python IfcOpenShell BIM worker (§9, Phase 3).
 *
 * Runs `python -I -m formgrid_bim build` from the pinned virtual environment, inside one job's
 * working directory, with a minimal environment and a hard timeout. Nothing but the spec file
 * goes in; the IFC, GLB, drawings and a measurement report come out. The report is validated
 * before anyone uses it; pass/fail decisions are made by @formgrid/geometry-validation.
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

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

function childEnv(): NodeJS.ProcessEnv {
  const keep = ["PATH", "SYSTEMROOT", "WINDIR", "TEMP", "TMP", "HOME", "USERPROFILE", "LANG"];
  const env: NodeJS.ProcessEnv = {
    PYTHONHASHSEED: "0",
    PYTHONDONTWRITEBYTECODE: "1",
    PYTHONUTF8: "1",
  };
  for (const k of keep) if (process.env[k]) env[k] = process.env[k];
  return env;
}

function run(
  python: string,
  args: string[],
  cwd: string,
  timeoutMs: number,
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((done, fail) => {
    const child = spawn(python, ["-I", "-m", "formgrid_bim", ...args], {
      cwd,
      env: childEnv(),
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d: Buffer) => (stdout = (stdout + d.toString()).slice(-200_000)));
    child.stderr.on("data", (d: Buffer) => (stderr = (stderr + d.toString()).slice(-20_000)));
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      fail(new BimError("TIMEOUT", `the BIM engine did not finish within ${timeoutMs} ms`));
    }, timeoutMs);
    child.on("error", (e) => {
      clearTimeout(timer);
      fail(new BimError("ENGINE_UNAVAILABLE", `could not start the BIM engine: ${e.message}`));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      done({ code, stdout, stderr });
    });
  });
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
    ["build", "--spec", specPath, "--out", out, "--revision", String(req.revision)],
    dir,
    req.timeoutMs ?? 180_000,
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
