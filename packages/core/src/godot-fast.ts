import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";

/**
 * Godot's fast path, like unity-fast.ts: make a project and run a script with
 * Godot's own headless mode, no editor window.
 *
 * - {@link createGodotProject} writes a minimal Godot 4 project (`config_version=5`)
 *   and runs `godot --headless --import` once, which fills `.godot/` (class
 *   names, UIDs). Without that first import a script using a `class_name`
 *   fails with "Could not find type".
 * - {@link runGodotScript} runs a script (or only checks its syntax) and reads
 *   the errors from the output: Godot exits with 0 even after a script error,
 *   so the exit code alone is never trusted.
 */

/** A script, parse or test error read from Godot's output. */
export interface GodotDiagnostic {
  /** `res://…` path, or "" when Godot named none. */
  file: string;
  /** 1-based, 0 when unknown. */
  line: number;
  message: string;
  kind: "parse" | "script" | "error" | "assert";
}

/** What a headless run reports. */
export interface GodotRun {
  /** True when it exited 0 and printed no error. */
  ok: boolean;
  code: number;
  timedOut: boolean;
  errors: GodotDiagnostic[];
  /** The last part of the output (stdout and stderr), for the agent. */
  output: string;
}

/** Runs a process and gives back its output; replaced in tests. */
export type GodotExec = (exe: string, args: string[], timeoutMs: number) => Promise<{ code: number; out: string; timedOut: boolean }>;

/** The real runner. */
export const execGodot: GodotExec = (exe, args, timeoutMs) =>
  new Promise((resolve) => {
    execFile(exe, args, { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024, windowsHide: true }, (error, stdout, stderr) => {
      const e = error as (NodeJS.ErrnoException & { killed?: boolean }) | null;
      resolve({ code: e ? (typeof e.code === "number" ? e.code : 1) : 0, out: `${stdout ?? ""}\n${stderr ?? ""}`.trim(), timedOut: !!e?.killed });
    });
  });

const OUTPUT_TAIL = 6000;

/**
 * Reads Godot's errors: `SCRIPT ERROR: Parse Error: msg` followed by
 * `at: GDScript::reload (res://a.gd:12)`, `res://a.gd:12 - Parse Error: msg`
 * (from `--check-only`), and plain `ERROR: msg`.
 *
 * @param text - stdout and stderr of a run.
 */
export function parseGodotErrors(text: string): GodotDiagnostic[] {
  const lines = text.split(/\r?\n/);
  const out: GodotDiagnostic[] = [];
  const seen = new Set<string>();
  const push = (d: GodotDiagnostic) => {
    const key = `${d.file}|${d.line}|${d.message}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(d);
  };
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!.trim();
    let m = /^(res:\/\/\S+?):(\d+)\s+-\s+(Parse Error|Error):\s*(.+)$/.exec(l);
    if (m) {
      push({ file: m[1]!, line: Number(m[2]), message: m[4]!.trim(), kind: m[3] === "Parse Error" ? "parse" : "script" });
      continue;
    }
    m = /^(SCRIPT ERROR|ERROR):\s*(?:(Parse Error|Compile Error):\s*)?(.+)$/.exec(l);
          if (!m) {
            // GUT: "FAILED: expected X but got Y" at res://path.gd:line
            const gut = /^(?:\[[A-Z]+\]\s*)?FAILED:\s*(.+?)\s*at\s+(res:\/\/\S+?):(\d+)/i.exec(l);
            if (gut) {
              push({ file: gut[2]!, line: Number(gut[3]), message: gut[1]!.trim(), kind: "assert" });
              continue;
            }
            // GdUnit4: "[ERROR] (file:line) message" or "GdUnit4AssertError: msg at res://file.gd:line"
                    const gdunit = /^\[(?:ERROR|FAIL)\]\s*\(([^)]+)\)\s*(.+)$/i.exec(l);
                    if (gdunit) {
                      const loc = /^(res:\/\/\S+?):(\d+)$/.exec(gdunit[1]!);
                      push({ file: loc?.[1] ?? "", line: loc ? Number(loc[2]) : 0, message: gdunit[2]!.trim(), kind: "assert" });
                      continue;
                    }
            const gdErr = /^GdUnit4AssertError:\s*(.+?)\s+at\s+(res:\/\/\S+?):(\d+)$/i.exec(l);
            if (gdErr) {
              push({ file: gdErr[2]!, line: Number(gdErr[3]), message: gdErr[1]!.trim(), kind: "assert" });
              continue;
            }
            continue;
          }
          // The location is on the next "at:" line.
          const at = /^at:\s.*?\((res:\/\/[^:)]+):(\d+)\)/.exec((lines[i + 1] ?? "").trim());
          push({ file: at?.[1] ?? "", line: at ? Number(at[2]) : 0, message: m[3]!.trim(), kind: m[2] ? "parse" : m[1] === "SCRIPT ERROR" ? "script" : "error" });
        }
        return out;
      }

/**
 * Runs a headless Godot command and reads the errors from its output.
 *
 * @param exe - The Godot executable.
 * @param args - Arguments after `--headless`.
 * @param timeoutMs - The run is stopped after this long.
 * @param exec - Process runner.
 */
async function headless(exe: string, args: string[], timeoutMs: number, exec: GodotExec): Promise<GodotRun> {
  const r = await exec(exe, ["--headless", ...args], timeoutMs);
  const errors = parseGodotErrors(r.out);
  return { ok: r.code === 0 && !r.timedOut && errors.length === 0, code: r.code, timedOut: r.timedOut, errors, output: r.out.slice(-OUTPUT_TAIL) };
}

/**
 * The text of a minimal Godot 4 project.godot.
 *
 * @param name - The project's name (quotes and line breaks are removed).
 */
export function projectGodotText(name: string): string {
  const safe = name.replace(/["\\\r\n\t]/g, "").trim().slice(0, 60) || "KesherGame";
  return `; Engine configuration file.\nconfig_version=5\n\n[application]\n\nconfig/name="${safe}"\nconfig/features=PackedStringArray("4.3")\n`;
}

/** .gitignore for a Godot project. */
export const GODOT_GITIGNORE = ".godot/\n*.translation\n.import/\nexport.cfg\nexport_presets.cfg\n*.tmp\n";

/**
 * Makes a Godot project and imports it, so scripts with `class_name` work at once.
 *
 * @param exe - The Godot 4 executable.
 * @param dir - The new project's folder (absolute; must not already hold a project.godot).
 * @param name - The project's name.
 * @param opts - Timeout (default 120 s, the first import of a project) and a test runner.
 * @returns The import run; a project that already exists is an error, never overwritten.
 */
export async function createGodotProject(exe: string, dir: string, name: string, opts: { timeoutMs?: number; exec?: GodotExec } = {}): Promise<GodotRun & { created: boolean }> {
  if (!isAbsolute(dir)) throw new Error("The project folder must be an absolute path.");
  if (existsSync(join(dir, "project.godot"))) throw new Error("That folder already has a project.godot.");
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "project.godot"), projectGodotText(name));
  if (!existsSync(join(dir, ".gitignore"))) await writeFile(join(dir, ".gitignore"), GODOT_GITIGNORE);
  const run = await headless(exe, ["--path", dir, "--import"], opts.timeoutMs ?? 120_000, opts.exec ?? execGodot);
  return { ...run, created: true };
}

/**
 * Scaffolds a minimal Godot 4 project (`config_version=5`) with a `.gitignore`
 * and runs `godot --headless --path <dir> --import` to populate `.godot/` caches
 * and UIDs. Alias of {@link createGodotProject} for callers that expect this name.
 *
 * @param exe - The Godot 4 executable.
 * @param dir - Absolute path of the new project folder (must not already hold a project.godot).
 * @param name - Project name written into `project.godot`.
 * @param opts - Optional timeout and test exec override.
 */
export const createMinimalGodotProject = createGodotProject;

/**
 * Runs a GDScript (a `SceneTree` or `MainLoop` script) headless, or only checks its syntax.
 *
 * @param exe - The Godot 4 executable.
 * @param dir - The project folder.
 * @param script - `res://` path of the script (anything else, or `..`, is refused).
 * @param opts - `checkOnly` to parse without running; `timeoutMs` (default 60 s); a test runner.
 */
export async function runGodotScript(exe: string, dir: string, script: string, opts: { checkOnly?: boolean; timeoutMs?: number; exec?: GodotExec } = {}): Promise<GodotRun> {
  if (!/^res:\/\/[\w./ -]+\.gd$/.test(script) || script.split("/").includes("..")) throw new Error("The script must be a res://….gd path inside the project.");
  if (!existsSync(join(dir, "project.godot"))) throw new Error("That folder has no project.godot.");
  const args = ["--path", dir, ...(opts.checkOnly ? ["--check-only"] : []), "-s", script];
  return headless(exe, args, opts.timeoutMs ?? 60_000, opts.exec ?? execGodot);
}

/**
 * Runs GUT or GdUnit4 tests headless and parses assertion failures from the output.
 *
 * Both frameworks may exit with code 0 even when assertions fail, so the exit
 * code alone is never trusted. The runner looks for GUT's `FAILED:` lines and
 * GdUnit4's `[ERROR]` / `[FAIL]` markers, in addition to the usual Godot
 * `SCRIPT ERROR` and `Parse Error` messages.
 *
 * @param exe - The Godot 4 executable.
 * @param dir - The project folder.
 * @param script - `res://` path of the test runner script (GUT's `gut_cmdln.gd`
 *   or a GdUnit4 runner). Anything else, or `..`, is refused.
 * @param opts - `timeoutMs` (default 120 s, tests can be slow); a test exec.
 */
export async function runGodotTests(exe: string, dir: string, script: string, opts: { timeoutMs?: number; exec?: GodotExec } = {}): Promise<GodotRun> {
  if (!/^res:\/\/[\w./ -]+\.gd$/.test(script) || script.split("/").includes("..")) throw new Error("The script must be a res://….gd path inside the project.");
  if (!existsSync(join(dir, "project.godot"))) throw new Error("That folder has no project.godot.");
  const args = ["--path", dir, "-s", script];
  return headless(exe, args, opts.timeoutMs ?? 120_000, opts.exec ?? execGodot);
}

/**
 * Text for the agent: the errors as `res://a.gd:12: message`, else the output's end.
 *
 * @param run - From {@link runGodotScript} or {@link createGodotProject}.
 */
export function formatGodotRun(run: GodotRun): string {
  if (run.timedOut) return `Godot did not finish in time (stopped).\n${run.output.slice(-1500)}`;
  if (run.errors.length) return run.errors.slice(0, 30).map((e) => `${e.file ? `${e.file}${e.line ? `:${e.line}` : ""}: ` : ""}${e.message}`).join("\n");
  return run.ok ? `OK\n${run.output.slice(-1500)}` : `Exit ${run.code}\n${run.output.slice(-1500)}`;
}

/** Where {@link captureGodotFrame} wrote a picture. */
export interface GodotCapture {
  ok: boolean;
  /** Absolute path of the PNG when `ok`. */
  png?: string;
  run: GodotRun;
}

/**
 * A picture of a scene with Godot's Movie Maker mode, with the editor closed. `--headless` has no renderer and
 * gives an empty picture, so this opens a real (briefly visible) window, writes two frames and quits.
 *
 * @param exe - The Godot 4 executable.
 * @param dir - The project folder.
 * @param scene - `res://….tscn` to draw (anything else, or `..`, is refused).
 * @param out - Absolute path of the PNG to write (its folder must exist; a `.png` name).
 * @param opts - `timeoutMs` (default 60 s); a test runner.
 * @returns The PNG path when Godot wrote one; Movie Maker names the frames `name00000000.png`, the last is kept.
 */
export async function captureGodotFrame(exe: string, dir: string, scene: string, out: string, opts: { timeoutMs?: number; exec?: GodotExec } = {}): Promise<GodotCapture> {
  if (!/^res:\/\/[\w./ -]+\.tscn$/.test(scene) || scene.split("/").includes("..")) throw new Error("The scene must be a res://….tscn path inside the project.");
  if (!isAbsolute(out) || !out.endsWith(".png")) throw new Error("The picture must be an absolute .png path.");
  if (!existsSync(join(dir, "project.godot"))) throw new Error("That folder has no project.godot.");
  const exec = opts.exec ?? execGodot;
  const r = await exec(exe, ["--path", dir, "--write-movie", out, "--fixed-fps", "30", "--quit-after", "2", scene], opts.timeoutMs ?? 60_000);
  const errors = parseGodotErrors(r.out);
  const run: GodotRun = { ok: r.code === 0 && !r.timedOut && errors.length === 0, code: r.code, timedOut: r.timedOut, errors, output: r.out.slice(-OUTPUT_TAIL) };
  // Frames are out0000000N.png beside `out`; the last one has the scene settled.
  const base = out.slice(0, -4);
  for (const n of [1, 0]) {
    const frame = `${base}${String(n).padStart(8, "0")}.png`;
    if (existsSync(frame)) return { ok: run.ok, png: frame, run };
  }
  return { ok: false, run };
}
