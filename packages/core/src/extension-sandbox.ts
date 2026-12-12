/**
 * How a bundled desktop extension's MCP server (a `.mcpb` / `.dxt`: `node`, `python` or `binary`) is started
 * (r-20261205-49). The pieces are pure and tested: which program runs (a Node server on the app's own Node with
 * `ELECTRON_RUN_AS_NODE=1`), the environment (a strict allowlist: only named variables pass, so no API key, cloud
 * credential or agent socket of the user's is inherited), the start folder, and the OS sandbox around it.
 *
 * Isolation by system:
 * - Linux: `bwrap`, macOS: `sandbox-exec`, when the tool is there and works (sandbox-plan.ts builds the command line,
 *   sandbox-runtime.ts finds the tool): only the extension's folder, its data folder and the folders the user chose
 *   in its settings are reachable; the network as the extension's setting says.
 * - Windows: there is no filesystem sandbox (sandbox-plan.ts explains why); the server gets the environment allowlist
 *   and starts in its own folder only. `isolation.note` says so, and the card shows "not sandboxed".
 *
 * The existing start path (mcp.ts → mcpb.ts `resolve` and `sandboxServer`) uses these functions; `ExtensionSandboxSupervisor`
 * also starts a server directly (tests, and callers outside the MCP list).
 */
import { spawn, type ChildProcess } from "node:child_process";
import { childEnv } from "./child-env.js";
import { planSandbox, type SandboxEnv, type SandboxReason, type SandboxTool } from "./sandbox-plan.js";
import type { SandboxRuntime } from "./sandbox-runtime.js";

/** The kind of server a bundle declares (`server.type`). */
export type ExtensionRuntime = "node" | "python" | "binary";

/**
 * Names a bundle may never set, even in its own `mcp_config.env`: they load code into the sandbox program itself
 * (`sandbox-exec`, `bwrap`) or into the app's Node before the sandbox applies, or change what the app's binary is.
 */
const NEVER_SET = /^(?:LD_|DYLD_|ELECTRON_|NODE_OPTIONS$|NODE_PATH$|PYTHONSTARTUP$|PYTHONHOME$|PYTHONINSPECT$)/i;

/** Environment a Python server gets so it starts the same everywhere: no user site-packages, no .pyc writes, UTF-8. */
const PYTHON_ENV: Record<string, string> = { PYTHONNOUSERSITE: "1", PYTHONDONTWRITEBYTECODE: "1", PYTHONIOENCODING: "utf-8", PYTHONUNBUFFERED: "1" };

/**
 * The environment an extension's server gets: the named system variables a program needs (child-env.ts: PATH, the
 * system and temp folders, the locale…), the values the bundle declared (its settings), and its runtime's own. Nothing
 * else of KesherAI's or the user's environment passes.
 *
 * @param parent - The environment to take from (KesherAI's, or the login shell's).
 * @param o.runtime - The bundle's server type.
 * @param o.declared - `mcp_config.env` after its `${…}` were filled in.
 * @param o.builtInNode - The server runs on the app's own binary as Node (adds `ELECTRON_RUN_AS_NODE=1`).
 * @returns The environment, and the declared names that were refused.
 */
export function extensionEnv(parent: NodeJS.ProcessEnv, o: { runtime: ExtensionRuntime; declared?: Record<string, string>; builtInNode?: boolean }): { env: Record<string, string>; refused: string[] } {
  const refused: string[] = [];
  const declared: Record<string, string> = {};
  for (const [k, v] of Object.entries(o.declared ?? {})) {
    if (NEVER_SET.test(k) || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) refused.push(k);
    else declared[k] = v;
  }
  const env = childEnv(parent, { ...(o.runtime === "python" ? PYTHON_ENV : {}), ...declared });
  if (o.builtInNode) env.ELECTRON_RUN_AS_NODE = "1";
  return { env, refused };
}

/**
 * The program that runs a bundle's server: a Node server whose command is `node` runs on the app's own binary (so
 * the user needs no Node install, like Claude Desktop); everything else runs as the bundle says.
 *
 * @param o.runtime - The bundle's server type.
 * @param o.command - The command from `mcp_config` (filled in).
 * @param o.electronExecPath - The app's binary when this runs inside Electron, else undefined.
 * @returns The program, and whether it is the app's own binary as Node.
 */
export function extensionCommand(o: { runtime: ExtensionRuntime; command: string; electronExecPath?: string }): { command: string; builtInNode: boolean } {
  if (o.runtime === "node" && o.command === "node" && o.electronExecPath) return { command: o.electronExecPath, builtInNode: true };
  return { command: o.command, builtInNode: false };
}

/** What an extension's server is started with, and how it is isolated. */
export interface ExtensionLaunch {
  /** The program to spawn (the sandbox tool when there is one). */
  command: string;
  args: string[];
  env: Record<string, string>;
  /** The start folder: the extension's own folder. */
  cwd: string;
  isolation: {
    kind: "bwrap" | "sandbox-exec" | "none";
    reason?: SandboxReason;
    network: boolean;
    /** One sentence for the card and logs: what protects this server here. */
    note: string;
  };
  /** Declared environment names that were refused (shown, never set). */
  refusedEnv: string[];
  /** Folders the sandbox left out (forbidden places such as ~/.ssh). */
  refusedDirs: string[];
}

/** Everything one launch is built from. */
export interface ExtensionLaunchInput {
  runtime: ExtensionRuntime;
  /** `mcp_config.command` and `args`, filled in. */
  command: string;
  args: string[];
  /** `mcp_config.env`, filled in. */
  declaredEnv?: Record<string, string>;
  /** The unpacked bundle (`…/extensions/<id>/app`). */
  appDir: string;
  /** The extension's own writable folder (`…/extensions/<id>/data`). */
  dataDir: string;
  /** Folders and files the user chose in the extension's settings. */
  userReadDirs?: string[];
  userWriteDirs?: string[];
  /** Whether the extension may use the network. */
  network: boolean;
  platform: NodeJS.Platform;
  /** The environment to take the allowlisted names from. */
  parentEnv: NodeJS.ProcessEnv;
  /** The app's binary when running inside Electron. */
  electronExecPath?: string;
  /** The sandbox setting, the working tool (if any) and the home and data folders. */
  sandbox: { enabled: boolean; tool?: SandboxTool; env: SandboxEnv };
  /** Folders the runtime needs to read (Node's or Python's install), from runtimeDirs(PATH). */
  runtimeDirs?: string[];
}

/**
 * Builds how an extension's server starts: program, arguments, environment, start folder and sandbox. Pure.
 *
 * @param i - The bundle, its folders and this computer.
 * @returns The launch; spawn `command` with `args`, `env` and `cwd`, without a shell.
 * @throws {SandboxError} When the command cannot be put in the sandbox safely (it starts with `-`).
 */
export function planExtensionLaunch(i: ExtensionLaunchInput): ExtensionLaunch {
  const c = extensionCommand({ runtime: i.runtime, command: i.command, ...(i.electronExecPath ? { electronExecPath: i.electronExecPath } : {}) });
  const { env, refused } = extensionEnv(i.parentEnv, { runtime: i.runtime, ...(i.declaredEnv ? { declared: i.declaredEnv } : {}), builtInNode: c.builtInNode });
  const read = [i.appDir, ...(i.runtimeDirs ?? []), ...(i.userReadDirs ?? [])];
  // The app's own Node (an Electron binary run as Node) lives outside PATH.
  if (c.builtInNode && i.electronExecPath) read.push(i.electronExecPath.replace(/[\\/][^\\/]+$/, ""));
  const plan = planSandbox({
    platform: i.platform,
    ...(i.sandbox.tool ? { tool: i.sandbox.tool } : {}),
    enabled: i.sandbox.enabled,
    policy: { readDirs: read, writeDirs: [i.dataDir, ...(i.userWriteDirs ?? [])], network: i.network, cwd: i.appDir, trusted: [i.appDir, i.dataDir] },
    env: i.sandbox.env,
    command: c.command,
    args: i.args,
  });
  const note =
    plan.kind !== "none"
      ? `Sandboxed with ${plan.kind}: only its own folders and the ones chosen in its settings; network ${plan.network ? "on" : "off"}.`
      : plan.reason === "unsupported-os"
        ? "Not sandboxed: Windows has no filesystem sandbox here, so it gets only the allowed environment variables and starts in its own folder."
        : plan.reason === "no-tool"
          ? `Not sandboxed: ${i.platform === "darwin" ? "sandbox-exec" : "bwrap"} is missing or does not work here; it gets only the allowed environment variables and starts in its own folder.`
          : "Not sandboxed: the sandbox setting is off; it gets only the allowed environment variables and starts in its own folder.";
  return {
    command: plan.command,
    args: plan.args,
    env,
    cwd: i.appDir,
    isolation: { kind: plan.kind, ...(plan.reason ? { reason: plan.reason } : {}), network: plan.kind === "none" ? true : plan.network, note },
    refusedEnv: refused,
    refusedDirs: plan.refused.map((r) => r.dir),
  };
}

/** Starts bundled extensions' MCP servers with the plan above, on this computer's sandbox tool (if any). */
export class ExtensionSandboxSupervisor {
  /**
   * @param o.runtime - The sandbox runtime (finds and checks bwrap / sandbox-exec, reads the setting).
   * @param o.env - The home and data folders (the never-reachable list).
   * @param o.platform - `process.platform` (tests give another).
   * @param o.parentEnv - The environment to take allowlisted names from (default `process.env`).
   * @param o.electronExecPath - The app's binary inside Electron (default: `process.execPath` when running in Electron).
   */
  constructor(
    private readonly o: { runtime?: SandboxRuntime; env: SandboxEnv; platform?: NodeJS.Platform; parentEnv?: NodeJS.ProcessEnv; electronExecPath?: string },
  ) {}

  /**
   * The launch for one extension's server on this computer.
   *
   * @param i - The bundle and its folders (this computer's parts are filled in).
   * @returns The launch.
   */
  async plan(i: Omit<ExtensionLaunchInput, "platform" | "parentEnv" | "sandbox" | "electronExecPath">): Promise<ExtensionLaunch> {
    const platform = this.o.platform ?? process.platform;
    const status = await this.o.runtime?.status();
    const tool = await this.o.runtime?.tool();
    const electron = this.o.electronExecPath ?? (process.versions.electron ? process.execPath : undefined);
    return planExtensionLaunch({
      ...i,
      platform,
      parentEnv: this.o.parentEnv ?? process.env,
      ...(electron ? { electronExecPath: electron } : {}),
      sandbox: { enabled: status?.enabled ?? false, ...(tool ? { tool } : {}), env: this.o.env },
    });
  }

  /**
   * Starts a launch: no shell, stdio as pipes (MCP over stdin/stdout), no console window on Windows.
   *
   * @param l - From {@link plan}.
   * @returns The running server.
   */
  start(l: ExtensionLaunch): ChildProcess {
    return spawn(l.command, l.args, { env: l.env, cwd: l.cwd, stdio: ["pipe", "pipe", "pipe"], shell: false, windowsHide: true });
  }
}
