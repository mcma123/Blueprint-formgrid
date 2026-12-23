import { mkdir, readFile, rm } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { ConvexHttpClient } from "convex/browser";
import {
  buildFromSpec,
  CadError,
  CommandRegistry,
  EXPORT_FORMATS,
  locateEngine,
  type BuildStage,
  type EngineInfo,
  type ProducedFile,
} from "@formgrid/cad-adapter";
import { parseDesignSpecification } from "@formgrid/design-schema";
import {
  createSigner,
  jobOutputKey,
  NON_RETRYABLE_ERRORS,
  type ObjectSigner,
  type StorageConfig,
} from "@formgrid/shared";
import { api } from "../../../convex/_generated/api.js";
import type { Id } from "../../../convex/_generated/dataModel.js";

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
  saving: "exporting",
  exporting: "exporting",
  uploading: "exporting",
};

const STAGE_TEXT: Record<BuildStage | "uploading", string> = {
  translating: "translating the specification into engine commands",
  modelling: "building the model in SolidCraft",
  validating: "measuring the model and checking it against the specification",
  saving: "saving the native design file",
  exporting: "exporting GLB (viewer) and STEP",
  uploading: "uploading files to project storage",
};

const FILE_NAMES: Record<ProducedFile["kind"], { name: string; mime: string }> = {
  native: { name: "design.sc", mime: "application/octet-stream" },
  glb: { name: "model.glb", mime: EXPORT_FORMATS.glb.mime },
  step: { name: "model.step", mime: EXPORT_FORMATS.step.mime },
  stl: { name: "model.stl", mime: EXPORT_FORMATS.stl.mime },
};

export class CadWorker {
  private readonly client: ConvexHttpClient;
  private readonly signer: ObjectSigner;
  private engine!: EngineInfo;
  private registry!: CommandRegistry;
  private stopping = false;

  constructor(private readonly cfg: WorkerConfig) {
    this.client = new ConvexHttpClient(cfg.convexUrl);
    this.signer = createSigner(cfg.storage);
  }

  async init(): Promise<void> {
    this.engine = await locateEngine();
    this.registry = await CommandRegistry.discover(this.engine, this.cfg.cacheDir);
    await this.client.query(api.worker.ping, { secret: this.cfg.workerSecret });
    console.log(
      `[${this.cfg.workerId}] engine solidcraft ${this.engine.version}, ${this.registry.size} commands; connected to ${this.cfg.convexUrl}`,
    );
  }

  stop(): void {
    this.stopping = true;
  }

  async runForever(): Promise<void> {
    while (!this.stopping) {
      const worked = await this.tick().catch((e: unknown) => {
        console.error(`[${this.cfg.workerId}] poll failed:`, e);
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
    await this.process(claim.jobId, claim.projectId, claim.spec, claim.meshQuality);
    return true;
  }

  private async progress(jobId: Id<"designJobs">, stage: BuildStage | "uploading"): Promise<void> {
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

  private async process(
    jobId: Id<"designJobs">,
    projectId: Id<"projects">,
    rawSpec: unknown,
    meshQuality: "standard" | "fine" | "finest",
  ): Promise<void> {
    const workDir = resolve(this.cfg.workRoot, projectId, jobId);
    const log = (m: string) => console.log(`[${this.cfg.workerId}] job ${jobId}: ${m}`);
    try {
      const parsed = parseDesignSpecification(rawSpec);
      if (!parsed.ok) {
        throw new CadError(
          "TRANSLATION_FAILED",
          parsed.issues.map((i) => `${i.path}: ${i.message}`).join("; "),
        );
      }
      await rm(workDir, { recursive: true, force: true });
      await mkdir(workDir, { recursive: true });
      const result = await buildFromSpec({
        engine: this.engine,
        registry: this.registry,
        workDir,
        fileBase: "design",
        spec: parsed.spec,
        exports: ["glb", "step"],
        meshQuality,
        callTimeoutMs: this.cfg.callTimeoutMs,
        onStage: (s) => this.progress(jobId, s),
      });
      log(`built: ${result.validation.status}, ${result.measure.total.volume_mm3.toFixed(3)} mm³`);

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
      await this.client.mutation(api.worker.completeJob, {
        secret: this.cfg.workerSecret,
        workerId: this.cfg.workerId,
        jobId,
        engineVersion: result.engineVersion,
        parameters: result.translated.parameters,
        commands: result.translated.commands,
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
        .catch((err: unknown) => console.error("could not report failure:", err));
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
