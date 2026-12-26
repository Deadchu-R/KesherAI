import { spawn } from "node:child_process";
import { existsSync, mkdirSync, statSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { addToManifest, argPath, compareVersions, createProjectArgs, findUnityEditors, lookUpUnityEditors, parseCompilerMessages, parsePackageRef, pickTemplate, projectEditorVersion, warmEditorArgs, type CompilerMessage, type UnityEditorInstall } from "./unity-hub.js";
import { ENDPOINT_FILE, UnityLink, projectKey, type ReadyResult } from "./unity-link.js";
import { projectPath } from "./unity-tools.js";
import { isCheckedScripts, isPackageAdded, isPlannedProject, type PlannedProject, type UnityFastAsk } from "./kesherd-unity-fast.js";

/**
 * Unity's fast path (WORK_LIST "Engine agents on a real Unity project" E1–E4; docs/RESEARCH_LOG.md "30.11 Unity fast
 * path (Gemini)"). The PC run of 29.11 took ~30 minutes and 110 tool calls for "new project, one script, compile,
 * save, screenshot", mostly hand-made commands and polling. Here the same work is a few calls:
 *
 * - {@link UnityFast.createProject}: one batch run of the editor Hub installed, from a template (URP by default), then
 *   KesherLink.cs into `Assets/Editor/`.
 * - {@link UnityFast.ensure}: one warm `-batchmode -projectPath` editor per project (no `-nographics`, so it can render
 *   screenshots), whose KesherLink connects back to KesherAI's loopback port and pushes its state.
 * - {@link UnityFast.buildAndPreview}: write scripts, refresh, wait for ready + compile errors, set up and save the
 *   scene, and render a picture, in one call.
 *
 * Processes start with an argument list (never a shell). Projects must be ones the user added (or just made here).
 */

/** The child process calls used here (replaceable in tests). */
export interface ChildLike {
  on(event: "exit", listener: (code: number | null) => void): unknown;
  kill(): unknown;
}

/** What {@link UnityFast} needs (all replaceable in tests). */
export interface FastDeps {
  link: Pick<UnityLink, "start" | "token" | "port" | "connected" | "status" | "waitReady" | "send">;
  /** The installed editors (default: Unity Hub's, found on disk). */
  editors: () => UnityEditorInstall[];
  /** Brings {@link FastDeps.editors}'s list up to date where that takes waiting. */
  refreshEditors?: () => Promise<void>;
  /** Starts a program with arguments (no shell). */
  spawn: (exe: string, args: string[]) => ChildLike;
  /** The text of KesherLink.cs. */
  bridgeSource: () => Promise<string>;
  /** Whether KesherAI may work in this project folder (the user's Unity projects). */
  allowed: (project: string) => boolean;
  /** kesherd's checks (K139); undefined or an undefined answer: this class checks itself. */
  ask?: UnityFastAsk;
}

/** One action of the scene setup. */
export type SceneAction =
  | { type: "open_scene"; path: string }
  | { type: "create_primitive"; primitive?: string; name?: string; components?: string[]; position?: number[]; rotation?: number[] }
  | { type: "save_scene"; path?: string };

/** What {@link UnityFast.buildAndPreview} returns. */
export interface PreviewResult {
  success: boolean;
  errors: CompilerMessage[];
  /** What was done, in order, in plain words. */
  steps: string[];
  /** The PNG, when one was taken. */
  screenshot?: Buffer;
  seconds: number;
}

/** Where KesherLink.cs is: bundled with the app, or in the repository. */
export function linkSourceFile(): string | undefined {
  const resources = (process as { resourcesPath?: string }).resourcesPath;
  const here = dirname(fileURLToPath(import.meta.url));
  return [resources && join(resources, "unity-link", "KesherLink.cs"), resolve(here, "../../../integrations/unity/KesherLink/KesherLink.cs")].find((p): p is string => !!p && existsSync(p));
}

/** Where the bridge script goes in a project. */
export const LINK_IN_PROJECT = join("Assets", "Editor", "KesherLink.cs");

const CODE_EXT = /\.(cs|shader|hlsl|cginc|uss|uxml|asmdef|asmref)$/i;
const MAX_SCRIPT = 300_000;
const NAME = /^[\p{L}\p{N}][\p{L}\p{N} _-]{0,59}$/u;
/** A warm editor nobody used for this long closes itself. */
const IDLE_MS = 15 * 60_000;

/** Waits for a process to end, or kills it after `ms`. @returns Its exit code (null when killed). */
function exitOf(child: ChildLike, ms: number): Promise<number | null> {
  return new Promise((ok) => {
    const timer = setTimeout(() => (child.kill(), ok(null)), ms);
    child.on("exit", (code) => (clearTimeout(timer), ok(code)));
  });
}

/** The Unity fast path for one KesherAI process. */
export class UnityFast {
  private readonly warm = new Map<string, { child: ChildLike; idle?: NodeJS.Timeout }>();

  /** @param deps - The link, editors, process start and checks. */
  constructor(private readonly deps: FastDeps) {}

  /** The editor for a project: the version it was made with when installed, else the newest. */
  editorFor(project?: string): UnityEditorInstall | undefined {
    const all = this.deps.editors();
    const want = project ? projectEditorVersion(project) : undefined;
    return (want && all.find((e) => e.version === want)) || [...all].sort((a, b) => compareVersions(b.version, a.version))[0];
  }

  /** Copies KesherLink.cs into the project's Assets/Editor/ when it is missing or older. @returns Whether it was written. */
  async installLink(project: string): Promise<boolean> {
    const text = await this.deps.bridgeSource();
    const file = join(project, LINK_IN_PROJECT);
    const now = await readFile(file, "utf8").catch(() => "");
    if (now === text) return false;
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, text);
    return true;
  }

  /**
   * Makes a new Unity project from a template in one batch run (no window), with KesherLink in it.
   *
   * @param opts.name - The project's name (letters, numbers, spaces, - and _).
   * @param opts.parent - An existing absolute folder; empty = ~/Unity Projects.
   * @param opts.template - `urp` (default), `2d`, `3d` or a template id.
   * @param opts.editor - An installed editor version (default the newest).
   * @returns The new folder, the editor version and the template used.
   * @throws Error in plain words (bad name, no editor, no template, Unity failed with its log's last lines).
   */
  async createProject(opts: { name: string; parent?: string; template?: string; editor?: string }): Promise<{ path: string; version: string; template: string; seconds: number }> {
    const started = Date.now();
    const { path, exe, args, version, template } = (await this.planViaKesherd(opts)) ?? (await this.planProject(opts));
    const code = await exitOf(this.deps.spawn(exe, args), 10 * 60_000);
    if (code !== 0 || !existsSync(join(path, "Assets"))) {
      const log = await readFile(join(path, "Logs", "init.log"), "utf8").catch(() => "");
      const tail = log.split(/\r?\n/).filter((l) => /error|fail|exception/i.test(l)).slice(-6).join("\n");
      throw new Error(`Unity could not make the project (exit ${code ?? "timeout"}).${tail ? `\n${tail}` : ""}`);
    }
    await this.installLink(path);
    return { path, version, template, seconds: Math.round((Date.now() - started) / 100) / 10 };
  }

  /** What kesherd planned for a new project; undefined when it is off or declines. @throws Error with its refusal. */
  private async planViaKesherd(opts: { name: string; parent?: string; template?: string; editor?: string }): Promise<PlannedProject | undefined> {
    const k = await this.deps.ask?.("new-project", { name: String(opts.name ?? ""), parent: String(opts.parent ?? ""), template: String(opts.template ?? ""), editor: String(opts.editor ?? "") });
    return k && isPlannedProject(k.value) ? k.value : undefined;
  }

  /** The app's own checks of a new project, before Unity is started. @throws Error in plain words. */
  private async planProject(opts: { name: string; parent?: string; template?: string; editor?: string }): Promise<PlannedProject> {
    const name = String(opts.name ?? "").trim();
    if (!NAME.test(name)) throw new Error("Use a name with letters, numbers, spaces, - or _ (up to 60).");
    const given = String(opts.parent ?? "").trim() || join(homedir(), "Unity Projects");
    if (!opts.parent?.trim()) mkdirSync(given, { recursive: true });
    if (!isAbsolute(given) || !existsSync(given) || !statSync(given).isDirectory()) throw new Error("Choose a folder that exists for the new project (a full path).");
    const path = join(resolve(given), name);
    if (existsSync(path)) throw new Error(`There is already a folder named ${name} there.`);
    await this.deps.refreshEditors?.();
    const editors = this.deps.editors();
    const editor = opts.editor ? editors.find((e) => e.version === opts.editor) : this.editorFor();
    if (!editor) throw new Error(editors.length ? `Unity ${opts.editor} is not installed; installed: ${editors.map((e) => e.version).join(", ")}.` : "No Unity editor was found (Unity Hub's editor folders). Install one with Unity Hub.");
    const template = pickTemplate(editor.templates, opts.template || "urp");
    if (!template) throw new Error(`Unity ${editor.version} has no ${opts.template || "URP"} template; it has: ${[...new Set(editor.templates.map((t) => t.id))].join(", ") || "none"}.`);
    return { path, exe: editor.exePath, args: createProjectArgs(path, template.file), version: editor.version, template: template.id };
  }

  /**
   * Checks the scene actions a model sent: kesherd first, else {@link sceneActions}.
   *
   * @param list - The model's list (undefined is none).
   * @returns The checked actions.
   * @throws Error in plain words.
   */
  async checkedSceneActions(list: unknown): Promise<SceneAction[]> {
    const k = list === undefined ? undefined : await this.deps.ask?.("scene-actions", { list });
    return k && Array.isArray(k.value) ? (k.value as SceneAction[]) : sceneActions(list);
  }

  /** The files of `scripts` as kesherd checked them (path, name in the project); undefined when the app must check. */
  private async checkViaKesherd(project: string, scripts: Array<{ path: string; code: string }>): Promise<Array<{ abs: string; rel: string; code: string }> | undefined> {
    const k = scripts.length ? await this.deps.ask?.("scripts", { project, scripts }) : undefined;
    return k && isCheckedScripts(k.value, scripts.length) ? k.value.map((f, i) => ({ ...f, code: scripts[i]!.code })) : undefined;
  }

  private checkProject(project: string): string {
    const p = resolve(String(project ?? ""));
    if (!this.deps.allowed(p)) throw new Error("That folder is not one of your Unity projects (add it first, or make it with unity_create_project).");
    if (!existsSync(join(p, "Assets"))) throw new Error("That is not a Unity project folder (no Assets/).");
    return p;
  }

  /** Closes the warm editor after a quiet while; each use starts the wait again. */
  private touch(project: string): void {
    const w = this.warm.get(projectKey(project));
    if (!w) return;
    if (w.idle) clearTimeout(w.idle);
    w.idle = setTimeout(() => void this.stop(project), IDLE_MS);
    w.idle.unref?.();
  }

  /**
   * Makes sure an editor with KesherLink is connected for the project: the one already connected, an editor the user
   * has open (it reads the port from `Temp/kesher_link.json`), or a new warm batch editor started here.
   *
   * @param project - The project folder.
   * @param timeoutMs - How long to wait for it (a first open imports the project; default 10 minutes).
   * @returns How it is connected, and the editor's state.
   */
  async ensure(project: string, timeoutMs = 600_000): Promise<{ how: "connected" | "open-editor" | "started"; ready: ReadyResult }> {
    const p = this.checkProject(project);
    const port = await this.deps.link.start();
    await this.installLink(p);
    if (this.deps.link.connected(p)) {
      this.touch(p);
      return { how: "connected", ready: await this.deps.link.waitReady(p, { timeoutMs }) };
    }
    if (existsSync(join(p, "Temp", "UnityLockfile")) && !this.warm.has(projectKey(p))) {
      // An editor seems to have the project open: tell its KesherLink where to connect.
      await writeFile(join(p, ENDPOINT_FILE), JSON.stringify({ port, token: this.deps.link.token }));
      const ready = await this.deps.link.waitReady(p, { timeoutMs: Math.min(timeoutMs, 60_000) });
      if (ready.state === "ready") return { how: "open-editor", ready };
      if (this.deps.link.connected(p)) return { how: "open-editor", ready };
      throw new Error("The project looks open in Unity, but its KesherLink did not connect within a minute. Let Unity finish compiling (KesherLink.cs is in Assets/Editor), or close Unity so KesherAI can start its own.");
    }
    if (!this.warm.has(projectKey(p))) {
      await this.deps.refreshEditors?.();
      const editor = this.editorFor(p);
      if (!editor) throw new Error("No Unity editor was found (Unity Hub's editor folders). Install one with Unity Hub.");
      const child = this.deps.spawn(editor.exePath, warmEditorArgs(p, port, this.deps.link.token));
      const key = projectKey(p);
      this.warm.set(key, { child });
      child.on("exit", () => {
        const w = this.warm.get(key);
        if (w?.child !== child) return;
        if (w.idle) clearTimeout(w.idle);
        this.warm.delete(key);
      });
    }
    this.touch(p);
    const ready = await this.deps.link.waitReady(p, { timeoutMs });
    if (ready.state !== "ready") {
      const log = await readFile(join(p, "Logs", "kesher-warm.log"), "utf8").catch(() => "");
      const errors = parseCompilerMessages(log);
      return { how: "started", ready: { ...ready, errors: ready.errors.length ? ready.errors : errors } };
    }
    return { how: "started", ready };
  }

  /** Closes the warm editor KesherAI started for a project (an editor the user opened is left alone). */
  async stop(project: string): Promise<boolean> {
    const key = projectKey(project);
    const w = this.warm.get(key);
    if (!w) return false;
    if (w.idle) clearTimeout(w.idle);
    await this.deps.link.send(project, "quit", {}, 10_000).catch(() => w.child.kill());
    this.warm.delete(key);
    return true;
  }

  /**
   * Imports changed files and waits for Unity's compile (pushed by KesherLink, no polling by the model).
   *
   * @returns The ready state and compile errors.
   */
  async refresh(project: string, timeoutMs = 300_000): Promise<ReadyResult> {
    const before = this.deps.link.status(project).readies;
    await this.deps.link.send(project, "refresh", {}, timeoutMs);
    return this.deps.link.waitReady(project, { after: before, timeoutMs });
  }

  /**
   * Adds a Unity package. Editor connected: Unity's Package Manager adds it, then KesherAI waits for the compile and
   * reload. No editor: it goes into Packages/manifest.json (a version is needed), resolved when Unity next opens.
   *
   * @param project - The project folder.
   * @param ref - `com.unity.cinemachine` or `com.unity.cinemachine@3.1.2`.
   */
  async addPackage(project: string, ref: string): Promise<string> {
    const p = this.checkProject(project);
    const connected = this.deps.link.connected(p);
    const file = join(p, "Packages", "manifest.json");
    // No editor: kesherd makes the new manifest text (same refusals); undefined: the app does it below.
    const manifest = connected || !this.deps.ask ? undefined : await readFile(file, "utf8").catch(() => undefined);
    const k = manifest === undefined ? undefined : await this.deps.ask?.("add-package", { ref: String(ref ?? ""), manifest });
    if (k && isPackageAdded(k.value)) {
      await writeFile(file, k.value.manifest);
      return `Added ${k.value.id}${k.value.version ? `@${k.value.version}` : ""} to Packages/manifest.json; Unity resolves it when the project opens.`;
    }
    const pkg = parsePackageRef(ref);
    if (!pkg) throw new Error(`"${ref}" is not a package id (e.g. com.unity.cinemachine or com.unity.cinemachine@3.1.2).`);
    if (connected) {
      const before = this.deps.link.status(p).readies;
      const said = await this.deps.link.send<string>(p, "add_package", { package: pkg.version ? `${pkg.id}@${pkg.version}` : pkg.id }, 600_000);
      const ready = await this.deps.link.waitReady(p, { after: before, timeoutMs: 600_000 });
      return `${said}\n${ready.state === "ready" ? `Unity is ready${ready.errors.length ? ` with ${ready.errors.length} compile errors:\n${formatErrors(ready.errors)}` : "."}` : "Unity did not say ready within 10 minutes."}`;
    }
    await writeFile(file, addToManifest(await readFile(file, "utf8"), { [pkg.id]: pkg.version ?? "" }));
    return `Added ${pkg.id}${pkg.version ? `@${pkg.version}` : ""} to Packages/manifest.json; Unity resolves it when the project opens.`;
  }

  /**
   * Scripts in, compile, scene, save, picture: in one call, through one warm editor.
   *
   * @param opts.project - The project folder.
   * @param opts.scripts - Files to write under Assets/ (whole content each).
   * @param opts.scene - Setup actions after a clean compile (open a scene, primitives with components, save).
   * @param opts.screenshot - Take a picture (default true); `width`/`height` in pixels.
   */
  async buildAndPreview(opts: { project: string; scripts?: Array<{ path: string; code: string }>; scene?: SceneAction[]; screenshot?: boolean; width?: number; height?: number }): Promise<PreviewResult> {
    const started = Date.now();
    const p = this.checkProject(opts.project);
    const steps: string[] = [];
    // Check every file before writing any.
    const files = (await this.checkViaKesherd(p, opts.scripts ?? [])) ?? (opts.scripts ?? []).map((s) => {
      const { abs, rel } = projectPath(p, s.path, ["Assets"]);
      if (!CODE_EXT.test(rel)) throw new Error(`${rel}: only code files (.cs, .shader, .uss, .uxml, .asmdef…) can be written here.`);
      if (typeof s.code !== "string" || s.code.length > MAX_SCRIPT) throw new Error(`${rel}: give the whole file as text (up to ${MAX_SCRIPT} characters).`);
      return { abs, rel, code: s.code };
    });
    if (files.length > 20) throw new Error("Up to 20 files in one call.");
    for (const f of files) {
      await mkdir(dirname(f.abs), { recursive: true });
      await writeFile(f.abs, f.code);
    }
    if (files.length) steps.push(`Wrote ${files.map((f) => f.rel).join(", ")}.`);
    const boot = await this.ensure(p);
    steps.push(boot.how === "started" ? "Started Unity in the background (batch mode)." : boot.how === "open-editor" ? "Connected to the open Unity Editor." : "Unity was already connected.");
    let ready = boot.ready;
    // A fresh editor compiled the new files while it opened; one already running needs a refresh.
    if (ready.state === "ready" && boot.how !== "started" && files.length) ready = await this.refresh(p);
    const seconds = () => Math.round((Date.now() - started) / 100) / 10;
    if (ready.state !== "ready") return { success: false, errors: ready.errors, steps: [...steps, "Unity did not become ready in time."], seconds: seconds() };
    const errors = ready.errors.filter((e) => e.severity === "error");
    if (errors.length) return { success: false, errors, steps: [...steps, `Compile failed with ${errors.length} error(s); nothing else was done.`], seconds: seconds() };
    if (files.length) steps.push("Compiled with no errors.");
    const send = <T>(cmd: string, args: Record<string, unknown> = {}) => this.deps.link.send<T>(p, cmd, args, 120_000);
    const actions = opts.scene ?? [];
    const opened = actions.find((a): a is Extract<SceneAction, { type: "open_scene" }> => a.type === "open_scene");
    if (actions.length || opts.screenshot !== false) steps.push(String(await send("ensure_scene", opened ? { path: opened.path } : {})));
    let saved = false;
    for (const a of actions) {
      if (a.type === "create_primitive") steps.push(String(await send("create_primitive", { primitive: a.primitive ?? "Cube", name: a.name ?? "", components: a.components ?? [], position: a.position ?? [0, 0, 0], rotation: a.rotation ?? [0, 0, 0] })));
      else if (a.type === "save_scene") {
        steps.push(String(await send("save_scene", { path: a.path ?? "" })));
        saved = true;
      }
    }
    if (!saved && actions.some((a) => a.type === "create_primitive")) steps.push(String(await send("save_scene", { path: "" })));
    let screenshot: Buffer | undefined;
    if (opts.screenshot !== false) {
      const rel = `Temp/kesher-shot-${Date.now()}.png`;
      await send("screenshot", { path: rel, width: opts.width ?? 1280, height: opts.height ?? 720 });
      screenshot = await readFile(join(p, rel));
      steps.push("Took a picture.");
    }
    this.touch(p);
    return { success: true, errors: [], steps, ...(screenshot ? { screenshot } : {}), seconds: seconds() };
  }
}

/** Compile errors as short lines for the model. */
export function formatErrors(errors: CompilerMessage[]): string {
  return errors.map((e) => `${e.file}(${e.line},${e.column}): ${e.severity} ${e.code}: ${e.message}`).join("\n");
}

/** Checks the scene actions a model sent. @returns The actions, or throws in plain words. */
export function sceneActions(list: unknown): SceneAction[] {
  if (list === undefined) return [];
  if (!Array.isArray(list) || list.length > 30) throw new Error("sceneSetup is a list of up to 30 actions.");
  const vec = (v: unknown) => (Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === "number" && Number.isFinite(x)) ? (v as number[]) : undefined);
  const word = (v: unknown, re: RegExp) => (typeof v === "string" && re.test(v) ? v : undefined);
  return list.map((raw, i): SceneAction => {
    const a = (raw ?? {}) as Record<string, unknown>;
    if (a.type === "open_scene") {
      const path = word(a.path, /^Assets\/[\w ./-]{1,200}\.unity$/);
      if (!path || path.includes("..")) throw new Error(`Action ${i + 1}: open_scene needs a path like Assets/Scenes/Main.unity.`);
      return { type: "open_scene", path };
    }
    if (a.type === "save_scene") {
      const path = a.path === undefined ? undefined : word(a.path, /^Assets\/[\w ./-]{1,200}\.unity$/);
      if (a.path !== undefined && (!path || path.includes(".."))) throw new Error(`Action ${i + 1}: save_scene path is like Assets/Scenes/Main.unity.`);
      return { type: "save_scene", ...(path ? { path } : {}) };
    }
    if (a.type === "create_primitive") {
      const primitive = a.primitive === undefined ? "Cube" : word(a.primitive, /^(Cube|Sphere|Capsule|Cylinder|Plane|Quad)$/i);
      if (!primitive) throw new Error(`Action ${i + 1}: primitive is Cube, Sphere, Capsule, Cylinder, Plane or Quad.`);
      const components = a.components === undefined ? [] : Array.isArray(a.components) ? a.components.map(String) : [];
      if (components.length > 10 || components.some((c) => !/^[A-Za-z_][A-Za-z0-9_.]{0,120}$/.test(c))) throw new Error(`Action ${i + 1}: components are up to 10 type names.`);
      const name = a.name === undefined ? undefined : word(a.name, /^[\p{L}\p{N} _().-]{1,80}$/u);
      const position = vec(a.position);
      const rotation = vec(a.rotation);
      return { type: "create_primitive", primitive, components, ...(name ? { name } : {}), ...(position ? { position } : {}), ...(rotation ? { rotation } : {}) };
    }
    throw new Error(`Action ${i + 1}: type is open_scene, create_primitive or save_scene.`);
  });
}

let shared: { fast: UnityFast; link: UnityLink } | undefined;
let asker: UnityFastAsk | undefined;

/**
 * Lets kesherd do the checks ({@link import("./kesherd-unity-fast.js").unityFastAsker}).
 *
 * @param ask - Answers undefined when the app must check; undefined removes it.
 */
export function setUnityFastAsker(ask: UnityFastAsk | undefined): void {
  asker = ask;
}

/** @returns How many Unity editors linked to this KesherAI are compiling now (0 before the link started). */
export function unityCompilingCount(): number {
  return shared?.link.busyCount() ?? 0;
}

/**
 * The one fast-path service of this KesherAI process, with the real link, Hub editors and process start.
 *
 * @param allowed - Whether a folder is one of the user's Unity projects.
 */
export function sharedUnityFast(allowed: (project: string) => boolean): UnityFast {
  if (shared) return shared.fast;
  const link = new UnityLink();
  let cache: { at: number; list: UnityEditorInstall[] } | undefined;
  const fresh = () => !!cache && Date.now() - cache.at < 60_000;
  const fast = new UnityFast({
    link,
    editors: () => (fresh() ? cache! : (cache = { at: Date.now(), list: findUnityEditors() })).list,
    refreshEditors: async () => {
      if (!fresh()) cache = { at: Date.now(), list: await lookUpUnityEditors() };
    },
    spawn: (exe, args) => spawn(argPath(exe), args, { windowsHide: true, stdio: "ignore" }),
    bridgeSource: async () => {
      const file = linkSourceFile();
      if (!file) throw new Error("KesherLink.cs is missing from this KesherAI install.");
      return readFile(file, "utf8");
    },
    allowed: (p) => allowed(p),
    ask: (op, a) => asker?.(op, a) ?? Promise.resolve(undefined),
  });
  shared = { fast, link };
  return fast;
}
