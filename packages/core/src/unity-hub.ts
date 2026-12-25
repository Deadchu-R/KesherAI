import { existsSync, readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, posix, win32 } from "node:path";

/**
 * Unity's fast path without Unity's CLI (docs/RESEARCH_LOG.md "30.11 Unity fast path (Gemini)"): find the editors
 * Unity Hub installed and their project templates on disk, make the argument list that creates a project from a
 * template in one batch run, read compiler lines from a log, and add packages to `Packages/manifest.json` before Unity
 * starts. Pure functions over an injectable file system, so the tests run on fake folders on any OS.
 */

/** The file system calls discovery needs (sync, replaceable in tests). */
export interface HubFs {
  exists(path: string): boolean;
  readdir(path: string): string[];
  readFile(path: string): string;
}

const realFs: HubFs = {
  exists: existsSync,
  readdir: (p) => {
    try {
      return readdirSync(p);
    } catch {
      return [];
    }
  },
  readFile: (p) => readFileSync(p, "utf8"),
};

/** One project template (a `.tgz` Unity unpacks into a new project). */
export interface UnityTemplate {
  /** Its package id, e.g. `com.unity.template.urp-blank`. */
  id: string;
  /** Its version from the file name, when there is one. */
  version?: string;
  /** The `.tgz` file. */
  file: string;
  /** What it makes: URP 3D, 2D (URP), Built-in 3D, or something else. */
  kind: "urp" | "2d" | "3d" | "other";
}

/** One installed Unity editor. */
export interface UnityEditorInstall {
  /** e.g. `6000.6.8f1`. */
  version: string;
  /** The editor program (Unity.exe, Unity.app/Contents/MacOS/Unity, Editor/Unity). */
  exePath: string;
  /** Its templates and the user's own Hub templates. */
  templates: UnityTemplate[];
}

/** Where to look, per operating system. */
export interface HubPlaces {
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  home: string;
}

const pathOf = (platform: NodeJS.Platform) => (platform === "win32" ? win32 : posix);

/** Unity Hub's own settings folder (editors list, secondary install path, downloaded templates). */
export function hubConfigDir({ platform, env, home }: HubPlaces): string {
  const p = pathOf(platform);
  if (platform === "win32") return p.join(env.APPDATA || p.join(home, "AppData", "Roaming"), "UnityHub");
  if (platform === "darwin") return p.join(home, "Library", "Application Support", "UnityHub");
  return p.join(env.XDG_CONFIG_HOME || p.join(home, ".config"), "UnityHub");
}

/**
 * The folders Unity Hub installs editors into: the default one and the user's "secondary install path"
 * (Hub › Preferences › Installs, kept as a JSON string in `secondaryInstallPath.json`).
 */
export function editorRoots(places: HubPlaces, fs: HubFs = realFs): string[] {
  const { platform, env, home } = places;
  const p = pathOf(platform);
  const roots =
    platform === "win32"
      ? [p.join(env.ProgramFiles || "C:\\Program Files", "Unity", "Hub", "Editor")]
      : platform === "darwin"
        ? ["/Applications/Unity/Hub/Editor"]
        : [p.join(home, "Unity", "Hub", "Editor")];
  const file = p.join(hubConfigDir(places), "secondaryInstallPath.json");
  if (fs.exists(file)) {
    try {
      const v = JSON.parse(fs.readFile(file)) as unknown;
      if (typeof v === "string" && v.trim()) roots.push(v.trim());
    } catch {
      // a broken file: only the default folder
    }
  }
  return [...new Set(roots)];
}

/** The editor program inside one version folder of an install root. */
export function editorExe(versionDir: string, platform: NodeJS.Platform): string {
  const p = pathOf(platform);
  if (platform === "win32") return p.join(versionDir, "Editor", "Unity.exe");
  if (platform === "darwin") return p.join(versionDir, "Unity.app", "Contents", "MacOS", "Unity");
  return p.join(versionDir, "Editor", "Unity");
}

/** The editor's own template folder, from its program path. */
export function editorTemplatesDir(exePath: string, platform: NodeJS.Platform): string {
  const p = pathOf(platform);
  // macOS: …/Unity.app/Contents/MacOS/Unity → …/Unity.app/Contents/Resources/PackageManager/ProjectTemplates.
  if (platform === "darwin") return p.join(p.dirname(p.dirname(exePath)), "Resources", "PackageManager", "ProjectTemplates");
  return p.join(p.dirname(exePath), "Data", "Resources", "PackageManager", "ProjectTemplates");
}

/** Reads a version like `6000.6.8f1` from a path to an editor program (the folder above Editor/ or Unity.app). */
export function versionFromExe(exePath: string, platform: NodeJS.Platform): string | undefined {
  const parts = exePath.split(platform === "win32" ? /[\\/]/ : /\//);
  return parts.find((x) => /^\d{4}\.\d+\.\d+[abfp]\d+/.test(x));
}

/**
 * Editors the user added to Hub by hand ("Locate"), from `editors-v2.json` (`{data: [{version, location: [exe]}]}`)
 * or the older `editors.json` (`{"<version>": {location: exe}}`).
 */
export function manualEditors(places: HubPlaces, fs: HubFs = realFs): Array<{ version: string; exePath: string }> {
  const out: Array<{ version: string; exePath: string }> = [];
  for (const name of ["editors-v2.json", "editors.json"]) {
    const file = pathOf(places.platform).join(hubConfigDir(places), name);
    if (!fs.exists(file)) continue;
    let data: unknown;
    try {
      data = JSON.parse(fs.readFile(file));
    } catch {
      continue;
    }
    const rows: unknown[] = Array.isArray((data as { data?: unknown })?.data) ? ((data as { data: unknown[] }).data) : data && typeof data === "object" ? Object.values(data) : [];
    for (const row of rows) {
      if (!row || typeof row !== "object") continue;
      const r = row as { version?: unknown; location?: unknown };
      const locs = (Array.isArray(r.location) ? r.location : [r.location]).filter((x): x is string => typeof x === "string" && x.length > 0);
      for (const exe of locs) {
        const version = typeof r.version === "string" ? r.version : versionFromExe(exe, places.platform);
        if (version && /^[\w.]{3,30}$/.test(version)) out.push({ version, exePath: exe });
      }
    }
  }
  return out;
}

/** The kind of project a template id makes. */
export function templateKind(id: string): UnityTemplate["kind"] {
  if (/\.(2d-urp|universal-2d|urp-2d)/.test(id) || /\.2d($|[-.])/.test(id)) return "2d";
  if (/\.(urp|universal)/.test(id)) return "urp";
  if (/\.3d($|[-.])/.test(id)) return "3d";
  return "other";
}

/** The templates (`com.unity.template.*.tgz`) in a folder. */
export function templatesIn(dir: string, platform: NodeJS.Platform, fs: HubFs = realFs): UnityTemplate[] {
  const p = pathOf(platform);
  const out: UnityTemplate[] = [];
  for (const f of fs.readdir(dir)) {
    const m = /^(com\.unity\.template\.[a-z0-9.-]+?)(?:-(\d+\.\d+\.\d+[\w.-]*))?\.tgz$/i.exec(f);
    if (!m) continue;
    out.push({ id: m[1]!, ...(m[2] ? { version: m[2] } : {}), file: p.join(dir, f), kind: templateKind(m[1]!) });
  }
  return out;
}

/**
 * Every Unity editor Hub installed (or the user located), newest first, with its templates.
 *
 * @param places - The OS, environment and home folder (default this computer's).
 * @param fs - The file system (tests pass a fake one).
 */
export function findUnityEditors(places: HubPlaces = { platform: process.platform, env: process.env, home: homedir() }, fs: HubFs = realFs): UnityEditorInstall[] {
  const { platform } = places;
  const p = pathOf(platform);
  const found = new Map<string, string>();
  for (const root of editorRoots(places, fs))
    for (const v of fs.readdir(root)) {
      const exe = editorExe(p.join(root, v), platform);
      if (/^\d{4}\.\d+\.\d+/.test(v) && fs.exists(exe) && !found.has(v)) found.set(v, exe);
    }
  for (const m of manualEditors(places, fs)) if (!found.has(m.version) && fs.exists(m.exePath)) found.set(m.version, m.exePath);
  const own = templatesIn(p.join(hubConfigDir(places), "Templates"), platform, fs);
  return [...found]
    .map(([version, exePath]) => ({ version, exePath, templates: [...templatesIn(editorTemplatesDir(exePath, platform), platform, fs), ...own] }))
    .sort((a, b) => compareVersions(b.version, a.version));
}

let editorFinder: (() => Promise<UnityEditorInstall[] | undefined>) | undefined;

/**
 * Lets kesherd do the looking ({@link import("./kesherd-engines.js").unityEditorsInKesherd}).
 *
 * @param finder - Answers undefined when the app must look.
 */
export function setUnityFinder(finder: typeof editorFinder): void {
  editorFinder = finder;
}

/** {@link findUnityEditors} on this computer: the injected finder's answer, else the app's own look. */
export async function lookUpUnityEditors(): Promise<UnityEditorInstall[]> {
  return (await editorFinder?.()) ?? findUnityEditors();
}

/** Compares Unity versions (`6000.6.8f1` > `6000.0.47f1` > `2022.3.10f1`). */
export function compareVersions(a: string, b: string): number {
  const parts = (v: string) => v.split(/[.abfp]/).map((x) => Number.parseInt(x, 10) || 0);
  const pa = parts(a);
  const pb = parts(b);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
  return 0;
}

/**
 * The template to use: an exact id, or the best for a kind (URP 3D prefers `urp-blank`, the empty one, so no
 * sample content has to be deleted; 2D prefers the URP 2D one), newest version first.
 *
 * @param templates - What the editor has.
 * @param want - `urp` (default), `2d`, `3d` or a full template id.
 */
export function pickTemplate(templates: UnityTemplate[], want = "urp"): UnityTemplate | undefined {
  const newest = (list: UnityTemplate[]) => [...list].sort((a, b) => compareVersions(b.version ?? "0", a.version ?? "0"))[0];
  if (/^com\.unity\.template\./.test(want)) return newest(templates.filter((t) => t.id === want));
  const kind = want === "2d" || want === "3d" ? want : "urp";
  const preferred = kind === "urp" ? /urp-blank/ : kind === "2d" ? /2d-urp|universal-2d/ : /\.3d$/;
  return newest(templates.filter((t) => t.kind === kind && preferred.test(t.id))) ?? newest(templates.filter((t) => t.kind === kind));
}

/**
 * A path as one process argument: no trailing slash or backslash (on Windows a backslash before the closing quote
 * Node adds around a path with spaces escapes that quote, and Unity then reads the next arguments as part of the path).
 */
export function argPath(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, "");
  // Keep a drive root or "/" as it is.
  return /^[A-Za-z]:$/.test(trimmed) ? `${trimmed}\\` : trimmed || path;
}

/**
 * The arguments that make a new project from a template in one batch run, with no window (an argument list for
 * `spawn`, never a shell string).
 *
 * @param dir - The new project's folder (absolute; must not exist yet).
 * @param template - The template's `.tgz`.
 */
export function createProjectArgs(dir: string, template: string): string[] {
  const d = argPath(dir);
  const p = /^[A-Za-z]:|\\/.test(d) ? win32 : posix;
  return ["-batchmode", "-nographics", "-quit", "-createProject", d, "-cloneFromTemplate", argPath(template), "-logFile", p.join(d, "Logs", "init.log")];
}

/**
 * The arguments of the warm batch editor KesherAI keeps per project (no `-nographics`: it renders screenshots on the
 * GPU; no `-quit`: it stays open and takes commands through the KesherLink bridge).
 *
 * @param project - The project folder.
 * @param port - KesherAI's loopback port the bridge connects to.
 * @param token - This session's token (the bridge sends it first).
 */
export function warmEditorArgs(project: string, port: number, token: string): string[] {
  const d = argPath(project);
  const p = /^[A-Za-z]:|\\/.test(d) ? win32 : posix;
  return ["-batchmode", "-projectPath", d, "-logFile", p.join(d, "Logs", "kesher-warm.log"), `--kesher-port=${port}`, `--kesher-token=${token}`];
}

/** One line of the C# compiler. */
export interface CompilerMessage {
  file: string;
  line: number;
  column: number;
  severity: "error" | "warning";
  code: string;
  message: string;
}

/**
 * The compiler's errors and warnings in a log (`Assets/X.cs(12,5): error CS1002: ; expected`), each once, errors first.
 *
 * @param log - An Editor or batch log.
 * @param max - The most to return (default 20).
 */
export function parseCompilerMessages(log: string, max = 20): CompilerMessage[] {
  const re = /^(.+?)\((\d+),(\d+)\):\s+(error|warning)\s+(CS\d+):\s+(.+)$/;
  const seen = new Set<string>();
  const out: CompilerMessage[] = [];
  for (const raw of log.split(/\r?\n/)) {
    const m = re.exec(raw.trim());
    if (!m) continue;
    const key = `${m[1]}|${m[2]}|${m[3]}|${m[5]}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ file: m[1]!.replace(/\\/g, "/"), line: Number(m[2]), column: Number(m[3]), severity: m[4] as "error" | "warning", code: m[5]!, message: m[6]!.slice(0, 400) });
  }
  return out.sort((a, b) => (a.severity === b.severity ? 0 : a.severity === "error" ? -1 : 1)).slice(0, max);
}

/** The version of Unity a project was last opened with (`ProjectSettings/ProjectVersion.txt`), if any. */
export function projectEditorVersion(project: string, fs: HubFs = realFs): string | undefined {
  const file = join(project, "ProjectSettings", "ProjectVersion.txt");
  if (!fs.exists(file)) return undefined;
  return /m_EditorVersion:\s*(\S+)/.exec(fs.readFile(file))?.[1];
}

/** A package id with an optional version (`com.unity.cinemachine`, `com.unity.cinemachine@3.1.2`), checked. */
export function parsePackageRef(ref: string): { id: string; version?: string } | undefined {
  const m = /^([a-z0-9][a-z0-9-]*(?:\.[a-z0-9-]+){1,6})(?:@([\w.+-]{1,40}))?$/.exec(ref.trim());
  return m ? { id: m[1]!, ...(m[2] ? { version: m[2] } : {}) } : undefined;
}

/**
 * Adds packages to a `Packages/manifest.json` text before Unity opens the project (Unity resolves them once at
 * startup, with no domain reload while working). A package already there keeps its version unless one is given.
 *
 * @param manifest - The file's text.
 * @param packages - Package id → version (`""` = keep or let Unity choose: Unity needs a version, so `""` for a new
 *   package is refused).
 * @returns The new text, two-space indented like Unity writes it.
 * @throws Error when the text is not a manifest or a new package has no version.
 */
export function addToManifest(manifest: string, packages: Record<string, string>): string {
  const data = JSON.parse(manifest) as { dependencies?: Record<string, string> };
  if (!data || typeof data !== "object") throw new Error("Packages/manifest.json is not a manifest.");
  const deps = (data.dependencies ??= {});
  for (const [id, version] of Object.entries(packages)) {
    if (version) deps[id] = version;
    else if (!(id in deps)) throw new Error(`Give a version for ${id} (e.g. ${id}@1.0.0), or add it while Unity is open.`);
  }
  return `${JSON.stringify(data, null, 2)}\n`;
}

/** The project's name from its folder, for messages. */
export const projectName = (dir: string) => basename(argPath(dir));
