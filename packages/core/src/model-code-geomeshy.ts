/**
 * GeoMeshy (github.com/LucasLuchetta/GeoMeshy, MIT; Python package `meshcraft`, numpy + pillow) as an optional side app of
 * the model-code tool. Core rule (Roee, 20.12): nothing is installed at app start. The folder, the virtual environment and
 * the pip packages are created only when the agent first asks for engine "geomeshy" and the user has said yes
 * (`askFirst` in model-code-tool.ts); the version is pinned; no GPU is needed (the optional three.js render in a headless
 * browser is not used: KesherAI renders its own sheet). The caller refuses to run it while a game runs.
 */
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

/** The pinned pip requirement. UNVERIFIED version: check it on PyPI before a release and update it here only. */
export const GEOMESHY_PIN = "meshcraft==0.1.0";
/** How long (ms) one Python run may take. */
export const GEOMESHY_RUN_MS = 120_000;
/** How long (ms) the install may take. */
export const GEOMESHY_INSTALL_MS = 600_000;

/** What the tool uses of the side app. */
export interface GeomeshySideApp {
  /** Whether the environment is already installed (a marker file; no process is started). */
  installed(): boolean;
  /** Creates the environment and installs the pinned package; resolves to a message when it failed, nothing when it worked. */
  install(): Promise<string | undefined>;
  /** Runs the model's Python and returns the OBJ it wrote. */
  run(code: string): Promise<{ obj: string } | { error: string }>;
}

/** How a command is run (tests give a fake; the default is `execFile` with a time limit and no shell). */
export type RunCmd = (file: string, args: string[], o: { cwd: string; timeoutMs: number; env?: Record<string, string> }) => Promise<{ code: number; out: string }>;

/** The real runner. */
export const runCmd: RunCmd = (file, args, o) => new Promise((resolve) => {
  execFile(file, args, { cwd: o.cwd, timeout: o.timeoutMs, windowsHide: true, maxBuffer: 4_000_000, env: { ...process.env, ...(o.env ?? {}) } }, (err, stdout, stderr) => {
    const code = err ? (typeof (err as { code?: unknown }).code === "number" ? ((err as { code: number }).code) : 1) : 0;
    resolve({ code, out: `${stdout}\n${stderr}`.trim().slice(-2000) });
  });
});

/**
 * The side app, living in `dir` (kept under the app's data folder, nothing else is touched).
 *
 * @param dir - The side app's folder.
 * @param run - Runs a command (default: the real one).
 */
export function geomeshySideApp(dir: string, run: RunCmd = runCmd): GeomeshySideApp {
  const marker = join(dir, "installed.json");
  const venvPython = join(dir, "venv", process.platform === "win32" ? "Scripts" : "bin", process.platform === "win32" ? "python.exe" : "python");
  let busy: Promise<string | undefined> | undefined;
  const doInstall = async (): Promise<string | undefined> => {
    await mkdir(dir, { recursive: true });
    let base: { file: string; pre: string[] } | undefined;
    for (const c of process.platform === "win32" ? [{ file: "py", pre: ["-3"] }, { file: "python", pre: [] }] : [{ file: "python3", pre: [] }, { file: "python", pre: [] }]) {
      if ((await run(c.file, [...c.pre, "--version"], { cwd: dir, timeoutMs: 15_000 })).code === 0) { base = c; break; }
    }
    if (!base) return "Python 3 was not found on this computer.";
    const venv = await run(base.file, [...base.pre, "-m", "venv", "venv"], { cwd: dir, timeoutMs: GEOMESHY_INSTALL_MS });
    if (venv.code !== 0) return `Could not create the Python environment: ${venv.out}`;
    const pip = await run(venvPython, ["-I", "-m", "pip", "install", "--disable-pip-version-check", "--only-binary", ":all:", GEOMESHY_PIN], { cwd: dir, timeoutMs: GEOMESHY_INSTALL_MS });
    if (pip.code !== 0) { await rm(join(dir, "venv"), { recursive: true, force: true }).catch(() => undefined); return `pip could not install ${GEOMESHY_PIN}: ${pip.out}`; }
    await writeFile(marker, JSON.stringify({ pin: GEOMESHY_PIN, at: new Date().toISOString() }));
    return undefined;
  };
  return {
    installed: () => existsSync(marker) && existsSync(venvPython),
    install: () => (busy ??= doInstall().finally(() => { busy = undefined; })),
    async run(code) {
      const work = join(dir, "work");
      await mkdir(work, { recursive: true });
      const script = join(work, "model.py"), out = join(work, "out.obj");
      await rm(out, { force: true });
      await writeFile(script, code);
      // -I: isolated mode, so nothing in the work folder is imported by accident.
      const r = await run(venvPython, ["-I", script], { cwd: work, timeoutMs: GEOMESHY_RUN_MS, env: { KESHER_OUT_OBJ: out } });
      if (r.code !== 0) return { error: r.out || "the script failed" };
      const obj = await readFile(out, "utf8").catch(() => undefined);
      return obj ? { obj } : { error: "the script did not write the OBJ to KESHER_OUT_OBJ" };
    },
  };
}
