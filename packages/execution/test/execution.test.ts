import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createComputeServer,
  ExecutionError,
  HttpComputeBackend,
  LocalProcessBackend,
} from "../src/index.js";

// A real child process: node reads an input file and writes an output file.
const SCRIPT = `const fs=require('fs');const [i,o]=process.argv.slice(1);fs.mkdirSync(require('path').dirname(o),{recursive:true});fs.writeFileSync(o,fs.readFileSync(i,'utf8').toUpperCase());console.log(JSON.stringify({ok:true}))`;
const local = new LocalProcessBackend({
  upper: { command: process.execPath, args: ["-e", SCRIPT] },
  sleep: { command: process.execPath, args: ["-e", "setTimeout(()=>{},60000)"] },
});
const TOKEN = "test-token-0123456789abcdef";
let dir: string;
let url: string;
const server = createComputeServer(local, TOKEN);

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "fg-exec-"));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/run`;
});
afterAll(async () => {
  server.close();
  await rm(dir, { recursive: true, force: true });
});

const task = (job: string) => ({
  tool: "upper",
  args: [{ file: "in.txt" }, { file: "out/result.txt" }],
  jobDir: job,
  inputs: ["in.txt"],
  outputDir: "out",
  timeoutMs: 20_000,
});

describe("execution backends (4.5.2)", () => {
  it("local: runs the tool in the job folder", async () => {
    const job = join(dir, "a");
    await mkdir(job);
    await writeFile(join(job, "in.txt"), "formgrid");
    const r = await local.run(task(job));
    expect(r.code).toBe(0);
    expect(await readFile(join(job, "out", "result.txt"), "utf8")).toBe("FORMGRID");
  });

  it("http: the same tool runs on the compute service; outputs come back checked", async () => {
    const job = join(dir, "b");
    await mkdir(job);
    await writeFile(join(job, "in.txt"), "remote");
    const r = await new HttpComputeBackend(url, TOKEN).run(task(job));
    expect(r.code).toBe(0);
    expect(r.backend).toMatch(/^http:127\.0\.0\.1:/);
    expect(await readFile(join(job, "out", "result.txt"), "utf8")).toBe("REMOTE");
  });

  it("http: a wrong token is refused", async () => {
    const job = join(dir, "c");
    await mkdir(job);
    await writeFile(join(job, "in.txt"), "x");
    await expect(
      new HttpComputeBackend(url, "wrong-token-0123456789").run(task(job)),
    ).rejects.toMatchObject({ code: "UNAUTHORISED" });
  });

  it("refuses paths outside the job folder and unknown tools", async () => {
    const job = join(dir, "d");
    await mkdir(job);
    await expect(
      local.run({ ...task(job), args: [{ file: "../escape.txt" }] }),
    ).rejects.toBeInstanceOf(ExecutionError);
    await expect(local.run({ ...task(job), tool: "rm" })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
  });

  it("times out a tool that runs too long", async () => {
    const job = join(dir, "e");
    await mkdir(job);
    await expect(
      local.run({ tool: "sleep", args: [], jobDir: job, inputs: [], timeoutMs: 500 }),
    ).rejects.toMatchObject({ code: "TIMEOUT" });
  });

  it("refuses plain http to a non-loopback host", () => {
    expect(() => new HttpComputeBackend("http://compute.example.com/run", TOKEN)).toThrow(/https/);
  });
});
