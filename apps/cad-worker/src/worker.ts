import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { ConvexHttpClient } from "convex/browser";
import {
  buildAssemblyFromSpec,
  buildFromSpec,
  type AssemblyResult,
  CadError,
  CommandRegistry,
  DRAWING_FORMATS,
  EXPORT_FORMATS,
  locateEngine,
  modifyFromSpec,
  type BuildStage,
  type CadExportFormat,
  type DesignResult,
  type EngineInfo,
  type FeatureRef,
  type ProducedFile,
} from "@formgrid/cad-adapter";
import { parseDesignSpecification, type DesignSpecification } from "@formgrid/design-schema";
import {
  createSigner,
  jobOutputKey,
  NON_RETRYABLE_ERRORS,
  type ObjectSigner,
  type StorageConfig,
  createLogger,
} from "@formgrid/shared";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../../convex/_generated/api.js";
import type { Id } from "../../../convex/_generated/dataModel.js";

type Claim = NonNullable<FunctionReturnType<typeof api.worker.claimJob>>;

export interface WorkerConfig {
  convexUrl: string;
  workerSecret: string;
  workerId: string;
  /** Each job gets <workRoot>/<projectId>/<jobId>; the engine may touch nothing else. */
  workRoot: string;
  cacheDir: string;
  storage: StorageConfig;
  pollMs: number;
  callTimeoutMs: number;
}

class CancelledError extends Error {}

const STAGE_STATUS: Record<BuildStage | "uploading", "running" | "validating" | "exporting"> = {
  translating: "running",
  modelling: "running",
  validating: "validating",
  drawing: "validating",
  saving: "exporting",
  exporting: "exporting",
  uploading: "exporting",
};

const STAGE_TEXT: Record<BuildStage | "uploading", string> = {
  translating: "translating the specification into engine commands",
  modelling: "building or modifying the model in SolidCraft",
  validating: "measuring the model and checking it against the specification",
  drawing: "making the technical drawing in the engine",
  saving: "saving the native design file",
  exporting: "exporting GLB (viewer), STEP, STL and the drawing",
  uploading: "uploading files to project storage",
};

const FILE_NAMES: Record<ProducedFile["kind"], { name: string; mime: string }> = {
  native: { name: "design.sc", mime: "application/octet-stream" },
  glb: { name: "model.glb", mime: EXPORT_FORMATS.glb.mime },
  step: { name: "model.step", mime: EXPORT_FORMATS.step.mime },
  stl: { name: "model.stl", mime: EXPORT_FORMATS.stl.mime },
  iges: { name: "model.igs", mime: EXPORT_FORMATS.iges.mime },
  obj: { name: "model.obj", mime: EXPORT_FORMATS.obj.mime },
  "3mf": { name: "model.3mf", mime: EXPORT_FORMATS["3mf"].mime },
  drawing_svg: { name: "drawing.svg", mime: DRAWING_FORMATS.svg.mime },
  drawing_svg_blueprint: { name: "drawing-blueprint.svg", mime: DRAWING_FORMATS.svg.mime },
  drawing_pdf: { name: "drawing.pdf", mime: DRAWING_FORMATS.pdf.mime },
  drawing_dxf: { name: "drawing.dxf", mime: DRAWING_FORMATS.dxf.mime },
};

export class CadWorker {
  private readonly client: ConvexHttpClient;
  private readonly signer: ObjectSigner;
  private engine!: EngineInfo;
  private registry!: CommandRegistry;
  private stopping = false;

  private readonly logger = createLogger("cad-worker");
  private lastBeat = 0;
  private lastErrorReport = 0;

  constructor(private readonly cfg: WorkerConfig) {
    this.client = new ConvexHttpClient(cfg.convexUrl);
    this.signer = createSigner(cfg.storage);
  }

  async init(): Promise<void> {
    this.engine = await locateEngine();
    this.registry = await CommandRegistry.discover(this.engine, this.cfg.cacheDir);
    await this.client.query(api.worker.ping, { secret: this.cfg.workerSecret });
    this.logger.info(
      `engine solidcraft ${this.engine.version}, ${this.registry.size} commands; connected to ${this.cfg.convexUrl}`,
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
        service: "cad-worker",
        version: `solidcraft ${this.engine?.version ?? "?"}`,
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
        service: "cad-worker",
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

  /** Claim and run at most one job. Returns true if a job was processed. */
  async tick(): Promise<boolean> {
    const claim = await this.client.mutation(api.worker.claimJob, {
      secret: this.cfg.workerSecret,
      workerId: this.cfg.workerId,
    });
    if (!claim) return false;
    await this.process(claim);
    return true;
  }

  private async progress(jobId: Id<"designJobs">, stage: BuildStage | "uploading"): Promise<void> {
    if (process.env.WORKER_HEALTH_FILE)
      await writeFile(process.env.WORKER_HEALTH_FILE, String(Date.now())).catch(() => undefined);
    const r = await this.client.mutation(api.worker.reportProgress, {
      secret: this.cfg.workerSecret,
      workerId: this.cfg.workerId,
      jobId,
      status: STAGE_STATUS[stage],
      stage,
      message: STAGE_TEXT[stage],
    });
    if (r.cancelRequested) throw new CancelledError("cancelled by the user");
  }

  private parse(raw: unknown, what: string): DesignSpecification {
    const parsed = parseDesignSpecification(raw);
    if (!parsed.ok) {
      throw new CadError(
        "TRANSLATION_FAILED",
        `${what}: ${parsed.issues.map((i) => `${i.path}: ${i.message}`).join("; ")}`,
      );
    }
    return parsed.spec;
  }

  /** The parent revision's native design, fetched through a short-lived signed URL. */
  private async fetchParent(key: string, workDir: string): Promise<void> {
    const url = await this.signer.sign({ key, method: "GET", expiresInSeconds: 120 });
    const res = await fetch(url);
    if (!res.ok) {
      throw new CadError("PARENT_UNAVAILABLE", `parent design download failed: HTTP ${res.status}`);
    }
    await writeFile(join(workDir, "parent.sc"), Buffer.from(await res.arrayBuffer()));
  }

  private async process(claim: Claim): Promise<void> {
    const { jobId, projectId } = claim;
    const workDir = resolve(this.cfg.workRoot, projectId, jobId);
    const jobLog = this.logger.child({ workerId: this.cfg.workerId, jobId, projectId });
    const log = (m: string) => jobLog.info(m);
    try {
      const spec = this.parse(claim.spec, "specification");
      await rm(workDir, { recursive: true, force: true });
      await mkdir(workDir, { recursive: true });
      // Imported part (4.9.1): fetch its source file into the job folder first. The key must be an
      // attachment of this very project (the backend checked it too).
      let importSourcePath: string | undefined;
      const imported = spec.components.length === 1 ? spec.components[0]?.source : undefined;
      if (imported) {
        if (!imported.storageKey.startsWith(`projects/${projectId}/attachments/`))
          throw new CadError(
            "UNSUPPORTED_FORMAT",
            "the imported part's source is not an attachment of this project",
          );
        const url = await this.signer.sign({
          key: imported.storageKey,
          method: "GET",
          expiresInSeconds: 120,
        });
        const res = await fetch(url);
        if (!res.ok)
          throw new CadError(
            "UNSUPPORTED_FORMAT",
            `the source file could not be downloaded (HTTP ${res.status})`,
          );
        importSourcePath = resolve(workDir, `upload.${imported.format}`);
        await writeFile(importSourcePath, Buffer.from(await res.arrayBuffer()));
      }
      const common = {
        ...(importSourcePath ? { importSourcePath } : {}),
        engine: this.engine,
        registry: this.registry,
        workDir,
        fileBase: "design",
        spec,
        exports: ["glb", "step", "stl", "iges", "obj", "3mf"] as CadExportFormat[],
        meshQuality: claim.meshQuality,
        callTimeoutMs: this.cfg.callTimeoutMs,
        onStage: (st: BuildStage) => this.progress(jobId, st),
        drawing: {
          title: spec.name || claim.projectName,
          partNumber: `FG-${projectId.slice(-8).toUpperCase()}`,
          revision: claim.revisionNumber,
          date: new Date().toISOString().slice(0, 10),
          description: claim.parent
            ? `Modification of revision ${claim.parent.number}`
            : "Initial engine build",
        },
      };
      let result: DesignResult;
      if (claim.type === "cad_modify") {
        if (!claim.parent) throw new CadError("PARENT_UNAVAILABLE", "modify job without a parent");
        await this.fetchParent(claim.parent.nativeKey, workDir);
        result = await modifyFromSpec({
          ...common,
          parentFileBase: "parent",
          parentSpec: this.parse(claim.parent.spec, "parent specification"),
          ...(claim.parent.features
            ? { parentFeatures: claim.parent.features as FeatureRef[] }
            : {}),
        });
      } else if (spec.components.length > 1) {
        // Assemblies (Phase 4): each part in its own component, placed, interference-checked.
        result = await buildAssemblyFromSpec(common);
      } else {
        result = await buildFromSpec(common);
      }
      const assembly = (result as Partial<AssemblyResult>).assembly;
      log(
        `${claim.type}: ${result.validation.status}, ${result.measure.total.volume_mm3.toFixed(3)} mm³`,
      );

      await this.progress(jobId, "uploading");
      const files = [];
      for (const f of result.files) {
        const meta = FILE_NAMES[f.kind];
        const key = jobOutputKey(projectId, jobId, meta.name);
        const body = await readFile(f.path);
        const url = await this.signer.sign({
          key,
          method: "PUT",
          expiresInSeconds: 300,
          contentType: meta.mime,
          maxBytes: body.byteLength,
        });
        const res = await fetch(url, {
          method: "PUT",
          headers: { "content-type": meta.mime },
          body,
        });
        if (!res.ok) throw new Error(`upload of ${basename(f.path)} failed: HTTP ${res.status}`);
        files.push({
          kind: f.kind,
          storageKey: key,
          bytes: f.bytes,
          sha256: f.sha256,
          mimeType: meta.mime,
          fileName: meta.name,
        });
      }

      const b = result.measure.bodies;
      const d = result.detail;
      await this.client.mutation(api.worker.completeJob, {
        secret: this.cfg.workerSecret,
        workerId: this.cfg.workerId,
        jobId,
        engineVersion: result.engineVersion,
        parameters: result.translated.parameters,
        commands: result.translated.commands,
        operations: result.operations,
        features: result.features,
        ...(d
          ? {
              inspection: {
                areaMm2: d.area_mm2,
                faces: d.faces,
                edges: d.edges,
                vertices: d.vertices,
                faceTypes: d.face_types,
                centerOfMass: d.center_of_mass,
                ...(result.material
                  ? {
                      material: result.material.name,
                      densityGPerCm3: result.material.densityGPerCm3,
                      massG: result.material.massG,
                    }
                  : {}),
              },
            }
          : {}),
        ...(assembly
          ? {
              assembly: {
                parts: assembly.parts.map((p) => ({
                  id: p.id,
                  name: p.name,
                  bodyName: p.bodyName,
                  quantity: p.quantity,
                  bboxMin: p.bboxMin,
                  bboxMax: p.bboxMax,
                  volumeMm3: p.volumeMm3,
                  ...(p.material ? { material: p.material } : {}),
                  ...(p.massG !== undefined ? { massG: p.massG } : {}),
                })),
                interferences: assembly.interferences.map((x) => ({
                  a: x.a,
                  b: x.b,
                  volumeMm3: x.volume_mm3,
                })),
                pairsChecked: assembly.pairsChecked,
                joints: assembly.joints.map((j) => ({
                  id: j.id,
                  type: j.type,
                  a: j.a,
                  b: j.b,
                  dof: j.dof,
                  expectedDof: j.expectedDof,
                })),
              },
            }
          : {}),
        measured: {
          volumeMm3: result.measure.total.volume_mm3,
          bboxMin: [0, 1, 2].map((i) => Math.min(...b.map((x) => x.bbox.min[i]!))),
          bboxMax: [0, 1, 2].map((i) => Math.max(...b.map((x) => x.bbox.max[i]!))),
          bodyCount: result.measure.body_count,
        },
        validation: {
          status: result.validation.status,
          findings: result.validation.findings.map((f) => ({
            check: f.check,
            severity: f.severity,
            message: f.message,
            ...(f.expected !== undefined ? { expected: f.expected } : {}),
            ...(f.actual !== undefined ? { actual: f.actual } : {}),
          })),
        },
        files,
      });
      log("completed");
    } catch (e) {
      const cancelled = e instanceof CancelledError;
      const code = cancelled ? "CANCELLED" : e instanceof CadError ? e.code : "WORKER_ERROR";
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
      // Files live in object storage now; the work dir is scratch space (disk limits, §17).
      await rm(workDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}

export function configFromEnv(env: NodeJS.ProcessEnv): WorkerConfig {
  const need = (k: string) => {
    const v = env[k];
    if (!v) throw new Error(`${k} is not set`);
    return v;
  };
  const storage: StorageConfig =
    (env.STORAGE_BACKEND ?? "s3") === "local"
      ? {
          kind: "local",
          baseUrl: need("LOCAL_STORAGE_URL"),
          secret: need("STORAGE_SIGNING_SECRET"),
        }
      : {
          kind: "s3",
          endpoint: need("S3_ENDPOINT"),
          region: env.S3_REGION ?? "us-east-1",
          bucket: need("S3_BUCKET"),
          accessKeyId: need("S3_ACCESS_KEY_ID"),
          secretAccessKey: need("S3_SECRET_ACCESS_KEY"),
        };
  return {
    convexUrl: need("CONVEX_URL"),
    workerSecret: need("WORKER_SECRET"),
    workerId: env.WORKER_ID ?? `cad-${process.pid}`,
    workRoot: resolve(env.CAD_WORK_ROOT ?? join(process.cwd(), ".data", "cad-work")),
    cacheDir: resolve(env.CAD_CACHE_DIR ?? join(process.cwd(), ".data", "cache")),
    storage,
    pollMs: Number(env.WORKER_POLL_MS ?? 1500),
    callTimeoutMs: Number(env.CAD_CALL_TIMEOUT_MS ?? 60_000),
  };
}
