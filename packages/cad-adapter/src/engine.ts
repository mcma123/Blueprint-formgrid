import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { CadError } from "./errors.js";

const run = promisify(execFile);

/** The engine version this adapter was verified against (ADR-002). Upgrades must re-run verification. */
export const PINNED_SOLIDCRAFT_VERSION = "0.69.1";

export interface EngineInfo {
  cliPath: string;
  version: string;
}

/** Environment every engine child process gets. CPU rendering avoids the GPU crash found in Phase 0. */
export function engineEnv(base: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const env: Record<string, string> = {};
  // Pass only what the engine needs; never leak application secrets to the child.
  for (const key of [
    "PATH",
    "Path",
    "SYSTEMROOT",
    "SystemRoot",
    "TEMP",
    "TMP",
    "TMPDIR",
    "HOME",
    "USERPROFILE",
    "LOCALAPPDATA",
    "APPDATA",
    "XDG_CACHE_HOME",
    "XDG_DATA_HOME",
    "LANG",
  ]) {
    const v = base[key];
    if (v !== undefined) env[key] = v;
  }
  env.SOLIDCRAFT_GPU = "cpu";
  return env;
}

function candidatePaths(version: string): string[] {
  const exe = process.platform === "win32" ? "solidcraft-cli.exe" : "solidcraft-cli";
  const out: string[] = [];
  if (process.env.SOLIDCRAFT_CLI) out.push(process.env.SOLIDCRAFT_CLI);
  if (process.platform === "win32" && process.env.LOCALAPPDATA) {
    out.push(join(process.env.LOCALAPPDATA, "solidcraft", "cli", version, exe));
  } else {
    const cache = process.env.XDG_CACHE_HOME ?? join(homedir(), ".cache");
    out.push(join(cache, "solidcraft", "cli", version, exe));
    out.push(join(homedir(), "Library", "Caches", "solidcraft", "cli", version, exe));
  }
  return out;
}

/** Find the native CLI and confirm it is the pinned version. */
export async function locateEngine(version = PINNED_SOLIDCRAFT_VERSION): Promise<EngineInfo> {
  const found = candidatePaths(version).find((p) => existsSync(p));
  if (!found) {
    throw new CadError(
      "ENGINE_NOT_FOUND",
      `solidcraft-cli ${version} not found. Install it with \`uv tool run --from solidcraft==${version} solidcraft --version\` or set SOLIDCRAFT_CLI.`,
    );
  }
  let stdout: string;
  try {
    ({ stdout } = await run(found, ["--version"], { env: engineEnv(), timeout: 30_000 }));
  } catch (e) {
    throw new CadError("ENGINE_NOT_FOUND", `solidcraft-cli at ${found} did not start`, String(e));
  }
  const reported = /(\d+\.\d+\.\d+)/.exec(stdout)?.[1];
  if (reported !== version) {
    throw new CadError(
      "ENGINE_VERSION_MISMATCH",
      `expected solidcraft-cli ${version}, found ${reported ?? stdout.trim()}`,
    );
  }
  return { cliPath: found, version };
}
