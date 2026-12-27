/**
 * Finds the OS sandbox tool on this computer (`bwrap` on Linux, `sandbox-exec` on macOS), checks once that it really
 * works here (a container or a locked-down kernel can refuse user namespaces), and builds the plans of `sandbox-plan.ts`
 * with the "run plugin programs in a sandbox" setting. A computer without a working tool is never silent: the status
 * says why, and the plugin card shows a "not sandboxed" badge.
 */
import { execFile } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { delimiter, join } from "node:path";
import { planSandbox, type SandboxEnv, type SandboxPlan, type SandboxPolicy, type SandboxReason, type SandboxTool } from "./sandbox-plan.js";

/** What the page shows about the sandbox on this computer. */
export interface SandboxStatus {
  /** The setting. */
  enabled: boolean;
  platform: string;
  /** The tool that is found and works. */
  tool?: SandboxTool["kind"];
  /** Programs of plugins really run sandboxed (setting on and a working tool). */
  active: boolean;
  /** Why not (setting off, no tool, a system with no way to do it). */
  reason?: SandboxReason;
}

/** Looks for an executable by name (PATH and the usual system folders). */
function findExecutable(name: string): string | undefined {
  const dirs = [...(process.env.PATH ?? "").split(delimiter), "/usr/bin", "/bin", "/usr/local/bin"];
  for (const d of dirs) {
    if (!d) continue;
    try {
      accessSync(join(d, name), constants.X_OK);
      return join(d, name);
    } catch {
      /* not here */
    }
  }
  return undefined;
}

/** Runs a tiny program inside the sandbox; true when it ran. */
function smokeTest(tool: SandboxTool): Promise<boolean> {
  const args = tool.kind === "bwrap" ? ["--unshare-all", "--die-with-parent", "--ro-bind", "/", "/", "true"] : ["-p", "(version 1)(allow default)", "/usr/bin/true"];
  return new Promise((done) => execFile(tool.path, args, { timeout: 10_000, windowsHide: true }, (err) => done(!err)));
}

/** The sandbox for plugin programs. */
export class SandboxRuntime {
  private found?: Promise<SandboxTool | undefined>;

  /**
   * @param o.enabled - Reads the setting each time.
   * @param o.env - The home and data folders.
   * @param o.platform - `process.platform` (tests give another).
   * @param o.find - Finds a program by name (tests give a fake).
   * @param o.probe - Checks that the tool works (tests give a fake).
   */
  constructor(
    private readonly o: { enabled: () => boolean; env: SandboxEnv; platform?: NodeJS.Platform; find?: (name: string) => string | undefined; probe?: (t: SandboxTool) => Promise<boolean> },
  ) {}

  /** @returns The platform the plans are made for. */
  get platform(): NodeJS.Platform {
    return this.o.platform ?? process.platform;
  }

  /** @returns The working tool, or undefined (looked up once). */
  tool(): Promise<SandboxTool | undefined> {
    this.found ??= (async () => {
      const kind = this.platform === "linux" ? "bwrap" : this.platform === "darwin" ? "sandbox-exec" : undefined;
      if (!kind) return undefined;
      const path = (this.o.find ?? findExecutable)(kind);
      if (!path) return undefined;
      const t: SandboxTool = { kind, path };
      return (await (this.o.probe ?? smokeTest)(t)) ? t : undefined;
    })();
    return this.found;
  }

  /** @returns What the page shows. */
  async status(): Promise<SandboxStatus> {
    const enabled = this.o.enabled();
    const tool = await this.tool();
    const base = { enabled, platform: this.platform, ...(tool ? { tool: tool.kind } : {}) };
    if (!enabled) return { ...base, active: false, reason: "off" };
    if (this.platform !== "linux" && this.platform !== "darwin") return { ...base, active: false, reason: "unsupported-os" };
    return tool ? { ...base, active: true } : { ...base, active: false, reason: "no-tool" };
  }

  /**
   * The command that starts a program under the policy (or the plain command, with the reason).
   *
   * @param command - The program.
   * @param args - Its arguments.
   * @param policy - What it may reach.
   */
  async plan(command: string, args: string[], policy: SandboxPolicy): Promise<SandboxPlan> {
    const tool = await this.tool();
    return planSandbox({ platform: this.platform, ...(tool ? { tool } : {}), enabled: this.o.enabled(), policy, env: this.o.env, command, args });
  }
}

/** The answer of `RunCommandSandbox.wrap`: the argv to start, or why the command is refused. Matches `RunSandbox` in the agent package. */
export type RunCommandWrap = { argv: string[] } | { refused: string };

/**
 * The OS sandbox of `run_command` (opt-in, "workspace-write" like Codex): writes only inside the chat's workspace and
 * the temp folder, never the secret folders or KesherAI's data folder, network off unless the chat allows it.
 * Setting off: the argv is returned as it is. Setting on and no working tool (or Windows): refused with the reason.
 * It depends on the runtime's tool finder and the planner only (the agent package sees just the `wrap` shape).
 */
export class RunCommandSandbox {
  /**
   * @param o.runtime - Finds and checks the sandbox tool.
   * @param o.enabled - Reads the "run_command in an OS sandbox" setting each time.
   * @param o.env - The home and data folders.
   * @param o.tmp - The temp folder (writable).
   * @param o.network - Whether the chat allows the network for commands (read each time).
   */
  constructor(private readonly o: { runtime: SandboxRuntime; enabled: () => boolean; env: SandboxEnv; tmp: string; network?: () => boolean }) {}

  /**
   * @param argv - The program and its arguments (for a shell line: `["sh", "-c", line]`).
   * @param cwd - The chat's workspace.
   */
  async wrap(argv: string[], cwd: string): Promise<RunCommandWrap> {
    if (!this.o.enabled()) return { argv };
    const [command, ...args] = argv;
    if (!command) return { refused: "OS sandbox: empty command." };
    const tool = await this.o.runtime.tool();
    const policy: SandboxPolicy = { readDirs: [], writeDirs: [cwd, this.o.tmp], network: this.o.network?.() === true, cwd };
    let plan: SandboxPlan;
    try {
      plan = planSandbox({ platform: this.o.runtime.platform, ...(tool ? { tool } : {}), enabled: true, policy, env: this.o.env, command, args });
    } catch (e) {
      return { refused: `OS sandbox: ${(e as Error).message}` };
    }
    if (plan.kind === "none") {
      const why = plan.reason === "unsupported-os" ? "this system has no OS sandbox (Windows is not covered yet)" : "no working sandbox tool was found (bwrap on Linux, sandbox-exec on macOS)";
      return { refused: `Command not run: the OS sandbox for run_command is on, but ${why}. Turn the setting off to run it unsandboxed.` };
    }
    return { argv: [plan.command, ...plan.args] };
  }
}

/**
 * The folders a program's own tools live in: each `PATH` folder and its parent (Node's `bin` needs the `lib` beside it),
 * without the system folders the sandbox always has. The plan still refuses any of them that is forbidden.
 *
 * @param pathValue - The program's `PATH`.
 * @returns Absolute folders.
 */
export function runtimeDirs(pathValue: string | undefined): string[] {
  const out = new Set<string>();
  for (const d of (pathValue ?? "").split(delimiter)) {
    if (!d.startsWith("/") || /^\/(usr|bin|sbin|lib|lib32|lib64)(\/|$)/.test(d)) continue;
    out.add(d);
    const parent = d.replace(/\/[^/]+\/?$/, "");
    if (parent.split("/").length > 3) out.add(parent);
  }
  return [...out];
}
