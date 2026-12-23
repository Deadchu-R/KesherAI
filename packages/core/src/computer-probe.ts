/**
 * What this computer can do for computer control (macOS and Linux): a read-only probe. It runs version and status
 * commands and reads permissions; it installs nothing, changes nothing and never opens a permission prompt. Windows
 * needs no probe.
 */
import { execFile } from "node:child_process";
import type { ComputerProblem, ComputerSupport } from "@kesher/shared";

/** Runs a command: whether it exited well, and what it printed. */
export type ProbeRun = (cmd: string, args: string[]) => Promise<{ ok: boolean; out: string }>;

/** Where the probe looks (tests pass a fake). */
export interface ProbeHost {
  platform: NodeJS.Platform;
  env: Record<string, string | undefined>;
  run: ProbeRun;
}

const realRun: ProbeRun = (cmd, args) =>
  new Promise((resolve) => {
    execFile(cmd, args, { timeout: 5000, windowsHide: true }, (err, stdout, stderr) => resolve({ ok: !err, out: `${stdout}${stderr}` }));
  });

/** This computer. */
export const probeHost = (): ProbeHost => ({ platform: process.platform, env: process.env, run: realRun });

/**
 * The Linux desktop session from the environment. Wayland wins over `DISPLAY` (XWayland sets it too).
 *
 * @param env - The environment.
 */
export function linuxSession(env: ProbeHost["env"]): "x11" | "wayland" | "none" {
  if (env.XDG_SESSION_TYPE === "wayland" || env.WAYLAND_DISPLAY) return "wayland";
  return env.DISPLAY ? "x11" : "none";
}

/** JavaScript for Automation: reads the two macOS permissions without asking for them. */
export const MAC_PERMISSIONS_JXA = [
  "ObjC.import('ApplicationServices')",
  "ObjC.bindFunction('AXIsProcessTrusted', ['bool', []])",
  "ObjC.bindFunction('CGPreflightScreenCaptureAccess', ['bool', []])",
  "JSON.stringify({ accessibility: !!$.AXIsProcessTrusted(), screen: !!$.CGPreflightScreenCaptureAccess() })",
].join(";");

/**
 * Probes the computer.
 *
 * @param host - Where to look (default: this computer).
 * @returns What was found. A check that itself fails is not counted as a problem on a Mac (it cannot tell).
 */
export async function probeComputer(host: ProbeHost = probeHost()): Promise<ComputerSupport> {
  const done = (platform: ComputerSupport["platform"], problems: ComputerProblem[], more: Partial<ComputerSupport> = {}): ComputerSupport => ({ platform, ok: problems.length === 0, problems, ...more });
  if (host.platform === "win32") return done("windows", []);
  if (host.platform === "darwin") {
    const r = await host.run("osascript", ["-l", "JavaScript", "-e", MAC_PERMISSIONS_JXA]);
    let p: { accessibility?: unknown; screen?: unknown } = {};
    try {
      if (r.ok) p = JSON.parse(r.out.trim()) as typeof p;
    } catch {
      /* cannot tell */
    }
    return done("macos", [...(p.accessibility === false ? ["mac-accessibility" as const] : []), ...(p.screen === false ? ["mac-screen" as const] : [])]);
  }
  if (host.platform !== "linux") return done("other", ["unsupported-system"]);
  const session = linuxSession(host.env);
  const portal = async (name: "RemoteDesktop" | "ScreenCast") => {
    const r = await host.run("busctl", ["--user", "get-property", "org.freedesktop.portal.Desktop", "/org/freedesktop/portal/desktop", `org.freedesktop.portal.${name}`, "version"]);
    const v = r.ok ? /^u (\d+)/.exec(r.out.trim())?.[1] : undefined;
    return v === undefined ? undefined : Number(v);
  };
  const [remoteDesktop, screenCast, atspi] = await Promise.all([portal("RemoteDesktop"), portal("ScreenCast"), host.run("busctl", ["--user", "status", "org.a11y.Bus"]).then((r) => r.ok)]);
  const linux = { atspi, ...(remoteDesktop === undefined ? {} : { remoteDesktopPortal: remoteDesktop }), ...(screenCast === undefined ? {} : { screenCastPortal: screenCast }) };
  const problems: ComputerProblem[] = [];
  if (session === "none") problems.push("no-display");
  else if (session === "wayland") problems.push("wayland");
  else {
    if (!(await host.run("xdotool", ["version"])).ok) problems.push("no-xdotool");
    if (!(await host.run("import", ["-version"])).ok && !(await host.run("scrot", ["--version"])).ok) problems.push("no-screenshot-tool");
  }
  return done("linux", problems, { session, linux });
}
