import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { Ajv2020, type ValidateFunction } from "ajv/dist/2020.js";
import { isCommandAllowed } from "./allowlist.js";
import { engineEnv, type EngineInfo } from "./engine.js";
import { CadError } from "./errors.js";

const run = promisify(execFile);

export interface CommandSchema {
  id: string;
  /**
   * False only when the engine BUILD lacks the command ("not supported yet (issue …)").
   * The engine's own `enabled` flag also goes false for state ("open a drawing first"):
   * those commands stay usable and the engine refuses them itself if the state is wrong.
   */
  enabled: boolean;
  disabledReason?: string;
  input: Record<string, unknown>;
}

/** Disabled reasons that mean "not in this build", as opposed to "not in this state". */
const PERMANENTLY_DISABLED = /^(not supported yet|set SOLIDCRAFT_CRASH_TEST)/;

export interface EngineCommand {
  command: string;
  params: Record<string, unknown>;
}

/**
 * Command registry discovered from the INSTALLED engine (§8: never assume commands).
 *
 * On first use for an engine version it runs `solidcraft-cli commands --schemas` and caches
 * the id → input schema map under `cacheDir`, keyed by version. Every command a session
 * sends is checked here first: known id, enabled, on the allowlist, params valid.
 */
export class CommandRegistry {
  private readonly ajv = new Ajv2020({ strict: false, allErrors: true, unicodeRegExp: true });
  private readonly compiled = new Map<string, ValidateFunction>();

  private constructor(
    readonly version: string,
    private readonly commands: Map<string, CommandSchema>,
  ) {}

  static async discover(engine: EngineInfo, cacheDir: string): Promise<CommandRegistry> {
    const file = join(cacheDir, `solidcraft-${engine.version}.commands.v2.json`);
    if (existsSync(file)) {
      const list = JSON.parse(await readFile(file, "utf8")) as CommandSchema[];
      return new CommandRegistry(engine.version, new Map(list.map((c) => [c.id, c])));
    }
    let stdout: string;
    try {
      ({ stdout } = await run(engine.cliPath, ["commands", "--schemas"], {
        env: engineEnv(),
        timeout: 120_000,
        maxBuffer: 128 * 1024 * 1024,
      }));
    } catch (e) {
      throw new CadError("DISCOVERY_FAILED", "could not list engine commands", String(e));
    }
    let raw: unknown;
    try {
      raw = JSON.parse(stdout);
    } catch {
      throw new CadError("DISCOVERY_FAILED", "engine command list was not JSON");
    }
    if (!Array.isArray(raw))
      throw new CadError("DISCOVERY_FAILED", "unexpected command list shape");
    const list: CommandSchema[] = raw.map(
      (c: { id: string; enabled?: boolean; disabled_reason?: string | null; input?: object }) => {
        const reason = c.disabled_reason ?? undefined;
        return {
          id: c.id,
          enabled: !(
            c.enabled === false &&
            reason !== undefined &&
            PERMANENTLY_DISABLED.test(reason)
          ),
          ...(c.enabled === false && reason ? { disabledReason: reason } : {}),
          input: (c.input ?? {}) as Record<string, unknown>,
        };
      },
    );
    await mkdir(cacheDir, { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify(list));
    await rename(tmp, file);
    return new CommandRegistry(engine.version, new Map(list.map((c) => [c.id, c])));
  }

  /** For tests: build from an in-memory list. */
  static fromList(version: string, list: CommandSchema[]): CommandRegistry {
    return new CommandRegistry(version, new Map(list.map((c) => [c.id, c])));
  }

  get size(): number {
    return this.commands.size;
  }

  has(id: string): boolean {
    return this.commands.has(id);
  }

  /** Throws a CadError explaining exactly why a command may not run. */
  validate(cmd: EngineCommand): void {
    const schema = this.commands.get(cmd.command);
    if (!schema) {
      throw new CadError(
        "UNKNOWN_COMMAND",
        `engine ${this.version} has no command "${cmd.command}"`,
      );
    }
    if (!isCommandAllowed(cmd.command)) {
      throw new CadError("COMMAND_NOT_ALLOWED", `command "${cmd.command}" is not on the allowlist`);
    }
    if (!schema.enabled) {
      throw new CadError(
        "COMMAND_DISABLED",
        `command "${cmd.command}" is not available in engine ${this.version}: ${schema.disabledReason ?? "disabled"}`,
      );
    }
    let fn = this.compiled.get(cmd.command);
    if (!fn) {
      fn = this.ajv.compile(schema.input);
      this.compiled.set(cmd.command, fn);
    }
    if (!fn(cmd.params)) {
      throw new CadError(
        "INVALID_PARAMS",
        `invalid parameters for "${cmd.command}": ${this.ajv.errorsText(fn.errors)}`,
        fn.errors,
      );
    }
  }
}
