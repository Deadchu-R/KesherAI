/**
 * Computer control on Linux under X11: xdotool for the mouse, keyboard and windows, ImageMagick (`import`) or scrot for
 * the picture. It installs nothing: with a tool missing, on Wayland or with no display, every picture and input is
 * refused with the reason (computer-probe.ts). Approvals and per-app tiers are the same as on Windows (computer.ts).
 */
import { readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { COMPUTER_PROBLEM_TEXT, type ComputerSupport } from "@kesher/shared";
import { probeComputer } from "./computer-probe.js";
import { parseShellNumbers, type Backend } from "./computer.js";

/** What the backend touches (tests pass fakes). */
export interface LinuxDeps {
  /** Runs a command and returns what it printed; rejects when it fails. */
  run(cmd: string, args: string[]): Promise<string>;
  /** Reads a file (`/proc/<pid>/comm`, the screenshot). */
  read(path: string): Promise<Buffer>;
  /** What this computer can do. */
  probe(): Promise<ComputerSupport>;
}

const KEY_NAMES: Record<string, string> = {
  ctrl: "ctrl", control: "ctrl", shift: "shift", alt: "alt", option: "alt", cmd: "super", command: "super", meta: "super", win: "super", windows: "super", super: "super",
  enter: "Return", return: "Return", esc: "Escape", escape: "Escape", tab: "Tab", space: "space", backspace: "BackSpace", delete: "Delete", del: "Delete", insert: "Insert",
  up: "Up", down: "Down", left: "Left", right: "Right", home: "Home", end: "End", pageup: "Prior", pagedown: "Next",
};

/**
 * A key combination ("ctrl+s", "Enter", "alt+F4") in xdotool's key names.
 *
 * @param combo - Keys joined by "+".
 */
export function xdotoolCombo(combo: string): string {
  return combo
    .split("+")
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => KEY_NAMES[p.toLowerCase()] ?? (/^f\d{1,2}$/i.test(p) ? p.toUpperCase() : p))
    .join("+");
}

/**
 * Why a shortcut is never pressed (undefined: it may be): the log-out dialog, the screen lock, a console switch or an X
 * restart, and Alt+F2, the desktop's "Run a command" box, which the window in front does not show (typing there would
 * run a command without run_command's approval).
 *
 * @param combo - In xdotool's key names (see {@link xdotoolCombo}).
 */
export function refusedCombo(combo: string): string | undefined {
  const keys = new Set(
    combo
      .toLowerCase()
      .split("+")
      .map((k) => k.replace(/^(super|meta|hyper)(_[lr])?$/, "super").replace(/^(ctrl|control)(_[lr])?$/, "ctrl").replace(/^alt(_[lr])?$/, "alt")),
  );
  const has = (k: string) => keys.has(k);
  if (has("ctrl") && has("alt") && (has("delete") || has("kp_delete"))) return "Ctrl+Alt+Delete is never pressed by KesherAI.";
  if (has("l") && (has("super") || (has("ctrl") && has("alt")))) return "Locking the computer is never pressed by KesherAI.";
  if (has("ctrl") && has("alt") && (has("backspace") || [...keys].some((k) => /^f\d{1,2}$/.test(k)))) return "Switching consoles or restarting the display is never pressed by KesherAI.";
  if (has("alt") && has("f2")) return "Alt+F2 opens the desktop's run-a-command box; use run_command instead.";
  if ([...keys].some((k) => k.startsWith("xf86switch_vt"))) return "Switching consoles or restarting the display is never pressed by KesherAI.";
  // A key given by its number ("67", "0xffbf") would pass the names above.
  if ([...keys].some((k) => /^(0x[0-9a-f]+|u[0-9a-f]{4,}|\d{2,})$/.test(k))) return "A key is pressed by its name, not by its number.";
  return undefined;
}

/**
 * The X11 backend.
 *
 * @param deps - The commands, files and probe it uses.
 * @returns The backend.
 */
export function linuxBackend(deps: LinuxDeps): Backend {
  const { run } = deps;
  const n = (v: number) => String(Math.round(v));
  let probed: { at: number; support: Promise<ComputerSupport> } | undefined;
  // Refuses with the reason when this computer cannot; the probe is kept for 30 seconds.
  const ready = async () => {
    if (!probed || Date.now() - probed.at > 30_000) probed = { at: Date.now(), support: deps.probe() };
    const s = await probed.support;
    if (!s.ok) throw new Error(s.problems.map((p) => `${COMPUTER_PROBLEM_TEXT[p].en} / ${COMPUTER_PROBLEM_TEXT[p].he}`).join(" "));
  };
  const xdo = async (...args: string[]) => {
    await ready();
    await run("xdotool", args);
  };
  const quiet = (...args: string[]) => run("xdotool", args).catch(() => "");
  return {
    async screenshot(maxWidth) {
      await ready();
      const file = join(tmpdir(), `kesher-shot-${randomUUID()}.png`);
      let png: Buffer;
      try {
        await run("import", ["-window", "root", "-resize", `${maxWidth}x>`, file]).catch(() => run("scrot", ["-o", file]));
        png = await deps.read(file);
      } finally {
        await rm(file, { force: true });
      }
      // The picture's own size: scrot does not shrink, so the scale comes from what was really written.
      const width = png.length >= 24 ? png.readUInt32BE(16) : 0;
      const height = png.length >= 24 ? png.readUInt32BE(20) : 0;
      const [desk = 0] = (await quiet("getdisplaygeometry")).trim().split(/\s+/).map(Number);
      return { png, scale: desk && width ? width / desk : 1, width, height };
    },
    async foreground() {
      const id = (await quiet("getactivewindow")).trim();
      if (!id) return { app: "", title: "" };
      const title = (await quiet("getwindowname", id)).trim();
      const pid = (await quiet("getwindowpid", id)).trim();
      const app = /^\d+$/.test(pid) ? (await deps.read(`/proc/${pid}/comm`).then((b) => b.toString("utf8"), () => "")).trim() : "";
      return { app, title };
    },
    async foregroundRect() {
      const g = parseShellNumbers(await quiet("getactivewindow", "getwindowgeometry", "--shell"));
      return g.WIDTH && g.HEIGHT && g.X !== undefined && g.Y !== undefined ? { rect: { x: g.X, y: g.Y, width: g.WIDTH, height: g.HEIGHT }, maximized: false } : undefined;
    },
    async placeForeground(r) {
      return xdo("getactivewindow", "windowmove", n(r.x), n(r.y), "windowsize", n(r.width), n(r.height)).then(() => true, () => false);
    },
    async cursor() {
      const g = parseShellNumbers(await quiet("getmouselocation", "--shell"));
      return g.X !== undefined && g.Y !== undefined ? [g.X, g.Y] : undefined;
    },
    async click(x, y, button, double) {
      await xdo("mousemove", n(x), n(y), "click", ...(double ? ["--repeat", "2"] : []), button === "right" ? "3" : "1");
    },
    async move(x, y) {
      await xdo("mousemove", n(x), n(y));
    },
    async mouseDown() {
      await xdo("mousedown", "1");
    },
    async mouseUp() {
      await xdo("mouseup", "1");
    },
    async type(text) {
      await xdo("type", "--delay", "20", "--", text);
    },
    async key(combo) {
      const keys = xdotoolCombo(combo);
      const refused = refusedCombo(keys);
      if (refused) throw new Error(refused);
      await xdo("key", "--", keys);
    },
    async activate(app) {
      await ready();
      return run("xdotool", ["search", "--onlyvisible", "--class", app, "windowactivate"]).then(() => true, () => false);
    },
    async drag(x1, y1, x2, y2) {
      await xdo("mousemove", n(x1), n(y1), "mousedown", "1", "mousemove", n(x2), n(y2), "mouseup", "1");
    },
    async scroll(x, y, amount) {
      await xdo("mousemove", n(x), n(y), "click", "--repeat", String(Math.min(20, Math.abs(Math.round(amount)) || 1)), amount > 0 ? "5" : "4");
    },
  };
}

/** This computer's backend. @param run - Runs a command (computer.ts's runner). */
export const systemLinuxBackend = (run: LinuxDeps["run"]): Backend => linuxBackend({ run, read: (p) => readFile(p), probe: () => probeComputer() });
