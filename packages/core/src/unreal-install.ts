import { spawn, execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { homedir } from "node:os";
import { heavyGate, waitingFor } from "./heavy-gate.js";
import { isConvertedCopy, majorMinor, pluginAtLeast, splitPluginVersion, unrealSupport } from "./engine-support.js";
import { writeConvertedMarker, type ConvertedMarker } from "./engine-conversion.js";

/**
 * Puts the KesherAI Bridge plugin into an Unreal project — also a
 * Blueprint-only one, with no C++ of its own.
 *
 * Unreal can load a plugin that already has its compiled files
 * (`Binaries/`) in any project of the same engine version. So KesherAI
 * builds the plugin once per engine version with the engine's own tool
 * (`RunUAT BuildPlugin`, which needs Visual Studio's C++ tools but not a C++
 * project), keeps the result, and copies it into the project's `Plugins`
 * folder without its source, so Unreal never asks to rebuild it.
 *
 * Windows only for now (where the Epic Games Launcher installs engines).
 */

/** An installed engine. */
export interface UnrealEngine {
  /** e.g. `5.4`, or the build id of a source build. */
  version: string;
  /** Its folder (the one that contains `Engine/`). */
  path: string;
  /** "launcher" or "source". */
  kind: "launcher" | "source";
}

/** The current install, shown on the Unreal page. */
export interface InstallJob {
  state: "building" | "waiting" | "copying" | "done" | "failed";
  project: string;
  engine: string;
  log: string[];
  message?: string;
  /** The compiler's own errors when the plugin did not build (for "Convert with AI"). */
  errors?: string[];
  /** True when the failure was the plugin's build (not the copy into the project): the same engine would fail again. */
  buildFailed?: boolean;
}

/** One project in "Install in all projects". */
export interface BatchItem {
  name: string;
  path: string;
  /** Its engine version (EngineAssociation). */
  engine?: string;
  state: "queued" | "installing" | "done" | "skipped" | "unsupported" | "failed";
  message?: string;
  /** The compiler's errors, when it failed to build ("Convert with AI" sends them). */
  errors?: string[];
  /** Unreal 5.8+: the engine's own MCP server can be connected too. */
  mcp?: boolean;
}

/** "Install in all projects": every Unreal project, one after another. */
export interface BatchJob {
  running: boolean;
  items: BatchItem[];
}

/** What {@link prepareBuildFolder} needs from the file system (replaced in tests). */
export interface BuildFolderDeps {
  /** Deletes a folder tree (rejects when a file in it is locked). */
  remove: (path: string) => Promise<void>;
  exists: (path: string) => boolean;
  sleep: (ms: number) => Promise<void>;
}

const realBuildFolderDeps: BuildFolderDeps = {
  remove: (path) => rm(path, { recursive: true, force: true }),
  exists: existsSync,
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
};

/**
 * Clears the folder a plugin build is about to write to. After a failed build a dotnet/UBT process can still hold a
 * file in it (`EPERM … HostProjectModuleRules.dll`), so deleting is tried a few times with a short wait; if it stays
 * locked, the build goes into a fresh sibling folder (`<name>-b2`, `-b3`, …) instead of failing at once.
 *
 * @param root - The engine-and-plugin-version folder, e.g. `…/_built/5.4-0.1.28` (the plugin is built inside it).
 * @param tries - How many times to try deleting it (default 5).
 * @param waitMs - The wait between two tries in ms (default 2000).
 * @param deps - File system access (replaced in tests).
 * @returns The root to build into: the given one, or the first free sibling.
 * @throws Error when no sibling could be cleared either.
 */
export async function prepareBuildFolder(
  root: string,
  tries = 5,
  waitMs = 2000,
  deps: BuildFolderDeps = realBuildFolderDeps,
): Promise<string> {
  const clear = async (path: string): Promise<boolean> => {
    for (let i = 0; i < tries; i++) {
      try {
        await deps.remove(path);
        return true;
      } catch {
        if (i < tries - 1) await deps.sleep(waitMs);
      }
    }
    return false;
  };
  if (await clear(root)) return root;
  for (let n = 2; n <= 9; n++) {
    const sibling = `${root}-b${n}`;
    // A leftover sibling from an earlier locked build is cleared the same way; a clean name needs nothing.
    if (!deps.exists(sibling) || (await clear(sibling))) return sibling;
  }
  throw new Error(`The build folder is locked by another process (${root}). Close Unreal and any running build tools, then try again.`);
}

/**
 * Runs the queued items of "Install in all projects" one after another. A plugin BUILD that failed for an engine
 * version is remembered for the batch, so the other projects on that engine show the same message once, without
 * building again (and without the same compile errors being produced again and again).
 *
 * @param items - The batch's items; "queued" ones are run and updated in place.
 * @param installOne - Installs one project and resolves with its finished job (undefined: none).
 */
export async function runBatchItems(
  items: BatchItem[],
  installOne: (path: string) => Promise<InstallJob | undefined>,
): Promise<void> {
  /** Engine version -> the first error of its failed build. */
  const failedBuilds = new Map<string, string>();
  for (const item of items) {
    if (item.state !== "queued") continue;
    const known = item.engine ? failedBuilds.get(item.engine) : undefined;
    if (known !== undefined) {
      item.state = "failed";
      item.message = `Build failed for ${item.engine}: ${known}`;
      continue;
    }
    item.state = "installing";
    try {
      const job = await installOne(item.path);
      item.state = job?.state === "done" ? "done" : "failed";
      if (job?.message) item.message = job.message.split("\n")[0];
      if (job?.errors?.length) item.errors = job.errors;
      if (job?.buildFailed) failedBuilds.set(job.engine, job.errors?.[0] ?? job.message?.split("\n")[0] ?? "unknown error");
    } catch (err) {
      item.state = (err as { unsupported?: unknown }).unsupported ? "unsupported" : "failed";
      item.message = (err as Error).message;
    }
  }
}

/**
 * Whether a project needs the plugin: not when it already has the current version, and never a project whose engine
 * the plugin does not support (those get "Convert with AI").
 *
 * @param p - The project, with the plugin version in it (null: none).
 * @param latest - The plugin's current version.
 * @returns The item's first state.
 */
export function batchStateOf(p: { engine?: string; plugin: string | null }, latest: string): BatchItem["state"] {
  // A converted copy (0.1.33-ue4.27) is current when its base version is: it is never replaced by the UE5 plugin.
  if (p.plugin === latest || (isConvertedCopy(p.plugin ?? undefined) && pluginAtLeast(p.plugin ?? undefined, latest))) return "skipped";
  if (!unrealSupport(p.engine).supported) return "unsupported";
  return "queued";
}

/**
 * Engines installed by the Epic Games Launcher, from its list
 * (`%ProgramData%\Epic\UnrealEngineLauncher\LauncherInstalled.dat`).
 *
 * @param text - That file's text.
 * @returns The engines in it (UE_5.x only), newest first.
 */
export function launcherEngines(text: string): UnrealEngine[] {
  try {
    const j = JSON.parse(text) as {
      InstallationList?: Array<{ InstallLocation?: string; AppName?: string }>;
    };
    return (j.InstallationList ?? [])
      .map((e) => ({
        m: /^UE_(\d+\.\d+)$/.exec(e.AppName ?? ""),
        path: e.InstallLocation ?? "",
      }))
      .filter(
        (e): e is { m: RegExpExecArray; path: string } => !!e.m && !!e.path,
      )
      .map((e) => ({
        version: e.m[1]!,
        path: e.path,
        kind: "launcher" as const,
      }))
      .sort((a, b) =>
        b.version.localeCompare(a.version, undefined, { numeric: true }),
      );
  } catch {
    return [];
  }
}

/** Engines built from source, registered under HKCU\Software\Epic Games\Unreal Engine\Builds. */
async function sourceEngines(): Promise<UnrealEngine[]> {
  const out = await new Promise<string>((res) =>
    execFile(
      "reg",
      ["query", "HKCU\\Software\\Epic Games\\Unreal Engine\\Builds"],
      { windowsHide: true },
      (_e, o) => res(o ?? ""),
    ),
  );
  return out
    .split(/\r?\n/)
    .map((l) => /^\s+(\S+)\s+REG_SZ\s+(.+)$/.exec(l))
    .filter((m): m is RegExpExecArray => !!m)
    .map((m) => ({
      version: m[1]!,
      path: m[2]!.trim(),
      kind: "source" as const,
    }));
}

/**
 * Engines from the Epic Games Launcher's per-app manifests
 * (`%ProgramData%\Epic\EpicGamesLauncher\Data\Manifests\*.item`). The
 * launcher keeps these even when LauncherInstalled.dat is empty (seen on a
 * PC where UE 5.6 was installed and the list file held no entries).
 *
 * @param texts - The .item files' text.
 */
export function manifestEngines(texts: string[]): UnrealEngine[] {
  const out: UnrealEngine[] = [];
  for (const text of texts) {
    try {
      const j = JSON.parse(text) as {
        AppName?: string;
        InstallLocation?: string;
      };
      const m = /^UE_(\d+\.\d+)$/.exec(j.AppName ?? "");
      if (m && j.InstallLocation)
        out.push({ version: m[1]!, path: j.InstallLocation, kind: "launcher" });
    } catch {
      // not a manifest
    }
  }
  return out;
}

/** Launcher engines registered under HKLM\SOFTWARE\EpicGames\Unreal Engine\<version> (InstalledDirectory). */
async function registeredEngines(): Promise<UnrealEngine[]> {
  const out = await new Promise<string>((res) =>
    execFile(
      "reg",
      [
        "query",
        "HKLM\\SOFTWARE\\EpicGames\\Unreal Engine",
        "/s",
        "/v",
        "InstalledDirectory",
      ],
      { windowsHide: true },
      (_e, o) => res(o ?? ""),
    ),
  );
  const found: UnrealEngine[] = [];
  let version = "";
  for (const line of out.split(/\r?\n/)) {
    const key = /\\Unreal Engine\\(\d+\.\d+)\s*$/i.exec(line);
    if (key) version = key[1]!;
    const dir = /^\s+InstalledDirectory\s+REG_SZ\s+(.+)$/.exec(line);
    if (dir && version)
      found.push({ version, path: dir[1]!.trim(), kind: "launcher" });
  }
  return found;
}

/**
 * Install folders the Epic Games Launcher wrote in its own log
 * (`DestinationPath='E:\\EpicGames\\UE_5.8'`). The 2026 launcher keeps no
 * install list KesherAI can read, but logs every install and verify.
 *
 * @param text - The launcher logs' text.
 */
export function loggedEngines(text: string): UnrealEngine[] {
  const out = new Map<string, UnrealEngine>();
  for (const m of text.matchAll(
    /DestinationPath[=:]\s*'?([A-Za-z]:\\[^'\r\n]*?UE_(\d+\.\d+)[^'\r\n]*?)'?\s*$/gm,
  )) {
    const path = m[1]!.trim();
    out.set(path.toLowerCase(), { version: m[2]!, path, kind: "launcher" });
  }
  return [...out.values()];
}

/** Folders the user pointed to (an engine folder like D:\\UE_5.8, or a folder that holds UE_x.y folders). */
const extraEngineFolders = new Set<string>();
/** Adds folders to look in for engines (Settings or unreal_status's engine_folder). */
export function addEngineFolders(folders: Iterable<string>): void {
  for (const f of folders) if (f && f.trim()) extraEngineFolders.add(f.trim());
  enginesCache = undefined;
}

let enginesCache: { at: number; list: Promise<UnrealEngine[]> } | undefined;

/**
 * @returns Every engine found on this computer (newest first, each folder once). Looked up at most once a
 *   minute: it reads the launcher's logs and lists several drives, and the Unreal tools ask on every call.
 */
export function findEngines(): Promise<UnrealEngine[]> {
  if (!enginesCache || Date.now() - enginesCache.at > 60_000) {
    enginesCache = { at: Date.now(), list: findElsewhere() };
    enginesCache.list.catch(() => (enginesCache = undefined));
  }
  return enginesCache.list;
}

let engineFinder: (() => Promise<UnrealEngine[] | undefined>) | undefined;

/**
 * Lets kesherd do the looking ({@link import("./kesherd-engines.js").unrealEnginesInKesherd}). It does not know the
 * folders the user pointed to, so with any the app looks itself.
 *
 * @param finder - Answers undefined when the app must look.
 */
export function setEngineFinder(finder: typeof engineFinder): void {
  engineFinder = finder;
  enginesCache = undefined;
}

async function findElsewhere(): Promise<UnrealEngine[]> {
  return (extraEngineFolders.size ? undefined : await engineFinder?.()) ?? lookForEngines();
}

/** Forgets the engines found (after the user names a folder). */
export function forgetEngines(): void {
  enginesCache = undefined;
}

async function lookForEngines(): Promise<UnrealEngine[]> {
  if (process.platform !== "win32") return [];
  const data = process.env.ProgramData ?? "C:\\ProgramData";
  const list = join(
    data,
    "Epic",
    "UnrealEngineLauncher",
    "LauncherInstalled.dat",
  );
  const launcher = launcherEngines(
    await readFile(list, "utf8").catch(() => ""),
  );
  const manDir = join(data, "Epic", "EpicGamesLauncher", "Data", "Manifests");
  const items = (await readdir(manDir).catch(() => [] as string[])).filter(
    (f) => f.endsWith(".item"),
  );
  const manifests = manifestEngines(
    await Promise.all(
      items.map((f) => readFile(join(manDir, f), "utf8").catch(() => "")),
    ),
  );
  const logDir = join(
    process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local"),
    "EpicGamesLauncher",
    "Saved",
    "Logs",
  );
  const logs = (await readdir(logDir).catch(() => [] as string[])).filter((f) =>
    /^EpicGamesLauncher.*\.log$/i.test(f),
  );
  const logged = loggedEngines(
    (
      await Promise.all(
        logs.map((f) => readFile(join(logDir, f), "utf8").catch(() => "")),
      )
    ).join("\n"),
  );
  // Common folders on every drive (the new launcher keeps no list KesherAI can read), and the user's own folders.
  const parents = new Set<string>([
    join(process.env.ProgramFiles ?? "C:\\Program Files", "Epic Games"),
    ...extraEngineFolders,
  ]);
  for (const d of "CDEFGH")
    for (const sub of [
      "Epic Games",
      "EpicGames",
      "Program Files\\Epic Games",
      "UnrealEngine",
      "Unreal Engine",
      "Epic",
    ])
      parents.add(`${d}:\\${sub}`);
  for (const sub of [
    "UnrealEngine",
    "Unreal Engine",
    "Epic Games",
    join("source", "repos"),
  ])
    parents.add(join(homedir(), sub));
  const folders: UnrealEngine[] = [];
  for (const parent of parents) {
    // A folder that is itself an engine (e.g. D:\UE_5.8 given by the user).
    const own = /UE_(\d+\.\d+)$/i.exec(parent);
    if (own) folders.push({ version: own[1]!, path: parent, kind: "launcher" });
    for (const f of await readdir(parent).catch(() => [] as string[])) {
      const m = /^UE_(\d+\.\d+)$/i.exec(f);
      if (!m) continue;
      // The launcher sometimes nests it: E:\EpicGames\UE_5.6\UE_5.6.
      const nested = join(parent, f, f);
      folders.push({
        version: m[1]!,
        path: existsSync(join(nested, "Engine")) ? nested : join(parent, f),
        kind: "launcher",
      });
    }
  }
  const seen = new Set<string>();
  return [
    ...launcher,
    ...manifests,
    ...logged,
    ...(await registeredEngines().catch(() => [])),
    ...folders,
    ...(await sourceEngines().catch(() => [])),
  ]
    .filter((e) =>
      existsSync(join(e.path, "Engine", "Build", "BatchFiles", "RunUAT.bat")),
    )
    .filter((e) => {
      const k = resolve(e.path).toLowerCase();
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    })
    .sort((a, b) =>
      b.version.localeCompare(a.version, undefined, { numeric: true }),
    );
}

/**
 * Finds the project file in a folder and the engine it wants.
 *
 * @param folder - The project folder (or the .uproject file).
 * @returns Its .uproject path and `EngineAssociation` ("5.4", or a source build id).
 * @throws Error when the folder has no .uproject.
 */
export async function readProject(
  folder: string,
): Promise<{ file: string; dir: string; engine: string }> {
  const file = folder.toLowerCase().endsWith(".uproject")
    ? folder
    : (await readdir(folder).catch(() => [] as string[]))
        .filter((f) => f.toLowerCase().endsWith(".uproject"))
        .map((f) => join(folder, f))[0];
  if (!file || !existsSync(file))
    throw new Error("No Unreal project (.uproject) in that folder.");
  const j = JSON.parse(
    (await readFile(file, "utf8")).replace(/^\uFEFF/, ""),
  ) as { EngineAssociation?: string };
  return {
    file,
    dir: dirname(file),
    engine: String(j.EngineAssociation ?? ""),
  };
}

/**
 * The editor program of an installed engine: `UnrealEditor` on Unreal 5, `UE4Editor` on Unreal 4 (2026-11-23: opening a
 * 4.27 project failed with "the editor was not found" because only the UE5 name was tried).
 * @param enginePath - The engine's root folder.
 * @param cmd - The command-line build (`-Cmd`) instead of the editor window.
 * @returns The full path; the UE5 name when neither file exists (so the caller's "not found" message stays accurate).
 */
export function editorExe(enginePath: string, cmd = false): string {
  const win = process.platform === "win32";
  const dir = join(enginePath, "Engine", "Binaries", win ? "Win64" : process.platform === "darwin" ? "Mac" : "Linux");
  const names = (cmd ? ["UnrealEditor-Cmd", "UE4Editor-Cmd"] : ["UnrealEditor", "UE4Editor"]).map((n) => join(dir, win ? `${n}.exe` : n));
  return names.find((f) => existsSync(f)) ?? names[0]!;
}

/** @returns Where the plugin's source is: bundled with the app, or in the repository. */
export function bridgeSource(): string | undefined {
  const resources = (process as { resourcesPath?: string }).resourcesPath;
  const here = dirname(fileURLToPath(import.meta.url));
  return [
    resources && join(resources, "unreal-plugin", "KesherAIBridge"),
    resolve(here, "../../../integrations/unreal/KesherAIBridge"),
  ].find(
    (p): p is string => !!p && existsSync(join(p, "KesherAIBridge.uplugin")),
  );
}

/** Builds and installs the plugin; one at a time. */
export class BridgeInstaller {
  private job?: InstallJob;
  /** The running install's work (awaited by {@link installAll}). */
  private running?: Promise<void>;
  private batch?: BatchJob;

  /** @param dir - Where built plugins are kept, one folder per engine version. */
  constructor(private readonly dir: string) {}

  /** @returns The current or last install. */
  status(): InstallJob | undefined {
    return this.job && { ...this.job, log: this.job.log.slice(-40) };
  }

  /**
   * Installs the plugin into a project: builds it for the project's engine
   * the first time, then copies it in (Binaries only, no source).
   *
   * @param folder - The project folder.
   * @param copy - An AI-converted copy to install instead of the bundled plugin (it is built for the project's engine
   *   whatever its version; the user pressed "Install this copy"): the folder with its `.uplugin`, a tag for its build
   *   folder, and the marker written beside the installed files so it can be reverted.
   * @returns When the job has started (it runs on; follow {@link status}).
   * @throws Error when another install runs, the project or its engine is not found, or the plugin source is missing.
   */
  async install(folder: string, copy?: { source: string; tag: string; marker: ConvertedMarker }): Promise<void> {
    if (
      this.job &&
      (this.job.state === "building" || this.job.state === "copying" || this.job.state === "waiting")
    )
      throw new Error("An install is already running.");
    if (process.platform !== "win32")
      throw new Error(
        "Installing from KesherAI works on Windows for now. On other systems, unzip the plugin into the project's Plugins folder (docs/UNREAL.md).",
      );
    const project = await readProject(folder);
    if (!copy && !unrealSupport(project.engine).supported)
      throw Object.assign(
        new Error(`Unreal ${project.engine} is older than the plugin supports (5.1 and newer). KesherAI can convert a copy of the plugin with AI.`),
        { unsupported: { engine: "unreal", version: project.engine } },
      );
    // The plugin converted for this very engine (VersionName "0.1.33-ue4.27") is never replaced by the bundled UE5 plugin.
    if (!copy) {
      const installed = await readFile(join(project.dir, "Plugins", "KesherAIBridge", "KesherAIBridge.uplugin"), "utf8").then((t) => (JSON.parse(t.replace(/^\uFEFF/, "")) as { VersionName?: string }).VersionName, () => undefined);
      const forEngine = splitPluginVersion(installed).convertedFor;
      if (forEngine && forEngine === (majorMinor(project.engine) ?? []).join("."))
        throw new Error(`This project has the KesherAI plugin converted for Unreal ${forEngine} (${installed}); the bundled plugin is for Unreal 5.1+ and is not installed over it.`);
    }
    const engines = await findEngines();
    const engine =
      engines.find((e) => e.version === project.engine) ??
      (project.engine ? undefined : engines[0]);
    if (!engine)
      throw new Error(
        `Unreal ${project.engine || "(any)"} was not found on this computer. Installed: ${engines.map((e) => e.version).join(", ") || "none"}.`,
      );
    const source = copy?.source ?? bridgeSource();
    if (!source)
      throw new Error(
        "The plugin's files are missing from this copy of KesherAI.",
      );
    const job: InstallJob = {
      state: "building",
      project: project.dir,
      engine: engine.version,
      log: [],
    };
    this.job = job;
    // A build and a copy are heavy: one at a time with the other heavy jobs; the install page's log says what it waits for.
    const ahead = heavyGate.runningLabel();
    if (ahead) job.log.push(waitingFor(ahead, false));
    this.running = heavyGate.run({ en: `installing the Unreal plugin (${engine.version})`, he: `התקנת תוסף Unreal (${engine.version})` }, () => this.run(job, engine, source, project.dir, copy)).catch((err: Error) => {
      job.state = "failed";
      job.message = err.message;
      this.beforeCopy = undefined;
      this.afterCopy = undefined;
    });
  }

  /** @returns "Install in all projects" now or last (null: never started). */
  batchStatus(): BatchJob | null {
    return this.batch ? { running: this.batch.running, items: this.batch.items.map((i) => ({ ...i })) } : null;
  }

  /**
   * Installs the plugin into every project given, one after another (a build per engine version, kept for the next
   * project of that version). Projects already on the current version are skipped; those on an engine the plugin
   * does not support are marked for "Convert with AI". Unreal 5.8+ projects are marked for the MCP offer.
   *
   * @param projects - The Unreal projects found on this computer, each with the plugin version in it.
   * @param latest - The plugin's current version.
   * @returns The batch (it runs on; follow {@link batchStatus}).
   * @throws Error when an install or a batch is already running.
   */
  installAll(projects: Array<{ name: string; path: string; engine?: string; plugin: string | null; open?: boolean }>, latest: string): BatchJob {
    if (this.batch?.running || this.job?.state === "building" || this.job?.state === "copying" || this.job?.state === "waiting")
      throw new Error("An install is already running.");
    const items: BatchItem[] = projects.map((p) => {
      const state = p.open && p.plugin !== latest ? "skipped" : batchStateOf(p, latest);
      return {
        name: p.name,
        path: p.path,
        ...(p.engine ? { engine: p.engine } : {}),
        state,
        ...(state === "skipped" ? { message: p.plugin === latest || isConvertedCopy(p.plugin ?? undefined) ? `Already ${p.plugin ?? latest}` : "Open in Unreal: close it, or use Update automatically" } : {}),
        ...(state === "unsupported" ? { message: `Unreal ${p.engine} is older than 5.1` } : {}),
        ...(unrealSupport(p.engine).full ? { mcp: true } : {}),
      };
    });
    const batch: BatchJob = { running: true, items };
    this.batch = batch;
    void runBatchItems(items, async (path) => {
      await this.install(path);
      await this.running;
      return this.job;
    }).finally(() => {
      batch.running = false;
    });
    return batch;
  }

  private async run(
    job: InstallJob,
    engine: UnrealEngine,
    source: string,
    projectDir: string,
    copy?: { tag: string; marker: ConvertedMarker },
  ): Promise<void> {
    const version = JSON.parse(
      await readFile(join(source, "KesherAIBridge.uplugin"), "utf8"),
    ) as { VersionName?: string };
    // An AI-converted copy builds in a folder of its own, so it never replaces (or is replaced by) the plugin's own build.
    const root = join(this.dir, `${engine.version.replace(/[^\w.-]/g, "_")}-${version.VersionName ?? "0"}${copy ? `-ai-${copy.tag.replace(/[^\w.-]/g, "_")}` : ""}`);
    // A build kept earlier is used as it is; a fallback sibling (`-b2`…) from a locked folder counts too.
    let built = [root, ...[2, 3, 4, 5, 6, 7, 8, 9].map((n) => `${root}-b${n}`)]
      .map((r) => join(r, "KesherAIBridge"))
      .find((b) => existsSync(join(b, "Binaries")));
    if (!built) {
      built = join(await prepareBuildFolder(root), "KesherAIBridge");
      await mkdir(dirname(built), { recursive: true });
      const uat = join(
        engine.path,
        "Engine",
        "Build",
        "BatchFiles",
        "RunUAT.bat",
      );
      const code = await new Promise<number>((res) => {
        const child = spawn(
          "cmd.exe",
          [
            "/d",
            "/s",
            "/c",
            // The whole line in one more pair of quotes: "cmd /s /c" removes the first and the last quote, and
            // without the outer pair it took them from the paths and failed ("cannot find the path specified").
            `""${uat}" BuildPlugin -Plugin="${join(source, "KesherAIBridge.uplugin")}" -Package="${built}" -TargetPlatforms=Win64"`,
          ],
          { windowsHide: true, windowsVerbatimArguments: true },
        );
        const add = (d: Buffer) => {
          for (const line of d.toString().split(/\r?\n/))
            if (line.trim()) job.log.push(line.slice(0, 300));
          if (job.log.length > 400) job.log.splice(0, job.log.length - 400);
        };
        child.stdout.on("data", add);
        child.stderr.on("data", add);
        child.on("error", () => res(-1));
        child.on("exit", (c) => res(c ?? -1));
      });
      if (code !== 0 || !existsSync(join(built, "Binaries"))) {
        const text = job.log.join("\n");
        // The compiler's own errors first (the log shown is only its end); "Visual Studio" alone is in every log.
        const errors = [...new Set(text.split("\n").filter((l) => /\berror [A-Z]+\d+:|: fatal error|\): error/.test(l)).map((l) => l.replace(/^.*[\\/](Source[\\/])/, "$1")))].slice(0, 8);
        if (errors.length) job.errors = errors;
        job.buildFailed = true;
        throw new Error(
          errors.length
            ? `The plugin did not compile for Unreal ${engine.version}:\n${errors.join("\n")}`
            : /(visual studio|msvc|toolchain|compiler)[^\n]{0,80}(not (be )?found|not installed|unable to find)|unable to find[^\n]{0,60}(toolchain|compiler|visual studio)/i.test(text)
              ? "Building needs Visual Studio's C++ tools (free): install Visual Studio 2022 Community with “Game development with C++”, then try again."
              : `Unreal's build tool stopped (code ${code}). The last lines are in the log below.`,
        );
      }
    }
    if (this.beforeCopy) {
      job.state = "waiting";
      await this.beforeCopy(job);
    }
    job.state = "copying";
    const dest = join(projectDir, "Plugins", "KesherAIBridge");
    // Right after the editor closes Windows may still hold its files for a moment: try again for up to 2 minutes.
    for (let i = 0; ; i++) {
      try {
        await rm(dest, { recursive: true, force: true });
        break;
      } catch (err) {
        if (i >= 60) throw new Error(`The old plugin's files are still in use (${(err as Error).message}). Close Unreal and press Update again.`);
        await new Promise((r) => setTimeout(r, 2000));
      }
    }
    await mkdir(dest, { recursive: true });
    // Without Source/ and Intermediate/: Unreal loads the built files and never asks to compile.
    for (const part of [
      "KesherAIBridge.uplugin",
      "Binaries",
      "Resources",
      "README.md",
    ]) {
      if (existsSync(join(built, part)))
        await cp(join(built, part), join(dest, part), { recursive: true });
    }
    if (copy) {
      // The AI-converted copy says so, beside its files, and can be reverted from the page.
      if (existsSync(join(source, "CONVERTED.md"))) await cp(join(source, "CONVERTED.md"), join(dest, "CONVERTED.md"));
      await writeConvertedMarker(dest, copy.marker);
    }
    // The project names the plugin as on, so Unreal loads it instead of only offering it ("New plugins are available").
    const enabled = await enableBridgeInProject(projectDir, engine.version).catch(
      (e: unknown) => `The plugin could not be turned on in the .uproject (${(e as Error).message}): turn it on in Edit > Plugins.`,
    );
    job.state = "done";
    job.message = `Installed in ${dest}. Open (or restart) the project in Unreal ${engine.version}.${enabled ? ` ${enabled}` : ""}`;
    if (this.afterCopy) await this.afterCopy(job, engine).catch(() => undefined);
  }

  /** Set during {@link update}: closes the editor before the files are replaced. */
  private beforeCopy?: (job: InstallJob) => Promise<void>;
  /** Set during {@link update}: opens the project again. */
  private afterCopy?: (job: InstallJob, engine: UnrealEngine) => Promise<void>;

  /**
   * The plugin updates itself: the new version is built while Unreal stays
   * open; then the editor is asked to close (it offers to save unsaved work
   * first, the user's choice), the plugin's files are replaced when it has
   * closed, and the project opens again.
   *
   * @param folder - The project folder.
   * @param closeEditor - Asks the editor to close; resolves once it has (rejects when the user cancelled).
   * @param projectFile - The .uproject to open again afterwards (none: not reopened).
   * @returns When the job has started (follow {@link status}).
   */
  async update(folder: string, closeEditor: () => Promise<void>, projectFile?: string): Promise<void> {
    this.beforeCopy = async (job) => {
      job.log.push("Built. Asking Unreal to close (save your work if it asks)…");
      await closeEditor();
      job.log.push("Unreal closed. Replacing the plugin…");
    };
    this.afterCopy = async (job, engine) => {
      this.beforeCopy = undefined;
      this.afterCopy = undefined;
      if (!projectFile) return;
      const exe = editorExe(engine.path);
      if (!existsSync(exe)) return;
      spawn(exe, [projectFile], { detached: true, stdio: "ignore", windowsHide: false }).unref();
      job.message = `Updated. Opening ${basename(projectFile)} again…`;
    };
    try {
      await this.install(folder);
    } catch (err) {
      this.beforeCopy = undefined;
      this.afterCopy = undefined;
      throw err;
    }
  }
}

/** @returns Where the Unity package's files are: bundled with the app, or in the repository. */
export function unityPackageSource(): string | undefined {
  const resources = (process as { resourcesPath?: string }).resourcesPath;
  const here = dirname(fileURLToPath(import.meta.url));
  return [
    resources && join(resources, "unity-package", "com.kesherai.bridge"),
    resolve(here, "../../../integrations/unity/com.kesherai.bridge"),
  ].find((p): p is string => !!p && existsSync(join(p, "package.json")));
}

/**
 * Adds the KesherAI Bridge package to a Unity project, as an embedded
 * package (`Packages/com.kesherai.bridge`): Unity compiles it by itself, and
 * neither git nor a compiler is needed. An older copy is replaced.
 *
 * @param folder - The Unity project folder (the one with Assets/ and Packages/).
 * @param from - A folder of package files to copy instead of the bundled package (an AI-converted copy).
 * @returns What to tell the user.
 * @throws Error when the folder is not a Unity project or the package files are missing.
 */
export async function installUnityPackage(folder: string, from?: string): Promise<string> {
  if (
    !existsSync(join(folder, "Assets")) ||
    !existsSync(join(folder, "Packages", "manifest.json"))
  )
    throw new Error(
      "That is not a Unity project folder (it needs Assets/ and Packages/manifest.json).",
    );
  const source = from ?? unityPackageSource();
  if (!source)
    throw new Error(
      "The package's files are missing from this copy of KesherAI.",
    );
  const dest = join(folder, "Packages", "com.kesherai.bridge");
  await rm(dest, { recursive: true, force: true });
  await cp(source, dest, { recursive: true });
  // The new files have not run yet: an old "it compiled" marker must not vouch for them (unity-compile.ts).
  await rm(join(folder, "Temp", "KesherBridge.ok"), { force: true });
  return `Added to ${dest}. Unity loads it the next time it gets focus (Visual Scripting is added too if the project lacks it).`;
}

/** Plugins that are editor tools only: a game (a phone build above all) must not pack or start them. */
export const EDITOR_ONLY_PLUGINS = [
  "ModelContextProtocol",
  "AllToolsets",
  "PythonScriptPlugin",
  "EditorScriptingUtilities",
];

/** Marks the editor-only plugins of a .uproject's list with TargetAllowList ["Editor"]; true when something changed. */
export function markEditorOnly(
  plugins: Array<{
    Name?: string;
    Enabled?: boolean;
    TargetAllowList?: string[];
  }>,
): boolean {
  let changed = false;
  for (const p of plugins) {
    if (
      p?.Name &&
      EDITOR_ONLY_PLUGINS.includes(p.Name) &&
      p.Enabled &&
      !(
        Array.isArray(p.TargetAllowList) &&
        p.TargetAllowList.length === 1 &&
        p.TargetAllowList[0] === "Editor"
      )
    ) {
      p.TargetAllowList = ["Editor"];
      changed = true;
    }
  }
  return changed;
}

/**
 * Keeps the editor-only plugins out of the game in a project's .uproject
 * (a copy of the old file is kept next to it).
 *
 * @returns What changed, or "" when nothing had to.
 */
export async function keepEditorPluginsOutOfGame(
  folder: string,
): Promise<string> {
  const { file } = await readProject(folder);
  const text = (await readFile(file, "utf8")).replace(/^\uFEFF/, "");
  const j = JSON.parse(text) as {
    Plugins?: Array<{
      Name?: string;
      Enabled?: boolean;
      TargetAllowList?: string[];
    }>;
  };
  if (!Array.isArray(j.Plugins) || !markEditorOnly(j.Plugins)) return "";
  if (!existsSync(`${file}.kesher-backup`))
    await writeFile(`${file}.kesher-backup`, text); // the first original is kept
  await writeFile(file, `${JSON.stringify(j, null, "\t")}\n`);
  return `Editor-only plugins (${j.Plugins.filter(
    (p) => p.TargetAllowList?.[0] === "Editor",
  )
    .map((p) => p.Name)
    .join(
      ", ",
    )}) are now kept out of the game build (TargetAllowList Editor in ${file}; the old file is ${file}.kesher-backup).`;
}

/**
 * Turns the KesherAI Bridge on in a project's .uproject after it is installed (2026-11-23). A project plugin is
 * usually on by default, but an Unreal 4.27 project opened with the AI-converted copy only showed "New plugins are
 * available" and never loaded it, so the project now names it: `{"Name":"KesherAIBridge","Enabled":true}` and the
 * editor-only target (`TargetAllowList` on Unreal 5, `WhitelistTargets` on Unreal 4, which does not know the newer
 * name). An entry that is already there only gets `Enabled: true`. The first original is kept as
 * `<project>.uproject.kesher-backup`; a UTF-8 BOM and Windows line ends are kept; the file is written with tabs, as
 * Unreal writes it.
 *
 * @param folder - The project folder (or its .uproject).
 * @param engine - The engine version the plugin was built for ("4.27", "5.4"); when it is not a version (a source
 *   build's id), the project's EngineAssociation decides.
 * @returns What changed, or "" when the plugin was already on.
 */
export async function enableBridgeInProject(folder: string, engine?: string): Promise<string> {
  const { file, engine: association } = await readProject(folder);
  const raw = await readFile(file, "utf8");
  const bom = raw.startsWith("\uFEFF");
  const text = bom ? raw.slice(1) : raw;
  const j = JSON.parse(text) as { Plugins?: Array<Record<string, unknown> & { Name?: string; Enabled?: boolean }> };
  const plugins = Array.isArray(j.Plugins) ? j.Plugins : [];
  const have = plugins.find((p) => p?.Name === "KesherAIBridge");
  if (have?.Enabled === true) return "";
  const version = engine && /^\d/.test(engine) ? engine : association;
  if (have) have.Enabled = true;
  else plugins.push({ Name: "KesherAIBridge", Enabled: true, [/^4\./.test(version) ? "WhitelistTargets" : "TargetAllowList"]: ["Editor"] });
  j.Plugins = plugins;
  if (!existsSync(`${file}.kesher-backup`)) await writeFile(`${file}.kesher-backup`, raw); // the first original is kept
  const out = `${JSON.stringify(j, null, "\t")}\n`;
  await writeFile(file, `${bom ? "\uFEFF" : ""}${text.includes("\r\n") ? out.replace(/\n/g, "\r\n") : out}`);
  return `KesherAI Bridge is now on in ${basename(file)} (the old file is ${basename(file)}.kesher-backup).`;
}

/** An engine's exact version from Engine/Build/Build.version, e.g. [5, 8, 2]. */
export async function engineVersion(
  enginePath: string,
): Promise<[number, number, number] | undefined> {
  try {
    const j = JSON.parse(
      await readFile(
        join(enginePath, "Engine", "Build", "Build.version"),
        "utf8",
      ),
    ) as {
      MajorVersion?: number;
      MinorVersion?: number;
      PatchVersion?: number;
    };
    return [
      Number(j.MajorVersion),
      Number(j.MinorVersion),
      Number(j.PatchVersion ?? 0),
    ];
  } catch {
    return undefined;
  }
}

/** Sets a key in one section of an .ini text (adds the section or key when missing). */
export function setIniKey(
  text: string,
  section: string,
  key: string,
  value: string,
): string {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((l) => l.trim() === section);
  if (start < 0)
    return `${text.replace(/\s*$/, "")}\n\n${section}\n${key}=${value}\n`;
  let end = lines.findIndex(
    (l, i) => i > start && /^\[.*\]\s*$/.test(l.trim()),
  );
  if (end < 0) end = lines.length;
  const at = lines.findIndex(
    (l, i) => i > start && i < end && l.split("=")[0]?.trim() === key,
  );
  if (at >= 0) lines[at] = `${key}=${value}`;
  else lines.splice(start + 1, 0, `${key}=${value}`);
  return lines.join("\n");
}

/**
 * Turns on Unreal Engine's own MCP server in a project (Unreal 5.8 and
 * newer): the ModelContextProtocol and AllToolsets plugins in the
 * .uproject (a copy of the old file is kept next to it), and "start the
 * server with the editor" in the project's per-user editor settings. The
 * next time the project opens, KesherAI's chats reach the editor's tools.
 *
 * @param folder - The project folder (or its .uproject).
 * @returns What changed, in words.
 */
export async function enableUnrealMcp(folder: string): Promise<string> {
  const { file, dir, engine } = await readProject(folder);
  const text = (await readFile(file, "utf8")).replace(/^\uFEFF/, "");
  const j = JSON.parse(text) as {
    Plugins?: Array<{
      Name?: string;
      Enabled?: boolean;
      TargetAllowList?: string[];
    }>;
  };
  const plugins = Array.isArray(j.Plugins) ? j.Plugins : [];
  let changed = false;
  for (const name of ["ModelContextProtocol", "AllToolsets"]) {
    const p = plugins.find((x) => x?.Name === name);
    if (!p) {
      plugins.push({ Name: name, Enabled: true, TargetAllowList: ["Editor"] });
      changed = true;
    } else if (p.Enabled !== true) {
      p.Enabled = true;
      changed = true;
    }
  }
  if (markEditorOnly(plugins)) changed = true;
  if (changed) {
    if (!existsSync(`${file}.kesher-backup`))
      await writeFile(`${file}.kesher-backup`, text); // the first original is kept
    j.Plugins = plugins;
    await writeFile(file, `${JSON.stringify(j, null, "\t")}\n`);
  }
  // Per-user editor settings (not in source control): start the MCP server with the editor.
  const platform =
    process.platform === "win32"
      ? "WindowsEditor"
      : process.platform === "darwin"
        ? "MacEditor"
        : "LinuxEditor";
  const iniDir = join(dir, "Saved", "Config", platform);
  const ini = join(iniDir, "EditorPerProjectUserSettings.ini");
  const section =
    "[/Script/ModelContextProtocolEngine.ModelContextProtocolSettings]";
  let cur = existsSync(ini) ? await readFile(ini, "utf8") : "";
  if (!/bAutoStartServer\s*=\s*True/i.test(cur)) {
    if (cur.includes(section))
      cur = cur
        .replace(section, `${section}\nbAutoStartServer=True`)
        .replace(/\nbAutoStartServer\s*=\s*False/gi, "");
    else
      cur = `${cur.trimEnd()}${cur ? "\n\n" : ""}${section}\nbAutoStartServer=True\n`;
    await mkdir(iniDir, { recursive: true });
    await writeFile(ini, cur);
  }
  const old = /^5\.[0-7](\.|$)/.test(engine) || /^4\./.test(engine);
  return `${changed ? "Turned on the Unreal MCP and All Toolsets plugins" : "The plugins were already on"}, and the server now starts with the editor. ${old ? `This project is on Unreal ${engine}: Unreal's MCP server needs 5.8 or newer, so use the KesherAI Bridge plugin instead (Install into a project).` : "Open (or restart) the project in Unreal; KesherAI connects to it by itself."}`;
}
