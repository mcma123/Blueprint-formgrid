import { open, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { ConvexHttpClient } from "convex/browser";
import type { FunctionReturnType } from "convex/server";
import {
  BIM_FILES,
  BimError,
  bimEngineVersion,
  locatePython,
  runBimBuild,
  runIngest,
  runRenderDrawing,
  type BimFile,
  type BimReport,
} from "@formgrid/bim-adapter";
import {
  buildingExpectation,
  expectedBuildingAreas,
  formBuildingExpectation,
  isFormBuilding,
  parseBuildingSpecification,
  parseFormBuilding,
  toMetres,
  type BuildingSpecification,
  type FormBuildingSpecification,
} from "@formgrid/design-schema";
import { validateBuilding, type ExportCheck } from "@formgrid/geometry-validation";
import {
  createSigner,
  jobOutputKey,
  NON_RETRYABLE_ERRORS,
  storageConfigFromEnv,
  type ObjectSigner,
  type StorageConfig,
  createLogger,
} from "@formgrid/shared";
import { api } from "../../../convex/_generated/api.js";
import type { Id } from "../../../convex/_generated/dataModel.js";

type Claim = NonNullable<FunctionReturnType<typeof api.worker.claimJob>>;

export interface BimWorkerConfig {
  convexUrl: string;
  workerSecret: string;
  workerId: string;
  /** Each job gets <workRoot>/<projectId>/<jobId>; the engine may touch nothing else. */
  workRoot: string;
  storage: StorageConfig;
  pollMs: number;
  timeoutMs: number;
  python?: string;
}

class CancelledError extends Error {}

type Stage = "modelling" | "validating" | "uploading";
const STAGE: Record<Stage, { status: "running" | "validating" | "exporting"; text: string }> = {
  modelling: {
    status: "running",
    text: "building the IFC model with IfcOpenShell, then measuring it and deriving plans, elevations, section and GLB",
  },
  validating: {
    status: "validating",
    text: "checking areas, openings, envelope, schema and files against the specification",
  },
  uploading: {
    status: "exporting",
    text: "uploading the IFC and derived files to project storage",
  },
};

async function headTail(path: string, bytes: number): Promise<[Uint8Array, Uint8Array]> {
  const fh = await open(path, "r");
  try {
    const head = Buffer.alloc(Math.min(512, bytes));
    const tail = Buffer.alloc(Math.min(256, bytes));
    await fh.read(head, 0, head.length, 0);
    await fh.read(tail, 0, tail.length, Math.max(0, bytes - tail.length));
    return [head, tail];
  } finally {
    await fh.close();
  }
}

/** Revision parameters (shown and compared in History): the spec's key lengths in mm. */
/** Free-form (2.0): the sizes the author chose, per level and element (metres → mm). */
function formParametersOf(spec: FormBuildingSpecification) {
  const mm = (v: number) => +(v * 1000).toFixed(6);
  const out: { name: string; key: string; valueMm: number; group: string }[] = [];
  for (const l of spec.building.levels)
    out.push({
      name: `${l.name} height`,
      key: `level.${l.id}.height`,
      valueMm: mm(l.height),
      group: "levels",
    });
  for (const el of spec.building.elements) {
    const g = el.geometry;
    const n = el.name ?? el.id;
    const add = (what: string, k: string, v: number | undefined) => {
      if (v !== undefined)
        out.push({
          name: `${n} ${what}`,
          key: `element.${el.id}.${k}`,
          valueMm: mm(v),
          group: el.role,
        });
    };
    if (g.type === "wall") {
      add("thickness", "thickness", g.thickness);
      add("height", "height", g.height);
    } else if (g.type === "extrusion") add("height", "height", g.height);
    else if (g.type === "dome") {
      add("radius", "radius", g.radius);
      add("rise", "rise", g.rise ?? g.radius);
      add("thickness", "thickness", g.thickness);
    }
    if (out.length >= 200) break;
  }
  return out;
}

function parametersOf(spec: BuildingSpecification) {
  const mm = (v: number) => +(toMetres(v, spec.units) * 1000).toFixed(6);
  const out = [
    {
      name: "Exterior wall thickness",
      key: "walls.exteriorThickness",
      valueMm: mm(spec.building.walls.exteriorThickness),
      group: "walls",
    },
    {
      name: "Interior wall thickness",
      key: "walls.interiorThickness",
      valueMm: mm(spec.building.walls.interiorThickness),
      group: "walls",
    },
  ];
  for (const st of spec.building.storeys) {
    out.push({
      name: `${st.name} height`,
      key: `storey.${st.id}.height`,
      valueMm: mm(st.height),
      group: "storeys",
    });
    for (const r of st.rooms) {
      out.push({
        name: `${r.name} width`,
        key: `room.${r.id}.width`,
        valueMm: mm(r.width),
        group: "rooms",
      });
      out.push({
        name: `${r.name} depth`,
        key: `room.${r.id}.depth`,
        valueMm: mm(r.depth),
        group: "rooms",
      });
    }
  }
  return out;
}

export class BimWorker {
  private readonly client: ConvexHttpClient;
  private readonly signer: ObjectSigner;
  private engineVersion = "";
  private python = "";
  private stopping = false;

  private readonly logger = createLogger("bim-worker");
  private lastBeat = 0;
  private lastErrorReport = 0;

  constructor(private readonly cfg: BimWorkerConfig) {
    this.client = new ConvexHttpClient(cfg.convexUrl);
    this.signer = createSigner(cfg.storage);
  }

  async init(): Promise<void> {
    this.python = this.cfg.python ?? locatePython();
    const v = await bimEngineVersion(this.python);
    this.engineVersion = `IfcOpenShell ${v.ifcopenshell}`;
    await this.client.query(api.worker.ping, { secret: this.cfg.workerSecret });
    this.logger.info(
      `engine ${this.engineVersion} (Python ${v.python}); connected to ${this.cfg.convexUrl}`,
      { workerId: this.cfg.workerId },
    );
  }

  stop(): void {
    this.stopping = true;
  }

  /** Monitoring (5.5.2): at most every 30 s; a failed beat is logged, never fatal. */
  private async heartbeat(): Promise<void> {
    // Container health (6.3.5): the loop is alive while this file keeps being touched.
    const healthFile = process.env.WORKER_HEALTH_FILE;
    if (healthFile) await writeFile(healthFile, String(Date.now())).catch(() => undefined);
    if (Date.now() - this.lastBeat < 30_000) return;
    this.lastBeat = Date.now();
    await this.client
      .mutation(api.ops.heartbeat, {
        secret: this.cfg.workerSecret,
        workerId: this.cfg.workerId,
        service: "bim-worker",
        version: this.engineVersion ?? "?",
      })
      .catch((e: unknown) =>
        this.logger.warn("heartbeat failed", { workerId: this.cfg.workerId, err: e }),
      );
  }

  /** Error tracking (5.5.3): poll-loop failures, at most one report a minute. */
  private async reportPollError(e: unknown): Promise<void> {
    if (Date.now() - this.lastErrorReport < 60_000) return;
    this.lastErrorReport = Date.now();
    const err = e instanceof Error ? e : new Error(String(e));
    await this.client
      .mutation(api.ops.reportError, {
        secret: this.cfg.workerSecret,
        service: "bim-worker",
        code: (err as { code?: string }).code ?? err.name,
        message: err.message,
      })
      .catch(() => undefined);
  }

  async runForever(): Promise<void> {
    while (!this.stopping) {
      await this.heartbeat();
      const worked = await this.tick().catch(async (e: unknown) => {
        this.logger.error("poll failed", { workerId: this.cfg.workerId, err: e });
        await this.reportPollError(e);
        return false;
      });
      if (!worked) await new Promise((r) => setTimeout(r, this.cfg.pollMs));
    }
  }

  async tick(): Promise<boolean> {
    const claim = await this.client.mutation(api.worker.claimJob, {
      secret: this.cfg.workerSecret,
      workerId: this.cfg.workerId,
      engines: ["ifcopenshell"],
    });
    if (claim) {
      await this.process(claim);
      return true;
    }
    // Train mode (Phase 7): read drawings between building jobs.
    const train = await this.client.mutation(api.train.claimJob, {
      secret: this.cfg.workerSecret,
      workerId: this.cfg.workerId,
    });
    if (!train) return false;
    await this.processTrain(train);
    return true;
  }

  private async processTrain(
    job: NonNullable<FunctionReturnType<typeof api.train.claimJob>>,
  ): Promise<void> {
    const jobDir = resolve(this.cfg.workRoot, "train", job.jobId);
    const log = this.logger.child({
      workerId: this.cfg.workerId,
      trainJobId: job.jobId,
      kind: job.kind,
    });
    try {
      const url = await this.signer.sign({
        key: job.storageKey,
        method: "GET",
        expiresInSeconds: 120,
      });
      const res = await fetch(url);
      if (!res.ok)
        throw new BimError(
          "SPEC_INVALID",
          `the drawing could not be downloaded (HTTP ${res.status})`,
        );
      const bytes = new Uint8Array(await res.arrayBuffer());
      const done = (extra: {
        plan?: unknown;
        raster?: { storageKey: string; kind: "png" | "jpg" };
        render?: { storageKey: string };
      }) =>
        this.client.mutation(api.train.completeJob, {
          secret: this.cfg.workerSecret,
          workerId: this.cfg.workerId,
          jobId: job.jobId,
          ...extra,
        });
      const store = async (name: string, mime: string, body: Uint8Array) => {
        if (!job.projectId)
          throw new BimError("SPEC_INVALID", "this drawing has no project to store an image in");
        const key = jobOutputKey(job.projectId, `train-${job.jobId}`, name);
        const put = await this.signer.sign({
          key,
          method: "PUT",
          expiresInSeconds: 300,
          contentType: mime,
          maxBytes: body.byteLength,
        });
        const up = await fetch(put, {
          method: "PUT",
          headers: { "content-type": mime },
          body: Buffer.from(body),
        });
        if (!up.ok) throw new Error(`upload of ${name} failed: HTTP ${up.status}`);
        return key;
      };
      if (job.stage === "render") {
        // Part drawings: a raster of the sheet (outlined text included) for the vision reader.
        const r = await runRenderDrawing({
          workRoot: this.cfg.workRoot,
          jobDir,
          bytes,
          ...(this.python ? { python: this.python } : {}),
          timeoutMs: this.cfg.timeoutMs,
        });
        await done({ render: { storageKey: await store("render.png", "image/png", r.png) } });
        log.info("drawing rendered for reading", { width: r.width, height: r.height });
        return;
      }
      const result = await runIngest({
        workRoot: this.cfg.workRoot,
        jobDir,
        bytes,
        kind: job.kind,
        mode: job.mode,
        ...(job.hints ? { hints: job.hints } : {}),
        ...(this.python ? { python: this.python } : {}),
        timeoutMs: this.cfg.timeoutMs,
      });
      if (result.raster) {
        // A scanned PDF: its page image goes to the vision path.
        const jpg = result.raster.mediaType === "image/jpeg";
        const img = Uint8Array.from(atob(result.raster.data), (ch) => ch.charCodeAt(0));
        const key = await store(jpg ? "page.jpg" : "page.png", result.raster.mediaType, img);
        await done({ raster: { storageKey: key, kind: jpg ? "jpg" : "png" } });
        log.info("scanned page extracted");
        return;
      }
      await done({ plan: result.plan });
      log.info("drawing read");
    } catch (e) {
      const code = e instanceof BimError ? e.code : "ENGINE_ERROR";
      const message = e instanceof Error ? e.message : String(e);
      log.warn("drawing not read", { code, message });
      await this.client
        .mutation(api.train.failJob, {
          secret: this.cfg.workerSecret,
          workerId: this.cfg.workerId,
          jobId: job.jobId,
          code,
          message: message.slice(0, 500),
        })
        .catch((err: unknown) => this.logger.error("could not report train failure", { err }));
    } finally {
      await rm(jobDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  private async progress(jobId: Id<"designJobs">, stage: Stage): Promise<void> {
    if (process.env.WORKER_HEALTH_FILE)
      await writeFile(process.env.WORKER_HEALTH_FILE, String(Date.now())).catch(() => undefined);
    const r = await this.client.mutation(api.worker.reportProgress, {
      secret: this.cfg.workerSecret,
      workerId: this.cfg.workerId,
      jobId,
      status: STAGE[stage].status,
      stage,
      message: STAGE[stage].text,
    });
    if (r.cancelRequested) throw new CancelledError("cancelled by the user");
  }

  private async upload(projectId: string, jobId: string, f: BimFile, name: string) {
    const mime = BIM_FILES[f.kind].mime;
    const key = jobOutputKey(projectId, jobId, name);
    const body = await readFile(f.path);
    const url = await this.signer.sign({
      key,
      method: "PUT",
      expiresInSeconds: 300,
      contentType: mime,
      maxBytes: body.byteLength,
    });
    const res = await fetch(url, { method: "PUT", headers: { "content-type": mime }, body });
    if (!res.ok) throw new Error(`upload of ${name} failed: HTTP ${res.status}`);
    return {
      kind: f.kind,
      storageKey: key,
      bytes: f.bytes,
      sha256: f.sha256,
      mimeType: mime,
      fileName: name,
    };
  }

  private async process(claim: Claim): Promise<void> {
    const { jobId, projectId } = claim;
    const jobDir = resolve(this.cfg.workRoot, projectId, jobId);
    const jobLog = this.logger.child({ workerId: this.cfg.workerId, jobId, projectId });
    const log = (m: string) => jobLog.info(m);
    try {
      if (claim.type !== "bim_generate")
        throw new BimError("SPEC_INVALID", `not a BIM job: ${claim.type}`);
      const free = isFormBuilding(claim.spec);
      const parsed = free ? parseFormBuilding(claim.spec) : parseBuildingSpecification(claim.spec);
      if (!parsed.ok)
        throw new BimError(
          "SPEC_INVALID",
          parsed.issues.map((i) => `${i.path}: ${i.message}`).join("; "),
        );
      const spec = parsed.spec;
      await rm(jobDir, { recursive: true, force: true });
      await this.progress(jobId, "modelling");
      const { files, report } = await runBimBuild({
        spec,
        workRoot: this.cfg.workRoot,
        jobDir,
        revision: claim.revisionNumber,
        timeoutMs: this.cfg.timeoutMs,
        python: this.python,
      });

      await this.progress(jobId, "validating");
      const exports: ExportCheck[] = [];
      for (const f of files) {
        const [head, tail] = await headTail(f.path, f.bytes);
        exports.push({ kind: f.kind, head, tail, bytes: f.bytes });
      }
      const validation = validateBuilding({
        expected:
          spec.schemaVersion === "2.0"
            ? formBuildingExpectation(spec)
            : buildingExpectation(spec as BuildingSpecification),
        measured: report,
        exports,
        // Curved space outlines are tessellated within 2 mm by IfcOpenShell.
        ...(spec.schemaVersion === "2.0" ? { tolerances: { areaRelative: 0.005 } } : {}),
      });
      log(`bim_generate: ${validation.status}, ${report.spaces.length} spaces`);

      await this.progress(jobId, "uploading");
      const uploaded = [];
      for (const f of files)
        uploaded.push(await this.upload(projectId, jobId, f, f.path.split(/[\\/]/).pop()!));

      await this.client.mutation(api.worker.completeBimJob, {
        secret: this.cfg.workerSecret,
        workerId: this.cfg.workerId,
        jobId,
        engineVersion: this.engineVersion,
        parameters:
          spec.schemaVersion === "2.0"
            ? formParametersOf(spec)
            : parametersOf(spec as BuildingSpecification),
        operations: report.operations.map((o) => ({
          command: o.op,
          params: { args: o.args, result: o.result },
        })),
        measured: {
          volumeMm3: report.physicalVolumeM3 * 1e9,
          bboxMin: report.bboxMinM.map((v) => v * 1000),
          bboxMax: report.bboxMaxM.map((v) => v * 1000),
          bodyCount: report.elements.length,
        },
        building: summary(spec, report),
        validation: {
          status: validation.status,
          findings: validation.findings.map((f) => ({
            check: f.check,
            severity: f.severity,
            message: f.message,
            ...(f.expected !== undefined ? { expected: f.expected } : {}),
            ...(f.actual !== undefined ? { actual: f.actual } : {}),
          })),
        },
        files: uploaded,
      });
      log("completed");
    } catch (e) {
      const cancelled = e instanceof CancelledError;
      const code = cancelled ? "CANCELLED" : e instanceof BimError ? e.code : "WORKER_ERROR";
      const message = e instanceof Error ? e.message : String(e);
      const retryable = !cancelled && !NON_RETRYABLE_ERRORS.has(code);
      log(`${cancelled ? "cancelled" : "failed"}: ${code} ${message}`);
      await this.client
        .mutation(api.worker.failJob, {
          secret: this.cfg.workerSecret,
          workerId: this.cfg.workerId,
          jobId,
          code,
          message: message.slice(0, 2000),
          retryable,
          cancelled,
        })
        .catch((err: unknown) => this.logger.error("could not report failure", { jobId, err }));
    } finally {
      await rm(jobDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}

/** The revision's building summary: measured values next to the spec's expected net areas. */
export function summary(spec: BuildingSpecification | FormBuildingSpecification, r: BimReport) {
  const expected = new Map(
    (spec.schemaVersion === "2.0"
      ? formBuildingExpectation(spec).rooms
      : expectedBuildingAreas(spec as BuildingSpecification).rooms
    ).map((x) => [x.id, x.netM2]),
  );
  return {
    ifcSchema: r.ifcSchema,
    storeys: r.storeys.map((s) => ({ name: s.name, elevationM: s.elevationM ?? 0 })),
    spaces: r.spaces
      .filter((s) => s.specId)
      .map((s) => ({
        specId: s.specId!,
        globalId: s.globalId,
        name: s.name,
        type: s.type ?? "other",
        storey: s.storey,
        netAreaM2: s.netAreaM2,
        expectedNetAreaM2: expected.get(s.specId!) ?? 0,
        outline: s.outline,
      })),
    netFloorAreaM2: r.spaces.reduce((a, s) => a + s.netAreaM2, 0),
    counts: r.counts,
    elements: r.elements.map((el) => ({
      name: el.name,
      ifcClass: el.ifcClass,
      globalId: el.globalId,
      storey: el.storey,
      ...(el.specId ? { specId: el.specId } : {}),
      ...(r.materials[el.name] ? { material: r.materials[el.name]! } : {}),
      volumeM3: el.volumeM3,
    })),
  };
}

export function bimConfigFromEnv(env: NodeJS.ProcessEnv): BimWorkerConfig {
  const need = (k: string) => {
    const v = env[k];
    if (!v) throw new Error(`${k} is not set`);
    return v;
  };
  return {
    convexUrl: need("CONVEX_URL"),
    workerSecret: need("WORKER_SECRET"),
    workerId: env.WORKER_ID ?? `bim-${process.pid}`,
    workRoot: resolve(env.BIM_WORK_ROOT ?? join(process.cwd(), ".data", "bim-work")),
    storage: storageConfigFromEnv(env),
    pollMs: Number(env.WORKER_POLL_MS ?? 1500),
    timeoutMs: Number(env.BIM_TIMEOUT_MS ?? 180_000),
    ...(env.BIM_PYTHON ? { python: env.BIM_PYTHON } : {}),
  };
}
