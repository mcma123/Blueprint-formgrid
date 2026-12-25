import { v } from "convex/values";
import {
  compareSpecs,
  detectScale,
  extractedPartSchema,
  extractedPlanSchema,
  partAccuracy,
  partToDesignSpec,
  planToBuildingSpec,
  recreationAccuracy,
  type ExtractedPlan,
} from "@formgrid/recreate";
import { expectedBuildingAreas, parseBuildingSpecification } from "@formgrid/design-schema";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import {
  action,
  env,
  internalAction,
  internalMutation,
  internalQuery,
  mutation,
  query,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import { appError, requireProject, requireUser, requireWorker } from "./permissions";
import { audit, meter } from "./lib/governance";
import { checkSpecification, enqueueBuild, enqueueBuildingBuild } from "./lib/build";
import { signer } from "./lib/storage";

/**
 * Train mode (Phase 7). A drawing becomes a project: the upload is its attachment, the BIM
 * worker reads it (vector/IFC directly; scans from pixels with a vision model's reading as
 * hints; part drawings from their views), the user confirms the scale, the result is built by
 * the normal pipeline (IFC for floor plans, the CAD engine for parts), and nothing is
 * "verified" until a person confirms it. Confirmed floor plans become examples (with consent)
 * for evaluation and retrieval.
 */
type TrainKind = Doc<"trainSources">["kind"];
type Discipline = "building" | "part";
const KINDS: Record<string, TrainKind> = {
  dxf: "dxf",
  svg: "svg",
  ifc: "ifc",
  png: "png",
  jpg: "jpg",
  jpeg: "jpg",
  pdf: "pdf",
};
const LEASE_MS = 5 * 60_000;
const MAX_RASTER_BYTES = 10 * 1024 * 1024;

function kindOf(fileName: string): TrainKind {
  const ext = fileName.toLowerCase().split(".").pop() ?? "";
  const k = KINDS[ext];
  if (!k)
    throw appError("INVALID_INPUT", "Train mode reads DXF, SVG, IFC, PDF, PNG or JPEG drawings");
  return k;
}

const disciplineOf = (s: Doc<"trainSources">): Discipline => s.discipline ?? "building";

async function sourceOf(ctx: QueryCtx, projectId: Id<"projects">) {
  const s = await ctx.db
    .query("trainSources")
    .withIndex("by_project", (q) => q.eq("projectId", projectId))
    .unique();
  if (!s) throw appError("NOT_FOUND", "this project is not a recreation");
  return s;
}

/** Step 1: a new recreation project for one drawing. The user must confirm their rights. */
export const start = mutation({
  args: {
    fileName: v.string(),
    rightsConfirmed: v.literal(true),
    discipline: v.optional(v.union(v.literal("building"), v.literal("part"))),
  },
  handler: async (ctx, { fileName, discipline = "building" }) => {
    const user = await requireUser(ctx);
    const kind = kindOf(fileName);
    if (discipline === "part" && kind !== "dxf")
      throw appError("INVALID_INPUT", "part drawings are read from DXF files for now");
    const base = fileName.replace(/\.[^.]+$/, "").slice(0, 80) || "drawing";
    const now = Date.now();
    const projectId = await ctx.db.insert("projects", {
      ownerId: user._id,
      name: `Recreation: ${base}`,
      description: `Recreated in Train mode from ${fileName.slice(-120)}`,
      category: discipline === "part" ? "mechanical" : "architectural",
      status: "draft",
      archived: false,
      meshQuality: "standard",
      updatedAt: now,
    });
    await ctx.db.insert("conversations", { projectId, ownerId: user._id });
    const sourceId = await ctx.db.insert("trainSources", {
      projectId,
      ownerId: user._id,
      fileName: fileName.slice(-200),
      kind,
      discipline,
      rightsConfirmedAt: now,
      status: "awaiting_upload",
      createdAt: now,
      updatedAt: now,
    });
    await audit(ctx, {
      projectId,
      actorId: user._id,
      action: "train.start",
      detail: `${fileName.slice(-120)}, ${discipline} (rights confirmed)`,
    });
    return { projectId, sourceId };
  },
});

async function queueJob(
  ctx: MutationCtx,
  job: {
    sourceId?: Id<"trainSources">;
    exampleId?: Id<"trainExamples">;
    evalRunId?: Id<"trainEvalRuns">;
    projectId?: Id<"projects">;
    kind: TrainKind;
    storageKey: string;
    mode?: "plan" | "part";
    stage?: "ingest" | "render";
    hints?: unknown;
  },
) {
  return ctx.db.insert("trainJobs", {
    ...job,
    status: "queued",
    attempt: 0,
    createdAt: Date.now(),
  });
}

/** Step 2: the uploaded file (a ready attachment of the project) is handed to extraction. */
export const attach = mutation({
  args: { projectId: v.id("projects"), artifactId: v.id("artifacts") },
  handler: async (ctx, { projectId, artifactId }) => {
    const { user } = await requireProject(ctx, projectId, "edit");
    const src = await sourceOf(ctx, projectId);
    if (src.status !== "awaiting_upload" && src.status !== "failed")
      throw appError("INVALID_STATE", "this drawing was already submitted");
    const a = await ctx.db.get(artifactId);
    if (!a || a.projectId !== projectId || a.kind !== "attachment" || a.status !== "ready")
      throw appError("INVALID_INPUT", "the upload is not ready or belongs to another project");
    if (kindOf(a.fileName) !== src.kind)
      throw appError("INVALID_INPUT", "the uploaded file is not the announced type");
    await meter(ctx, user._id, "job", { projectId });
    const part = disciplineOf(src) === "part";
    const raster = src.kind === "png" || src.kind === "jpg";
    await ctx.db.patch(src._id, {
      artifactId,
      status: raster ? "reading" : "queued",
      error: undefined,
      updatedAt: Date.now(),
    });
    if (raster) await ctx.scheduler.runAfter(0, internal.train.readRaster, { sourceId: src._id });
    else
      await queueJob(ctx, {
        sourceId: src._id,
        projectId,
        kind: src.kind,
        storageKey: a.storageKey,
        mode: part ? "part" : "plan",
        // Part drawings are first rendered so a vision model can read their numbers.
        stage: part ? "render" : "ingest",
      });
  },
});

export const rasterContext = internalQuery({
  args: {
    sourceId: v.optional(v.id("trainSources")),
    exampleId: v.optional(v.id("trainExamples")),
  },
  handler: async (ctx, a) => {
    if (a.sourceId) {
      const s = await ctx.db.get(a.sourceId);
      const art = s?.artifactId ? await ctx.db.get(s.artifactId) : null;
      if (!s || !art) return null;
      const part = disciplineOf(s) === "part";
      // Which image the model reads: a part's rendering, a scanned PDF's page, or the upload.
      const key = part ? s.previewKey : (s.rasterKey ?? art.storageKey);
      const kind = part ? "png" : (s.rasterKind ?? s.kind);
      if (!key) return null;
      return { storageKey: key, kind, part, projectId: s.projectId };
    }
    const e = a.exampleId ? await ctx.db.get(a.exampleId) : null;
    return e
      ? { storageKey: e.storageKey, kind: e.kind, part: false, projectId: e.projectId }
      : null;
  },
});

function imageSize(b: Uint8Array): { width: number; height: number } | null {
  if (b[0] === 0x89 && b[1] === 0x50) {
    const dv = new DataView(b.buffer, b.byteOffset);
    return { width: dv.getUint32(16), height: dv.getUint32(20) };
  }
  if (b[0] === 0xff && b[1] === 0xd8) {
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) return null;
      const marker = b[i + 1]!;
      const len = (b[i + 2]! << 8) | b[i + 3]!;
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker))
        return { height: (b[i + 5]! << 8) | b[i + 6]!, width: (b[i + 7]! << 8) | b[i + 8]! };
      i += 2 + len;
    }
  }
  return null;
}

function toBase64(b: Uint8Array): string {
  let s = "";
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
}

/** Vision path: the agent's model reads a scan (labels, dimensions, openings) or a part drawing (numbers). */
export const readRaster = internalAction({
  args: {
    sourceId: v.optional(v.id("trainSources")),
    exampleId: v.optional(v.id("trainExamples")),
    evalRunId: v.optional(v.id("trainEvalRuns")),
    /** Evaluation of a scanned-PDF example: the page image the worker just extracted. */
    storageKey: v.optional(v.string()),
    kind: v.optional(v.union(v.literal("png"), v.literal("jpg"))),
  },
  handler: async (ctx, a): Promise<void> => {
    const fail = async (code: string, message: string): Promise<void> => {
      if (a.sourceId)
        await ctx.runMutation(internal.train.markFailed, { sourceId: a.sourceId, code, message });
      if (a.evalRunId && a.exampleId)
        await ctx.runMutation(internal.train.recordEval, {
          evalRunId: a.evalRunId,
          exampleId: a.exampleId,
          error: `${code}: ${message}`,
        });
    };
    const c: {
      storageKey: string;
      kind: TrainKind;
      part: boolean;
      projectId: Id<"projects">;
    } | null = await ctx.runQuery(internal.train.rasterContext, {
      ...(a.sourceId ? { sourceId: a.sourceId } : {}),
      ...(a.exampleId ? { exampleId: a.exampleId } : {}),
    });
    if (!c) return fail("NOT_FOUND", "the drawing is missing");
    const storageKey = a.storageKey ?? c.storageKey;
    const kind = a.kind ?? c.kind;
    if (!env.AGENT_URL || !env.AGENT_SECRET)
      return fail(
        "NOT_CONFIGURED",
        "reading drawing images needs the agent service (AGENT_URL / AGENT_SECRET)",
      );
    const url = await signer().sign({ key: storageKey, method: "GET", expiresInSeconds: 120 });
    const res = await fetch(url);
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (!res.ok || bytes.length > MAX_RASTER_BYTES)
      return fail("UNREADABLE", "the image could not be read (or is over 10 MB)");
    const size = imageSize(bytes);
    if (!size) return fail("UNREADABLE", "not a PNG or JPEG image");
    let body!: {
      kind?: string;
      reading?: { isFloorPlan?: boolean; isEngineeringDrawing?: boolean };
      code?: string;
      message?: string;
    };
    const payload = JSON.stringify({
      data: toBase64(bytes),
      mediaType: kind === "png" ? "image/png" : "image/jpeg",
      ...size,
      ...(c.part ? { mode: "part" } : {}),
    });
    // Model readings vary run to run: a floor plan read without any dimension string (no scale
    // possible) is read once more before the user is asked for the scale by hand.
    for (let attempt = 0; ; attempt++) {
      try {
        const r = await fetch(`${env.AGENT_URL.replace(/\/$/, "")}/v1/read-plan`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${env.AGENT_SECRET}`,
          },
          body: payload,
        });
        body = await r.json();
      } catch (e) {
        return fail("AGENT_UNREACHABLE", String(e).slice(0, 200));
      }
      const dims = (body.reading as { dimensions?: unknown[] } | undefined)?.dimensions;
      if (
        c.part ||
        attempt >= 1 ||
        body.kind !== "reading" ||
        (Array.isArray(dims) && dims.length > 0)
      )
        break;
    }
    if (body.kind !== "reading" || !body.reading)
      return fail(body.code ?? "AGENT_ERROR", body.message ?? "the drawing could not be read");
    if (c.part ? !body.reading.isEngineeringDrawing : !body.reading.isFloorPlan)
      return fail(
        "NOT_A_PLAN",
        c.part
          ? "the image does not look like a part drawing"
          : "the image does not look like a floor plan",
      );
    await ctx.runMutation(internal.train.queueRaster, {
      ...(a.sourceId ? { sourceId: a.sourceId } : {}),
      ...(a.exampleId ? { exampleId: a.exampleId } : {}),
      ...(a.evalRunId ? { evalRunId: a.evalRunId } : {}),
      ...(a.storageKey ? { storageKey: a.storageKey } : {}),
      ...(a.kind ? { kind: a.kind } : {}),
      hints: body.reading,
    });
  },
});

export const queueRaster = internalMutation({
  args: {
    sourceId: v.optional(v.id("trainSources")),
    exampleId: v.optional(v.id("trainExamples")),
    evalRunId: v.optional(v.id("trainEvalRuns")),
    storageKey: v.optional(v.string()),
    kind: v.optional(v.union(v.literal("png"), v.literal("jpg"))),
    hints: v.any(),
  },
  handler: async (ctx, a) => {
    if (a.sourceId) {
      const s = await ctx.db.get(a.sourceId);
      const art = s?.artifactId ? await ctx.db.get(s.artifactId) : null;
      if (!s || !art) return;
      await ctx.db.patch(s._id, { reading: a.hints, status: "queued", updatedAt: Date.now() });
      if (disciplineOf(s) === "part")
        // The model read the numbers; the worker now reads the geometry from the DXF itself.
        await queueJob(ctx, {
          sourceId: s._id,
          projectId: s.projectId,
          kind: s.kind,
          storageKey: art.storageKey,
          mode: "part",
          stage: "ingest",
          hints: { ...a.hints, mode: "part" },
        });
      else
        await queueJob(ctx, {
          sourceId: s._id,
          projectId: s.projectId,
          kind: s.rasterKind ?? s.kind,
          storageKey: s.rasterKey ?? art.storageKey,
          mode: "plan",
          stage: "ingest",
          hints: a.hints,
        });
    } else if (a.exampleId && a.evalRunId) {
      const e = await ctx.db.get(a.exampleId);
      if (e)
        await queueJob(ctx, {
          exampleId: e._id,
          evalRunId: a.evalRunId,
          projectId: e.projectId,
          kind: a.kind ?? e.kind,
          storageKey: a.storageKey ?? e.storageKey,
          mode: "plan",
          stage: "ingest",
          hints: a.hints,
        });
    }
  },
});

export const markFailed = internalMutation({
  args: { sourceId: v.id("trainSources"), code: v.string(), message: v.string() },
  handler: async (ctx, a) => {
    await ctx.db.patch(a.sourceId, {
      status: "failed",
      error: { code: a.code.slice(0, 64), message: a.message.slice(0, 500) },
      updatedAt: Date.now(),
    });
  },
});

// ------------------------------------------------------------------ worker API (BIM worker)
export const claimJob = mutation({
  args: { secret: v.string(), workerId: v.string() },
  handler: async (ctx, a) => {
    requireWorker(a.secret);
    const now = Date.now();
    const stale = await ctx.db
      .query("trainJobs")
      .withIndex("by_status_created", (q) => q.eq("status", "running"))
      .filter((q) => q.lt(q.field("leaseExpiresAt"), now))
      .first();
    const job =
      stale ??
      (await ctx.db
        .query("trainJobs")
        .withIndex("by_status_created", (q) => q.eq("status", "queued"))
        .first());
    if (!job) return null;
    if (job.attempt >= 3) {
      await failJobInternal(ctx, job, "TIMEOUT", "extraction did not finish after 3 attempts");
      return null;
    }
    await ctx.db.patch(job._id, {
      status: "running",
      claimedBy: a.workerId,
      leaseExpiresAt: now + LEASE_MS,
      attempt: job.attempt + 1,
      startedAt: now,
    });
    if (job.sourceId) await ctx.db.patch(job.sourceId, { status: "extracting", updatedAt: now });
    return {
      jobId: job._id,
      kind: job.kind,
      storageKey: job.storageKey,
      mode: job.mode ?? "plan",
      stage: job.stage ?? "ingest",
      projectId: job.projectId ?? null,
      hints: job.hints ?? null,
    };
  },
});

async function failJobInternal(
  ctx: MutationCtx,
  job: Doc<"trainJobs">,
  code: string,
  message: string,
) {
  await ctx.db.patch(job._id, {
    status: "failed",
    error: { code, message: message.slice(0, 500) },
    completedAt: Date.now(),
  });
  if (job.sourceId)
    await ctx.db.patch(job.sourceId, {
      status: "failed",
      error: { code, message: message.slice(0, 500) },
      updatedAt: Date.now(),
    });
  if (job.evalRunId && job.exampleId)
    await recordEvalResult(ctx, job.evalRunId, job.exampleId, {
      error: `${code}: ${message}`.slice(0, 300),
    });
}

export const failJob = mutation({
  args: {
    secret: v.string(),
    workerId: v.string(),
    jobId: v.id("trainJobs"),
    code: v.string(),
    message: v.string(),
  },
  handler: async (ctx, a) => {
    requireWorker(a.secret);
    const job = await ctx.db.get(a.jobId);
    if (!job || job.claimedBy !== a.workerId || job.status !== "running")
      throw appError("INVALID_STATE", "not this worker's job");
    await failJobInternal(ctx, job, a.code.slice(0, 64), a.message);
  },
});

export const completeJob = mutation({
  args: {
    secret: v.string(),
    workerId: v.string(),
    jobId: v.id("trainJobs"),
    plan: v.optional(v.any()),
    /** A scanned PDF: the worker stored its page image here for the vision path. */
    raster: v.optional(
      v.object({ storageKey: v.string(), kind: v.union(v.literal("png"), v.literal("jpg")) }),
    ),
    /** A part drawing rendered to PNG for reading and display. */
    render: v.optional(v.object({ storageKey: v.string() })),
  },
  handler: async (ctx, a) => {
    requireWorker(a.secret);
    const job = await ctx.db.get(a.jobId);
    if (!job || job.claimedBy !== a.workerId || job.status !== "running")
      throw appError("INVALID_STATE", "not this worker's job");
    // Files a worker reports must sit in the job's own project.
    const ownKey = (key: string) =>
      job.projectId !== undefined && key.startsWith(`projects/${job.projectId}/`);
    if (a.raster || a.render) {
      const key = (a.raster ?? a.render)!.storageKey;
      if (!ownKey(key))
        return failJobInternal(
          ctx,
          job,
          "BAD_OUTPUT",
          "the worker reported a file outside the project",
        );
      await ctx.db.patch(job._id, { status: "completed", completedAt: Date.now() });
      if (job.evalRunId && job.exampleId && a.raster) {
        await ctx.scheduler.runAfter(0, internal.train.readRaster, {
          exampleId: job.exampleId,
          evalRunId: job.evalRunId,
          storageKey: key,
          kind: a.raster.kind,
        });
        return;
      }
      if (!job.sourceId) return;
      await ctx.db.patch(job.sourceId, {
        ...(a.raster ? { rasterKey: key, rasterKind: a.raster.kind } : { previewKey: key }),
        status: "reading",
        updatedAt: Date.now(),
      });
      await ctx.scheduler.runAfter(0, internal.train.readRaster, { sourceId: job.sourceId });
      return;
    }
    if (job.mode === "part") {
      const parsed = extractedPartSchema.safeParse(a.plan);
      if (!parsed.success)
        return failJobInternal(
          ctx,
          job,
          "BAD_OUTPUT",
          "the extracted part has an unexpected shape",
        );
      const part = parsed.data;
      await ctx.db.patch(job._id, { status: "completed", completedAt: Date.now() });
      if (!job.sourceId) return;
      const s = part.scale;
      await ctx.db.patch(job.sourceId, {
        plan: part,
        status: part.shape ? "extracted" : "failed",
        ...(part.shape
          ? {}
          : {
              error: {
                code: "UNSUPPORTED_SHAPE",
                message:
                  part.issues.join("; ").slice(0, 500) || "the part's shape was not recognised",
              },
            }),
        // Same field as floor plans: real metres per drawing unit (here paper mm).
        ...(s
          ? {
              scale: {
                metresPerUnit: 0.001 / s.paperPerMm,
                method: s.method,
                evidence: s.evidence,
                confirmed: false,
              },
            }
          : {}),
        updatedAt: Date.now(),
      });
      return;
    }
    const parsed = extractedPlanSchema.safeParse(a.plan);
    if (!parsed.success)
      return failJobInternal(ctx, job, "BAD_OUTPUT", "the extracted plan has an unexpected shape");
    const plan = parsed.data;
    await ctx.db.patch(job._id, { status: "completed", completedAt: Date.now() });
    if (job.evalRunId && job.exampleId)
      return evaluateExample(ctx, job.evalRunId, job.exampleId, plan);
    if (!job.sourceId) return;
    const s = detectScale(plan);
    const rooms = plan.storeys.reduce((n, st) => n + st.rooms.length, 0);
    await ctx.db.patch(job.sourceId, {
      plan,
      status: rooms ? "extracted" : "failed",
      ...(rooms
        ? {}
        : {
            error: {
              code: "NO_ROOMS",
              message: plan.issues.join("; ").slice(0, 500) || "no rooms were found in the drawing",
            },
          }),
      ...("error" in s
        ? {}
        : {
            scale: {
              metresPerUnit: s.metresPerUnit,
              method: s.method,
              evidence: s.evidence,
              confirmed: !s.needsConfirmation,
            },
          }),
      updatedAt: Date.now(),
    });
  },
});

// ------------------------------------------------------------------ recreation
/** Step 3: confirm the scale; the result is built by the IFC worker (plans) or the CAD engine (parts). */
export const recreate = mutation({
  args: { projectId: v.id("projects"), metresPerUnit: v.optional(v.number()) },
  handler: async (ctx, { projectId, metresPerUnit }) => {
    const { user, project } = await requireProject(ctx, projectId, "edit");
    const src = await sourceOf(ctx, projectId);
    if (!src.plan || (src.status !== "extracted" && src.status !== "building"))
      throw appError("INVALID_STATE", "the drawing has not been read yet");
    const mpu = metresPerUnit ?? src.scale?.metresPerUnit;
    if (!mpu || !Number.isFinite(mpu) || mpu <= 0 || mpu > 10)
      throw appError("INVALID_INPUT", "enter the drawing's scale (metres per drawing unit)");
    const name = project.name.replace(/^Recreation: /, "");
    let jobId: Id<"designJobs">;
    let recreation: NonNullable<Doc<"trainSources">["recreation"]>;
    if (disciplineOf(src) === "part") {
      const part = extractedPartSchema.parse(src.plan);
      const r = partToDesignSpec(part, 0.001 / mpu, name);
      if (!r.ok || !r.spec)
        throw appError(
          "INVALID_INPUT",
          `the part cannot be recreated yet: ${r.issues.slice(0, 5).join("; ")}`,
        );
      const check = checkSpecification(r.spec);
      if (!check.ok) throw appError("INVALID_INPUT", check.issues.join("; "));
      ({ jobId } = await enqueueBuild(ctx, {
        project,
        spec: check.spec,
        source: "manual",
        requestedBy: user._id,
      }));
      recreation = {
        assumptions: r.assumptions,
        issues: r.issues,
        roomIds: [],
        shiftM: [0, 0],
        expectedBox: r.expectedBox ?? [],
        jobId,
      };
    } else {
      const plan = extractedPlanSchema.parse(src.plan);
      const r = planToBuildingSpec(plan, mpu, { name });
      if (!r.ok || !r.spec)
        throw appError(
          "INVALID_INPUT",
          `the drawing cannot be recreated yet: ${r.issues.slice(0, 5).join("; ")}`,
        );
      ({ jobId } = await enqueueBuildingBuild(ctx, {
        project,
        spec: r.spec,
        source: "manual",
        requestedBy: user._id,
      }));
      recreation = {
        assumptions: r.assumptions,
        issues: r.issues,
        roomIds: r.roomIds,
        shiftM: [...r.shiftM],
        walls: r.walls,
        jobId,
      };
    }
    const method =
      metresPerUnit !== undefined && metresPerUnit !== src.scale?.metresPerUnit
        ? "user"
        : (src.scale?.method ?? "user");
    await ctx.db.patch(src._id, {
      status: "building",
      scale: {
        metresPerUnit: mpu,
        method,
        evidence: method === "user" ? "entered by the user" : (src.scale?.evidence ?? ""),
        confirmed: true,
      },
      recreation,
      updatedAt: Date.now(),
    });
    await audit(ctx, {
      projectId,
      actorId: user._id,
      action: "train.recreate",
      detail: `scale ${(mpu * 1000).toFixed(4)} mm/unit (${method})`,
    });
    return { jobId };
  },
});

function accuracyFor(
  src: Doc<"trainSources">,
  spec: unknown,
  measured?: { specId: string; name: string; netAreaM2: number }[],
) {
  if (!src.plan || !src.scale || !src.recreation?.walls) return null;
  const plan = extractedPlanSchema.parse(src.plan);
  const parsed = parseBuildingSpecification(spec);
  if (!parsed.ok) return null;
  return recreationAccuracy(
    plan,
    src.scale.metresPerUnit,
    {
      ok: true,
      spec: parsed.spec,
      issues: [],
      assumptions: [],
      walls: src.recreation.walls,
      roomIds: src.recreation.roomIds,
      shiftM: [src.recreation.shiftM[0] ?? 0, src.recreation.shiftM[1] ?? 0],
    },
    measured?.map((m) => ({ roomId: m.specId, name: m.name, netAreaM2: m.netAreaM2 })),
  );
}

export const get = query({
  args: { projectId: v.id("projects") },
  handler: async (ctx, { projectId }) => {
    const { role } = await requireProject(ctx, projectId, "view");
    const src = await ctx.db
      .query("trainSources")
      .withIndex("by_project", (q) => q.eq("projectId", projectId))
      .unique();
    if (!src) return null;
    const project = (await ctx.db.get(projectId))!;
    const job = src.recreation?.jobId ? await ctx.db.get(src.recreation.jobId) : null;
    const rev = job?.revisionId ? await ctx.db.get(job.revisionId) : null;
    const spec = rev ? await ctx.db.get(rev.specificationId) : null;
    const part = disciplineOf(src) === "part";
    const box = src.recreation?.expectedBox;
    // Accuracy against the drawing: IFC-measured room areas, or the engine-measured part box.
    const accuracy =
      !part && rev && spec ? accuracyFor(src, spec.spec, rev.building?.spaces) : null;
    const partAcc =
      part && rev && box?.length === 3
        ? partAccuracy([box[0]!, box[1]!, box[2]!], rev.measured)
        : null;
    const current = project.currentRevisionId ? await ctx.db.get(project.currentRevisionId) : null;
    return {
      sourceId: src._id,
      fileName: src.fileName,
      kind: src.kind,
      discipline: disciplineOf(src),
      status: src.status,
      error: src.error ?? null,
      artifactId: src.artifactId ?? null,
      hasPreview: Boolean(src.previewKey ?? src.rasterKey),
      plan: src.plan ?? null,
      reading: src.reading ?? null,
      scale: src.scale ?? null,
      recreation: src.recreation ?? null,
      job: job
        ? {
            status: job.status,
            stage: job.stage,
            revisionId: job.revisionId ?? null,
            error: job.error ?? null,
          }
        : null,
      accuracy,
      partAccuracy: partAcc,
      validationStatus: rev?.validationStatus ?? null,
      currentRevision: current
        ? { _id: current._id, number: current.number, validationStatus: current.validationStatus }
        : null,
      verified: src.status === "confirmed",
      confirmedAt: src.confirmedAt ?? null,
      rightsConfirmedAt: src.rightsConfirmedAt,
      canEdit: role === "owner" || role === "editor",
    };
  },
});

export const previewContext = internalQuery({
  args: { projectId: v.id("projects") },
  handler: async (ctx, { projectId }) => {
    await requireProject(ctx, projectId, "view");
    const s = await sourceOf(ctx, projectId);
    return s.previewKey ?? s.rasterKey ?? null;
  },
});

/** A short-lived link to the rendered drawing (parts) or a scanned PDF's page image. */
export const previewUrl = action({
  args: { projectId: v.id("projects") },
  handler: async (ctx, { projectId }): Promise<string | null> => {
    const key = await ctx.runQuery(internal.train.previewContext, { projectId });
    return key ? signer().sign({ key, method: "GET", expiresInSeconds: 300 }) : null;
  },
});

export const list = query({
  args: {},
  handler: async (ctx) => {
    const user = await requireUser(ctx);
    const rows = await ctx.db
      .query("trainSources")
      .withIndex("by_owner", (q) => q.eq("ownerId", user._id))
      .order("desc")
      .take(100);
    return rows.map((s) => ({
      projectId: s.projectId,
      fileName: s.fileName,
      kind: s.kind,
      discipline: disciplineOf(s),
      status: s.status,
      verified: s.status === "confirmed",
      createdAt: s.createdAt,
    }));
  },
});

/** Step 4: a person confirms the recreation (after any corrections in the studio). */
export const confirm = mutation({
  args: { projectId: v.id("projects"), useAsExample: v.boolean(), heldOut: v.boolean() },
  handler: async (ctx, a) => {
    const { user, project } = await requireProject(ctx, a.projectId, "edit");
    const src = await sourceOf(ctx, a.projectId);
    if (src.status !== "building")
      throw appError(
        "INVALID_STATE",
        src.status === "confirmed" ? "already confirmed" : "build the recreation first",
      );
    const rev = project.currentRevisionId ? await ctx.db.get(project.currentRevisionId) : null;
    if (!rev || rev.validationStatus === "validation_failed")
      throw appError("INVALID_STATE", "there is no validated revision to confirm");
    const now = Date.now();
    if (disciplineOf(src) === "part") {
      // Part recreations are confirmed, but the example library holds floor plans only for now.
      await ctx.db.patch(src._id, {
        status: "confirmed",
        confirmedAt: now,
        confirmedBy: user._id,
        updatedAt: now,
      });
      await audit(ctx, {
        projectId: a.projectId,
        actorId: user._id,
        action: "train.confirm",
        detail: `part, revision ${rev.number}`,
      });
      return;
    }
    const specDoc = await ctx.db.get(rev.specificationId);
    const parsed = specDoc ? parseBuildingSpecification(specDoc.spec) : null;
    if (!parsed?.ok)
      throw appError("INVALID_STATE", "the current revision is not a building specification");
    let exampleId: Id<"trainExamples"> | undefined;
    if (a.useAsExample) {
      const art = src.artifactId ? await ctx.db.get(src.artifactId) : null;
      if (!art || !src.plan || !src.scale)
        throw appError("INVALID_STATE", "the drawing or its reading is missing");
      const areas = expectedBuildingAreas(parsed.spec);
      exampleId = await ctx.db.insert("trainExamples", {
        ownerId: user._id,
        ...(project.orgId ? { orgId: project.orgId } : {}),
        projectId: project._id,
        fileName: src.fileName,
        kind: src.kind,
        storageKey: art.storageKey,
        plan: src.plan,
        metresPerUnit: src.scale.metresPerUnit,
        spec: parsed.spec,
        summary: {
          rooms: areas.rooms.length,
          storeys: parsed.spec.building.storeys.length,
          netAreaM2: Math.round(areas.totalNetM2 * 100) / 100,
          roomTypes: [
            ...new Set(parsed.spec.building.storeys.flatMap((s) => s.rooms.map((r) => r.type))),
          ],
        },
        consent: true,
        heldOut: a.heldOut,
        provenance: {
          uploadedBy: src.ownerId,
          rightsConfirmedAt: src.rightsConfirmedAt,
          confirmedBy: user._id,
          confirmedAt: now,
        },
        createdAt: now,
      });
    }
    await ctx.db.patch(src._id, {
      status: "confirmed",
      confirmedAt: now,
      confirmedBy: user._id,
      ...(exampleId ? { exampleId } : {}),
      updatedAt: now,
    });
    await audit(ctx, {
      projectId: a.projectId,
      actorId: user._id,
      action: "train.confirm",
      detail: `revision ${rev.number}${a.useAsExample ? `, kept as ${a.heldOut ? "held-out " : ""}example` : ""}`,
    });
  },
});

// ------------------------------------------------------------------ examples and evaluation
async function myExamples(ctx: QueryCtx, userId: Id<"users">) {
  return ctx.db
    .query("trainExamples")
    .withIndex("by_owner", (q) => q.eq("ownerId", userId))
    .order("desc")
    .take(500);
}

/** Examples in the organisations the user belongs to, shared by their members (7.3.2). */
async function orgExamples(ctx: QueryCtx, userId: Id<"users">) {
  const orgs = await ctx.db
    .query("orgMembers")
    .withIndex("by_user", (q) => q.eq("userId", userId))
    .collect();
  const out: Doc<"trainExamples">[] = [];
  for (const m of orgs)
    out.push(
      ...(
        await ctx.db
          .query("trainExamples")
          .withIndex("by_org", (q) => q.eq("orgId", m.orgId))
          .order("desc")
          .take(200)
      ).filter((e) => e.ownerId !== userId),
    );
  return out;
}

export const examples = query({
  args: {},
  handler: async (ctx) => {
    const user = await requireUser(ctx);
    const row = (e: Doc<"trainExamples">, shared: boolean) => ({
      _id: e._id,
      projectId: e.projectId,
      fileName: e.fileName,
      kind: e.kind,
      summary: e.summary,
      heldOut: e.heldOut,
      shared,
      createdAt: e.createdAt,
    });
    return [
      ...(await myExamples(ctx, user._id)).map((e) => row(e, false)),
      ...(await orgExamples(ctx, user._id)).map((e) => row(e, true)),
    ];
  },
});

export const setHeldOut = mutation({
  args: { exampleId: v.id("trainExamples"), heldOut: v.boolean() },
  handler: async (ctx, a) => {
    const user = await requireUser(ctx);
    const e = await ctx.db.get(a.exampleId);
    if (!e || e.ownerId !== user._id) throw appError("NOT_FOUND", "example not found");
    await ctx.db.patch(e._id, { heldOut: a.heldOut });
  },
});

export const removeExample = mutation({
  args: { exampleId: v.id("trainExamples") },
  handler: async (ctx, a) => {
    const user = await requireUser(ctx);
    const e = await ctx.db.get(a.exampleId);
    if (!e || e.ownerId !== user._id) throw appError("NOT_FOUND", "example not found");
    await ctx.db.delete(e._id);
    await audit(ctx, {
      projectId: e.projectId,
      actorId: user._id,
      action: "train.example.remove",
      detail: e.fileName,
    });
  },
});

/** Re-run extraction + recreation on held-out examples and score them against the confirmed specs. */
export const evaluate = mutation({
  args: {},
  handler: async (ctx) => {
    const user = await requireUser(ctx);
    const held = (await myExamples(ctx, user._id)).filter((e) => e.heldOut && e.consent);
    if (!held.length)
      throw appError("INVALID_STATE", "mark at least one confirmed example as held out first");
    for (let i = 0; i < Math.min(held.length, 10); i++)
      await meter(ctx, user._id, "job", { limit: i === 0 });
    const runId = await ctx.db.insert("trainEvalRuns", {
      ownerId: user._id,
      status: "running",
      total: held.length,
      results: [],
      createdAt: Date.now(),
    });
    for (const e of held) {
      if (e.kind === "png" || e.kind === "jpg")
        await ctx.scheduler.runAfter(0, internal.train.readRaster, {
          exampleId: e._id,
          evalRunId: runId,
        });
      else
        await queueJob(ctx, {
          exampleId: e._id,
          evalRunId: runId,
          projectId: e.projectId,
          kind: e.kind,
          storageKey: e.storageKey,
          mode: "plan",
          stage: "ingest",
        });
    }
    return runId;
  },
});

async function recordEvalResult(
  ctx: MutationCtx,
  evalRunId: Id<"trainEvalRuns">,
  exampleId: Id<"trainExamples">,
  r: Omit<Doc<"trainEvalRuns">["results"][number], "exampleId" | "fileName" | "kind">,
) {
  const run = await ctx.db.get(evalRunId);
  const e = await ctx.db.get(exampleId);
  if (!run || run.status !== "running") return;
  const results = [
    ...run.results.filter((x) => x.exampleId !== exampleId),
    { exampleId, fileName: e?.fileName ?? "(removed)", kind: e?.kind ?? "", ...r },
  ];
  const done = results.length >= run.total;
  const scored = results.filter((x) => x.score !== undefined);
  await ctx.db.patch(run._id, {
    results,
    ...(done
      ? {
          status: "completed",
          completedAt: Date.now(),
          meanScore: scored.length ? scored.reduce((a, x) => a + x.score!, 0) / results.length : 0,
        }
      : {}),
  });
}

export const recordEval = internalMutation({
  args: { evalRunId: v.id("trainEvalRuns"), exampleId: v.id("trainExamples"), error: v.string() },
  handler: async (ctx, a) =>
    recordEvalResult(ctx, a.evalRunId, a.exampleId, { error: a.error.slice(0, 300) }),
});

async function evaluateExample(
  ctx: MutationCtx,
  evalRunId: Id<"trainEvalRuns">,
  exampleId: Id<"trainExamples">,
  plan: ExtractedPlan,
) {
  const e = await ctx.db.get(exampleId);
  if (!e) return recordEvalResult(ctx, evalRunId, exampleId, { error: "example removed" });
  const confirmed = parseBuildingSpecification(e.spec);
  if (!confirmed.ok)
    return recordEvalResult(ctx, evalRunId, exampleId, {
      error: "the confirmed specification no longer validates",
    });
  // The scale is re-detected from the drawing; a hand-entered scale is reused from the example.
  const s = detectScale(plan);
  const mpu = "error" in s ? e.metresPerUnit : s.metresPerUnit;
  const r = planToBuildingSpec(plan, mpu, { name: e.fileName });
  if (!r.ok || !r.spec)
    return recordEvalResult(ctx, evalRunId, exampleId, {
      score: 0,
      error: r.issues.slice(0, 3).join("; ").slice(0, 300),
    });
  const c = compareSpecs(r.spec, confirmed.spec);
  return recordEvalResult(ctx, evalRunId, exampleId, {
    score: c.score,
    roomsMatched: c.roomsMatched,
    roomsExpected: c.roomsExpected,
    maxAreaErrorPct: c.maxAreaErrorPct,
    openingsMatched: c.openingsMatched,
    openingsExpected: c.openingsExpected,
  });
}

export const evalRuns = query({
  args: {},
  handler: async (ctx) => {
    const user = await requireUser(ctx);
    return ctx.db
      .query("trainEvalRuns")
      .withIndex("by_owner", (q) => q.eq("ownerId", user._id))
      .order("desc")
      .take(30);
  },
});

/** Examples for the agent (7.3.3): the user's confirmed, consented, non-held-out recreations. */
export const examplesForAgent = internalQuery({
  args: { ownerId: v.id("users"), limit: v.number() },
  handler: async (ctx, a) => {
    const rows = (await myExamples(ctx, a.ownerId))
      .filter((e) => e.consent && !e.heldOut)
      .slice(0, a.limit);
    return rows.map((e) => {
      const p = parseBuildingSpecification(e.spec);
      return {
        fileName: e.fileName,
        summary: e.summary,
        rooms: p.ok
          ? p.spec.building.storeys.flatMap((st) =>
              st.rooms.map((r) => ({
                storey: st.name,
                name: r.name,
                type: r.type,
                widthM: r.width / 1000,
                depthM: r.depth / 1000,
              })),
            )
          : [],
      };
    });
  },
});

/** Opt-in export of the verified set (7.3.5): only with an explicit rights confirmation. */
export const exportExamples = query({
  args: { rightsConfirmed: v.literal(true) },
  handler: async (ctx) => {
    const user = await requireUser(ctx);
    const rows = (await myExamples(ctx, user._id)).filter((e) => e.consent);
    return {
      format: "formgrid-train-examples/1",
      exportedAt: new Date().toISOString(),
      notice:
        "Each example was confirmed by a person; the uploader confirmed their right to use the drawing. Check the drawings' licences before any model training.",
      examples: rows.map((e) => ({
        fileName: e.fileName,
        kind: e.kind,
        heldOut: e.heldOut,
        extractedPlan: e.plan,
        metresPerUnit: e.metresPerUnit,
        confirmedSpecification: e.spec,
        provenance: {
          rightsConfirmedAt: new Date(e.provenance.rightsConfirmedAt).toISOString(),
          confirmedAt: new Date(e.provenance.confirmedAt).toISOString(),
        },
      })),
    };
  },
});
