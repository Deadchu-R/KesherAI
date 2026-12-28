/**
 * The OS sandbox plan for programs a plugin brings (its MCP servers and hooks; WORK_LIST category 8). Pure: from what
 * the plugin may reach (folders, network yes/no) it builds the exact command line for `bwrap` (Linux) or the profile for
 * `sandbox-exec` (macOS). Nothing runs here; `sandbox-runtime.ts` finds the tool and starts the program.
 *
 * Rules that no policy can change:
 * - Never reachable: `~/.ssh`, `~/.claude`, other credential folders (`~/.aws`, `~/.gnupg`, `~/.config/gcloud` …) and
 *   KesherAI's own data folder. A granted folder that is one of them, sits inside one, or contains one (`~/`, `/`) is
 *   refused and listed in `refused`; the rest of the policy still applies (fail closed: less access, never more).
 *   The one exception: the caller names `trusted` folders inside the data folder (the plugin's own folder and its data
 *   folder), because the plugin lives there.
 * - The network is off unless the policy says `network: true`.
 * - The home folder is never mounted as a whole; the program gets its own `HOME` in a private temp folder.
 *
 * Windows (C1, decided 28.12): no plan, on purpose. Checked what ships with Windows, without a new dependency or native
 * code; nothing gives a boundary that a pure function can plan and that can be trusted:
 * - A job object (no child processes, kill on close) needs `CreateJobObject` / `CreateProcessAsUser`: native code, which
 *   plain Node and PowerShell cannot call without compiling C# on the fly (a compiler and a new moving part).
 * - Hiding the credential folders needs a restricted token or a low-integrity process (`CreateRestrictedToken`), or
 *   changing the permissions of the real folders (never done here).
 * - Firewall rules for the network are machine-wide, need an administrator, and would outlive the program.
 * - AppContainer and Windows Sandbox are not on every edition (Home has no Windows Sandbox) and do not wrap a process.
 * So the plan is `none` with the reason `unsupported-os` (the card says "not sandboxed" and names Windows), whatever tool
 * is passed in; `network` stays true in that plan because nothing closes it. `sandbox-runtime.ts` reports the same.
 * A real plan can replace this once a small native helper is allowed as a dependency.
 */
import { posix } from "node:path";

/** What a plugin's programs may reach. */
export interface SandboxPolicy {
  /** Folders (or files) the program may read. */
  readDirs: string[];
  /** Folders the program may read and write. */
  writeDirs: string[];
  /** Whether it may use the network. */
  network: boolean;
  /** Where the program starts (it must be allowed by the rules above, else it starts at the sandbox's root). */
  cwd?: string;
  /** Folders inside KesherAI's data folder that the caller vouches for (the plugin's own folder and data folder). */
  trusted?: string[];
}

/** Where the person's folders are, so the never-reachable list can be built. */
export interface SandboxEnv {
  /** The user's home folder. */
  home: string;
  /** KesherAI's data folder. */
  dataRoot: string;
  /** More folders to keep out (a test or the owner's own). */
  extraForbidden?: string[];
}

/** The program that does the sandboxing on this computer. */
export interface SandboxTool {
  kind: "bwrap" | "sandbox-exec";
  /** Its full path. */
  path: string;
}

/** Why a program is not sandboxed. */
export type SandboxReason = "off" | "no-tool" | "unsupported-os";

/** A folder the plan left out, and why. */
export interface RefusedDir {
  dir: string;
  why: "forbidden" | "contains-forbidden" | "not-absolute";
}

/** What to run: the sandbox wrapper, or the plain command when there is none. */
export interface SandboxPlan {
  kind: "bwrap" | "sandbox-exec" | "none";
  /** Why it is `none`. */
  reason?: SandboxReason;
  /** The program to start. */
  command: string;
  /** Its arguments. */
  args: string[];
  /** The sandbox-exec profile (also kept for the tests and the "what it may reach" view). */
  profile?: string;
  /** Whether the network is open. */
  network: boolean;
  /** Folders of the policy that were left out. */
  refused: RefusedDir[];
}

/** Thrown for a command the wrapper cannot take safely. */
export class SandboxError extends Error {}

/** Folders under the home folder that hold keys, tokens or other programs' sessions. */
const HOME_SECRETS = [
  ".ssh",
  ".claude",
  ".aws",
  ".gnupg",
  ".azure",
  ".kube",
  ".docker",
  ".netrc",
  ".git-credentials",
  ".npmrc",
  ".pypirc",
  ".config/gcloud",
  ".config/gh",
  ".local/share/keyrings",
  "Library/Keychains",
];

/** What a program needs to start on Linux (read only; `-try` so a missing one is skipped). */
const LINUX_SYSTEM = ["/usr", "/bin", "/sbin", "/lib", "/lib32", "/lib64", "/etc/alternatives", "/etc/ssl", "/etc/ca-certificates", "/etc/pki", "/etc/ld.so.cache", "/etc/ld.so.conf", "/etc/ld.so.conf.d", "/etc/passwd", "/etc/group", "/etc/nsswitch.conf", "/etc/localtime", "/etc/hosts", "/etc/resolv.conf"];

/** What a program needs to start on macOS (read only). */
const MAC_SYSTEM = ["/usr", "/bin", "/sbin", "/System", "/Library", "/dev", "/private/etc", "/etc", "/var/db/timezone", "/opt/homebrew", "/Applications"];

/**
 * The folders no program of a plugin may reach.
 *
 * @param env - The home and data folders.
 * @returns Normalised absolute paths.
 */
export function forbiddenPaths(env: SandboxEnv): string[] {
  const home = posix.normalize(env.home);
  const out = [...HOME_SECRETS.map((p) => posix.join(home, p)), posix.normalize(env.dataRoot), ...(env.extraForbidden ?? []).map((p) => posix.normalize(p))];
  if (home !== "/") out.push("/Library/Keychains");
  return [...new Set(out.map(trim))];
}

/** Removes a trailing slash (not from the root). */
function trim(p: string): string {
  return p.length > 1 && p.endsWith("/") ? p.slice(0, -1) : p;
}

/** Whether `a` is `b` or inside it. */
function inside(a: string, b: string): boolean {
  return a === b || (b === "/" ? a.startsWith("/") : a.startsWith(`${b}/`));
}

/**
 * Splits a policy's folders into the ones the plan may use and the ones it refuses.
 *
 * @param dirs - The folders asked for.
 * @param env - The home and data folders.
 * @param trusted - Folders inside the data folder that are allowed.
 * @returns `ok` (normalised, no duplicates) and `refused`.
 */
export function checkDirs(dirs: string[], env: SandboxEnv, trusted: string[] = []): { ok: string[]; refused: RefusedDir[] } {
  const forbidden = forbiddenPaths(env);
  const dataRoot = trim(posix.normalize(env.dataRoot));
  const trust = trusted.map((t) => trim(posix.normalize(t)));
  const ok: string[] = [];
  const refused: RefusedDir[] = [];
  for (const raw of dirs) {
    // eslint-disable-next-line no-control-regex
    if (typeof raw !== "string" || !raw.startsWith("/") || /[\u0000-\u001f]/.test(raw)) {
      refused.push({ dir: String(raw).slice(0, 200), why: "not-absolute" });
      continue;
    }
    const d = trim(posix.normalize(raw));
    if (forbidden.some((f) => f !== d && inside(f, d))) refused.push({ dir: d, why: "contains-forbidden" });
    else if (forbidden.some((f) => inside(d, f) && !(f === dataRoot && trust.some((t) => inside(d, t))))) refused.push({ dir: d, why: "forbidden" });
    else if (!ok.includes(d)) ok.push(d);
  }
  return { ok, refused };
}

/** Quotes a path for a sandbox-exec profile (the checks above already refused control characters). */
function sb(p: string): string {
  return `"${p.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/** The Linux command line: a private user, process, IPC and (unless allowed) network namespace with only the listed folders. */
function bwrapArgs(read: string[], write: string[], network: boolean, cwd: string | undefined, command: string, args: string[]): string[] {
  const a = ["--die-with-parent", "--new-session", "--unshare-all"];
  if (network) a.push("--share-net");
  a.push("--proc", "/proc", "--dev", "/dev", "--tmpfs", "/tmp", "--setenv", "HOME", "/tmp");
  for (const p of LINUX_SYSTEM) a.push("--ro-bind-try", p, p);
  // A systemd-resolved machine keeps the real resolv.conf here; without it a program with network cannot resolve names.
  if (network) a.push("--ro-bind-try", "/run/systemd/resolve", "/run/systemd/resolve");
  for (const p of read) if (!write.includes(p)) a.push("--ro-bind-try", p, p);
  for (const p of write) a.push("--bind-try", p, p);
  if (cwd) a.push("--chdir", cwd);
  return [...a, command, ...args];
}

/** The macOS profile: deny everything, then allow what is listed; the forbidden folders are denied last so they win. */
function seatbeltProfile(read: string[], write: string[], network: boolean, forbidden: string[]): string {
  const withReal = (ps: string[]) => [...new Set(ps.flatMap((p) => (p.startsWith("/tmp") || p.startsWith("/var") || p.startsWith("/etc") ? [p, `/private${p}`] : [p])))];
  const lines = [
    "(version 1)",
    "(deny default)",
    "(allow process-exec)",
    "(allow process-fork)",
    "(allow signal (target self))",
    "(allow sysctl-read)",
    "(allow mach-lookup)",
    "(allow ipc-posix-shm)",
    "(allow file-read-metadata)",
    `(allow file-read* ${withReal([...MAC_SYSTEM, ...read, ...write]).map((p) => `(subpath ${sb(p)})`).join(" ")})`,
    `(allow file-write* (literal "/dev/null") ${withReal(["/tmp", "/var/tmp", ...write]).map((p) => `(subpath ${sb(p)})`).join(" ")})`,
  ];
  if (network) lines.push("(allow network*)");
  lines.push(`(deny file-read* file-write* ${withReal(forbidden).map((p) => `(subpath ${sb(p)})`).join(" ")})`);
  return lines.join("\n");
}

/**
 * Builds the command that starts a program inside the OS sandbox.
 *
 * @param i.platform - `process.platform`.
 * @param i.tool - The sandbox program found on this computer (none: the program runs as it is).
 * @param i.enabled - The "run plugin programs in a sandbox" setting.
 * @param i.policy - What the program may reach.
 * @param i.env - The home and data folders.
 * @param i.command - The program.
 * @param i.args - Its arguments.
 * @returns The plan: spawn `plan.command` with `plan.args`. Kind `none` carries the reason and the original command.
 * @throws {SandboxError} When the command starts with `-` (the wrapper would read it as its own option).
 */
export function planSandbox(i: { platform: NodeJS.Platform; tool?: SandboxTool; enabled: boolean; policy: SandboxPolicy; env: SandboxEnv; command: string; args: string[] }): SandboxPlan {
  const none = (reason: SandboxReason): SandboxPlan => ({ kind: "none", reason, command: i.command, args: i.args, network: true, refused: [] });
  if (!i.enabled) return none("off");
  if (i.platform === "win32") return none("unsupported-os");
  const want = i.platform === "linux" ? "bwrap" : i.platform === "darwin" ? "sandbox-exec" : undefined;
  if (!want) return none("unsupported-os");
  if (!i.tool || i.tool.kind !== want) return none("no-tool");
  if (!i.command || i.command.startsWith("-") || i.command.includes("\0")) throw new SandboxError("This program name cannot be sandboxed.");

  const trusted = i.policy.trusted ?? [];
  const read = checkDirs(i.policy.readDirs, i.env, trusted);
  const write = checkDirs(i.policy.writeDirs, i.env, trusted);
  const cwdCheck = i.policy.cwd ? checkDirs([i.policy.cwd], i.env, trusted) : { ok: [], refused: [] };
  // A start folder the plan refuses is not mounted either, so the program starts at the sandbox's root.
  const cwd = cwdCheck.ok[0];
  const mounts = { read: [...read.ok, ...(cwd ? [cwd] : [])], write: write.ok };
  const refused = [...read.refused, ...write.refused, ...cwdCheck.refused];
  const network = i.policy.network === true;

  if (want === "bwrap") {
    return { kind: "bwrap", command: i.tool.path, args: bwrapArgs(mounts.read, mounts.write, network, cwd, i.command, i.args), network, refused };
  }
  const profile = seatbeltProfile(mounts.read, mounts.write, network, forbiddenPaths(i.env));
  return { kind: "sandbox-exec", command: i.tool.path, args: ["-p", profile, i.command, ...i.args], profile, network, refused };
}
