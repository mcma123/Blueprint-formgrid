/**
 * Generic execution adapter (Phase 4, 4.5.2; ADR-010).
 *
 * A worker tool (a Python module CLI, an engine script) runs through an ExecutionBackend:
 *  - LocalProcessBackend spawns it on this machine with a scrubbed environment and a timeout
 *    (what ADR-004's local runner did inline);
 *  - HttpComputeBackend sends the task and its input files to a remote compute service and
 *    takes the output files back, each checked against its SHA-256 and kept inside the job
 *    folder. `createComputeServer` is that service, so the same tool runs remotely.
 * Windmill or Apify would be further backends behind the same interface; none is configured.
 */
import { spawn } from "node:child_process";
import { createHash, timingSafeEqual } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { z } from "zod";

export class ExecutionError extends Error {
  constructor(
    readonly code:
      | "TIMEOUT"
      | "UNAVAILABLE"
      | "BAD_REQUEST"
      | "BAD_RESPONSE"
      | "PATH_OUTSIDE_JOB"
      | "TOO_LARGE"
      | "UNAUTHORISED",
    message: string,
  ) {
    super(message);
    this.name = "ExecutionError";
  }
}

export interface ExecutionTask {
  /** The program to run; the local backend resolves it, a remote service has its own allowlist. */
  tool: string;
  /** Arguments; a `{file}` token names a file relative to the job folder. */
  args: (string | { file: string })[];
  /** The job folder: inputs are read from it, outputs land in it, nothing else is touched. */
  jobDir: string;
  /** Inputs (relative to jobDir) a remote backend must send along. */
  inputs: string[];
  /** Output folder (relative to jobDir) a remote backend must bring back. */
  outputDir?: string;
  timeoutMs: number;
}

export interface ExecutionResult {
  code: number | null;
  stdout: string;
  stderr: string;
  backend: string;
}

export interface ExecutionBackend {
  readonly name: string;
  run(task: ExecutionTask): Promise<ExecutionResult>;
}

export const MAX_TRANSFER_BYTES = 100 * 1024 * 1024;

function inside(root: string, rel: string): string {
  const r = resolve(root);
  const abs = resolve(r, rel);
  if (abs !== r && !abs.startsWith(r + sep))
    throw new ExecutionError("PATH_OUTSIDE_JOB", `path outside the job folder: ${rel}`);
  return abs;
}

const sha256 = (b: Buffer) => createHash("sha256").update(b).digest("hex");

const KEEP_ENV = ["PATH", "SYSTEMROOT", "WINDIR", "TEMP", "TMP", "HOME", "USERPROFILE", "LANG"];

/** Runs a tool as a child process: `tools` maps a tool name to its executable and fixed leading args. */
export class LocalProcessBackend implements ExecutionBackend {
  readonly name = "local";
  constructor(
    private readonly tools: Record<
      string,
      { command: string; args: string[]; env?: Record<string, string> }
    >,
  ) {}

  async run(task: ExecutionTask): Promise<ExecutionResult> {
    const tool = this.tools[task.tool];
    if (!tool) throw new ExecutionError("BAD_REQUEST", `unknown tool: ${task.tool}`);
    const args = task.args.map((a) => (typeof a === "string" ? a : inside(task.jobDir, a.file)));
    const env: NodeJS.ProcessEnv = { ...tool.env };
    for (const k of KEEP_ENV) if (process.env[k]) env[k] = process.env[k];
    return await new Promise<ExecutionResult>((done, fail) => {
      const child = spawn(tool.command, [...tool.args, ...args], {
        cwd: resolve(task.jobDir),
        env,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (d: Buffer) => (stdout = (stdout + d.toString()).slice(-200_000)));
      child.stderr.on("data", (d: Buffer) => (stderr = (stderr + d.toString()).slice(-20_000)));
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        fail(
          new ExecutionError("TIMEOUT", `${task.tool} did not finish within ${task.timeoutMs} ms`),
        );
      }, task.timeoutMs);
      child.on("error", (e) => {
        clearTimeout(timer);
        fail(new ExecutionError("UNAVAILABLE", `could not start ${task.tool}: ${e.message}`));
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        done({ code, stdout, stderr, backend: this.name });
      });
    });
  }
}

const wireFile = z.object({
  path: z.string().min(1).max(512),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  data: z.string(),
});
const wireRequest = z.object({
  tool: z.string().min(1).max(64),
  args: z
    .array(z.union([z.string().max(4096), z.object({ file: z.string().min(1).max(512) })]))
    .max(64),
  inputs: z.array(wireFile).max(32),
  outputDir: z.string().max(512).optional(),
  timeoutMs: z
    .number()
    .int()
    .positive()
    .max(30 * 60_000),
});
const wireResponse = z.object({
  code: z.number().int().nullable(),
  stdout: z.string(),
  stderr: z.string(),
  outputs: z.array(wireFile).max(256),
});

async function pack(root: string, rel: string) {
  const data = await readFile(inside(root, rel));
  return { path: rel.split(sep).join("/"), sha256: sha256(data), data: data.toString("base64") };
}

async function unpack(root: string, f: z.infer<typeof wireFile>): Promise<void> {
  const data = Buffer.from(f.data, "base64");
  if (sha256(data) !== f.sha256)
    throw new ExecutionError("BAD_RESPONSE", `checksum mismatch for ${f.path}`);
  const abs = inside(root, f.path);
  await mkdir(dirname(abs), { recursive: true });
  await writeFile(abs, data);
}

async function listFiles(dir: string): Promise<string[]> {
  const out: string[] = [];
  const walk = async (d: string) => {
    for (const e of await readdir(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) await walk(p);
      else if (e.isFile()) out.push(p);
    }
  };
  try {
    await walk(dir);
  } catch {
    /* no outputs */
  }
  return out;
}

/** Sends a task to a remote compute service (createComputeServer, or a compatible one). */
export class HttpComputeBackend implements ExecutionBackend {
  readonly name: string;
  constructor(
    private readonly url: string,
    private readonly token: string,
  ) {
    const u = new URL(url);
    if (u.protocol !== "https:" && !["127.0.0.1", "localhost", "[::1]"].includes(u.hostname))
      throw new ExecutionError(
        "BAD_REQUEST",
        "a remote compute URL must use https (plain http only on loopback)",
      );
    if (token.length < 16)
      throw new ExecutionError("BAD_REQUEST", "the compute token must be at least 16 characters");
    this.name = `http:${u.host}`;
  }

  async run(task: ExecutionTask): Promise<ExecutionResult> {
    const inputs = await Promise.all(task.inputs.map((p) => pack(task.jobDir, p)));
    const body = JSON.stringify({
      tool: task.tool,
      args: task.args,
      inputs,
      outputDir: task.outputDir,
      timeoutMs: task.timeoutMs,
    });
    if (body.length > MAX_TRANSFER_BYTES)
      throw new ExecutionError("TOO_LARGE", "the task's inputs are too large to send");
    let res: Response;
    try {
      res = await fetch(this.url, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${this.token}` },
        body,
        signal: AbortSignal.timeout(task.timeoutMs + 30_000),
      });
    } catch (e) {
      const timeout = e instanceof Error && e.name === "TimeoutError";
      throw new ExecutionError(
        timeout ? "TIMEOUT" : "UNAVAILABLE",
        `compute service: ${e instanceof Error ? e.message : e}`,
      );
    }
    if (res.status === 401)
      throw new ExecutionError("UNAUTHORISED", "the compute service refused the token");
    const text = await res.text();
    if (text.length > MAX_TRANSFER_BYTES)
      throw new ExecutionError("TOO_LARGE", "the compute service's answer is too large");
    if (!res.ok)
      throw new ExecutionError(
        "BAD_RESPONSE",
        `compute service HTTP ${res.status}: ${text.slice(0, 300)}`,
      );
    const parsed = wireResponse.safeParse(JSON.parse(text));
    if (!parsed.success)
      throw new ExecutionError(
        "BAD_RESPONSE",
        "the compute service's answer has an unexpected shape",
      );
    const outRoot = task.outputDir ? inside(task.jobDir, task.outputDir) : resolve(task.jobDir);
    for (const f of parsed.data.outputs) await unpack(outRoot, f);
    return {
      code: parsed.data.code,
      stdout: parsed.data.stdout,
      stderr: parsed.data.stderr,
      backend: this.name,
    };
  }
}

/**
 * The compute service: receives a task, runs it in a fresh folder through `backend`, returns
 * the output folder's files. Bearer-token authenticated; tools are the backend's own allowlist.
 */
export function createComputeServer(backend: ExecutionBackend, token: string): Server {
  if (token.length < 16)
    throw new ExecutionError("BAD_REQUEST", "the compute token must be at least 16 characters");
  const expected = Buffer.from(`Bearer ${token}`);
  return createServer((req, res) => {
    const reply = (status: number, value: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(value));
    };
    const got = Buffer.from(req.headers.authorization ?? "");
    if (got.length !== expected.length || !timingSafeEqual(got, expected))
      return reply(401, { error: "unauthorised" });
    if (req.method !== "POST") return reply(405, { error: "POST only" });
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > MAX_TRANSFER_BYTES) req.destroy();
      else chunks.push(c);
    });
    req.on("end", async () => {
      let dir: string | null = null;
      try {
        const parsed = wireRequest.safeParse(JSON.parse(Buffer.concat(chunks).toString("utf8")));
        if (!parsed.success) return reply(400, { error: "bad task" });
        const t = parsed.data;
        dir = await mkdtemp(join(tmpdir(), "fg-compute-"));
        for (const f of t.inputs) await unpack(dir, f);
        const r = await backend.run({
          tool: t.tool,
          args: t.args,
          jobDir: dir,
          inputs: [],
          timeoutMs: t.timeoutMs,
          ...(t.outputDir ? { outputDir: t.outputDir } : {}),
        });
        const outRoot = t.outputDir ? inside(dir, t.outputDir) : dir;
        const files = await listFiles(outRoot);
        let total = 0;
        const outputs = [];
        for (const p of files) {
          total += (await stat(p)).size;
          if (total > MAX_TRANSFER_BYTES / 2)
            throw new ExecutionError("TOO_LARGE", "outputs too large");
          outputs.push(await pack(outRoot, relative(outRoot, p)));
        }
        reply(200, { code: r.code, stdout: r.stdout, stderr: r.stderr, outputs });
      } catch (e) {
        const code = e instanceof ExecutionError ? e.code : "ERROR";
        reply(code === "BAD_REQUEST" || code === "PATH_OUTSIDE_JOB" ? 400 : 500, {
          error: code,
          message: e instanceof Error ? e.message.slice(0, 300) : "",
        });
      } finally {
        if (dir) await rm(dir, { recursive: true, force: true });
      }
    });
  });
}

/** Chooses the backend from the environment: FORMGRID_COMPUTE_URL + _TOKEN, else local. */
export function backendFromEnv(
  local: LocalProcessBackend,
  env: NodeJS.ProcessEnv = process.env,
): ExecutionBackend {
  if (env.FORMGRID_COMPUTE_URL) {
    if (!env.FORMGRID_COMPUTE_TOKEN)
      throw new ExecutionError(
        "BAD_REQUEST",
        "FORMGRID_COMPUTE_URL is set without FORMGRID_COMPUTE_TOKEN",
      );
    return new HttpComputeBackend(env.FORMGRID_COMPUTE_URL, env.FORMGRID_COMPUTE_TOKEN);
  }
  return local;
}
