import { spawn } from "node:child_process";
import { existsSync, watch, type FSWatcher } from "node:fs";
import { mkdir, readdir, readFile, rm } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import type { CategoryDefinition } from "@kesher/shared";
import type { ProviderRegistry } from "@kesher/providers";
import {
  PLUGIN_API_VERSION,
  PluginManifestSchema,
  type KesherPlugin,
  type KesherTool,
  type PluginContext,
  type PluginManifest,
  type PluginProgram,
} from "@kesher/plugin-sdk";
import type { KesherConfig } from "./config.js";
import type { PluginKeeper, RunningPlugin } from "./kesherd-plugins.js";
import { PluginProcess } from "./plugin-process.js";

/** A plugin the host found, whether or not it loaded. */
export interface LoadedPlugin {
  manifest: PluginManifest;
  dir: string;
  status: "active" | "disabled" | "error";
  error?: string;
  /** Its code runs in its own process (board t39); and whether files outside its folders are closed to it there. */
  isolation?: { process: true; files: boolean };
  /** Loaded from a folder she is developing in (Settings → Plugins → "Load a folder"), reloaded when its files change. */
  dev?: boolean;
}

/**
 * Finds, validates and activates plugins.
 *
 * A plugin is any folder with a `kesher-plugin.json` inside one of the
 * plugin roots. A plugin's code runs in its own process (plugin-process.ts), with only the permissions its manifest
 * declares: a plugin that crashes or hangs takes only itself down, and one that did not ask for the network, programs
 * or files outside its folders does not get them (see docs/PLUGINS.md → Security).
 */
export class PluginHost {
  /** Tools registered by plugins, by name. */
  readonly tools = new Map<string, KesherTool & { pluginId: string }>();
  /** Categories registered by plugins. */
  readonly categories: CategoryDefinition[] = [];
  private readonly plugins: LoadedPlugin[] = [];
  private readonly active: Array<{ id: string; plugin?: KesherPlugin; proc?: RunningPlugin }> = [];
  private roots: string[] = [];
  private devFolders: string[] = [];
  private watchers: FSWatcher[] = [];
  private devTimer?: NodeJS.Timeout;
  private keeper?: PluginKeeper;

  /**
   * @param registry - Where plugin provider factories go.
   * @param config - App config, for per-plugin settings and enable flags.
   * @param dataRoot - Plugins get `<dataRoot>/plugin-data/<id>` as their data folder.
   */
  constructor(
    private readonly registry: ProviderRegistry,
    private readonly config: KesherConfig,
    private readonly dataRoot: string,
  ) {}

  /** From now on the keeper says where a plugin runs (kesherd-plugins.ts); without one, here. */
  setKeeper(keeper: PluginKeeper): void {
    this.keeper = keeper;
  }

  /** The owner switched a plugin on (at the computer) or off. Call before {@link reload}. */
  async switched(id: string, enabled: boolean): Promise<void> {
    const found = this.plugins.find((p) => p.manifest.id === id);
    if (enabled && found) await this.keeper?.turnedOn(id, found.dir, found.manifest.permissions ?? []);
    else await this.keeper?.forget(id);
  }

  /** Brings the plugins kesherd runs back here (the switch went off). */
  async leaveKesherd(): Promise<void> {
    if (await this.keeper?.release()) await this.reload();
  }

  /** @returns Every plugin found, with its status. */
  list(): LoadedPlugin[] {
    return [...this.plugins];
  }

  /**
   * Loads every plugin in the given roots. A broken plugin is reported in
   * {@link list} and never stops the others from loading.
   *
   * @param roots - Folders whose sub-folders are plugins.
   */
  async loadAll(roots: string[], devFolders: string[] = this.devFolders): Promise<void> {
    this.roots = roots;
    this.devFolders = devFolders;
    for (const root of roots) {
      const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
      for (const entry of entries) {
        if (entry.isDirectory()) await this.loadOne(resolve(root, entry.name));
      }
    }
    for (const dir of devFolders) await this.loadOne(resolve(dir), true);
    this.watchDev();
  }

  /**
   * Plugins she is developing (like Zed's "Install Dev Extension" and Obsidian's hot reload): each folder is loaded as
   * a plugin and everything reloads a moment after a file in one changes (node_modules and .git are ignored).
   */
  private watchDev(): void {
    for (const w of this.watchers.splice(0)) w.close();
    for (const dir of this.devFolders) {
      try {
        const w = watch(resolve(dir), { recursive: true }, (_e, name) => {
          if (name && /(^|[\\/])(node_modules|\.git)([\\/]|$)/.test(String(name))) return;
          clearTimeout(this.devTimer);
          this.devTimer = setTimeout(() => void this.reload().catch((err: Error) => console.warn(`[plugins] reload after a change: ${err.message}`)), 800);
        });
        w.on("error", () => undefined);
        this.watchers.push(w);
      } catch {
        // A folder that is gone: shown in the list as an error by loadOne.
      }
    }
  }

  /** Sets the folders she is developing; they load on the next {@link reload}. */
  setDevFolders(folders: string[]): void {
    this.devFolders = [...folders];
  }

  /** Stops watching the development folders (at shutdown). */
  stopWatching(): void {
    clearTimeout(this.devTimer);
    for (const w of this.watchers.splice(0)) w.close();
  }

  private async loadOne(dir: string, dev = false): Promise<void> {
    let manifest: PluginManifest;
    try {
      const raw = await readFile(join(dir, "kesher-plugin.json"), "utf8");
      manifest = PluginManifestSchema.parse(JSON.parse(raw));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT" && !dev) return; // not a plugin folder
      console.warn(`[plugins] invalid manifest in ${dir}: ${(err as Error).message}`);
      // A folder she is developing shows its mistake in the list instead of disappearing.
      if (dev) this.plugins.push({ manifest: { id: `dev:${dir.split(/[\\/]/).pop() ?? "plugin"}`, name: dir, version: "0.0.0", kesher: { apiVersion: PLUGIN_API_VERSION } } as unknown as PluginManifest, dir, status: "error", error: `kesher-plugin.json: ${(err as Error).message}`, dev: true });
      return;
    }

    const record: LoadedPlugin = { manifest, dir, status: "disabled", ...(dev ? { dev: true } : {}) };
    this.plugins.push(record);
    if (this.plugins.filter((p) => p.manifest.id === manifest.id).length > 1) {
      record.status = "error";
      record.error = `Another plugin already uses the id "${manifest.id}"`;
      return;
    }
    if (this.config.plugins[manifest.id]?.enabled === false) {
      // However it was turned off, turning it on again is a new agreement.
      await this.keeper?.forget(manifest.id).catch((err: Error) => console.warn(`[plugins] ${manifest.id}: ${err.message}`));
      return;
    }
    // The example plugins ship for developers to copy; they stay off until someone turns them on (they put an English
    // "Summary" button in every chat and a "Notes" tool in front of every user: audit 2026-11).
    if (/^example-/.test(manifest.id) && this.config.plugins[manifest.id]?.enabled !== true) return;
    if (manifest.kesher.apiVersion !== PLUGIN_API_VERSION) {
      record.status = "error";
      record.error = `Built for plugin API v${manifest.kesher.apiVersion}, this app has v${PLUGIN_API_VERSION}`;
      return;
    }

    let started: RunningPlugin | undefined;
    try {
      const dataDir = join(this.dataRoot, "plugin-data", manifest.id);
      await mkdir(dataDir, { recursive: true });
      // A plugin without code (only `ui` and `programs`) is a mod; older manifests defaulted `main` to dist/index.js.
      const main = manifest.main ?? (existsSync(join(dir, "dist", "index.js")) ? "dist/index.js" : undefined);
      if (main) {
        // Its own process, with only what its manifest declares.
        const prefix = `[plugin:${manifest.id}]`;
        const options = {
          id: manifest.id,
          dir,
          main,
          dataDir,
          settings: this.config.plugins[manifest.id]?.settings ?? {},
          permissions: manifest.permissions,
          log: (level: string, message: string) => (level === "error" ? console.error : level === "warn" ? console.warn : console.log)(prefix, message),
        };
        const proc = this.keeper ? await this.keeper.run(options, dev) : new PluginProcess(options);
        const parts = await proc.start();
        started = proc;
        const ctx = this.contextFor(manifest, dataDir);
        for (const f of parts.factories) ctx.registerProviderFactory(f);
        for (const c of parts.categories) ctx.registerCategory(c);
        for (const t of parts.tools) ctx.registerTool(t);
        this.active.push({ id: manifest.id, proc });
        // Files are limited by Node's sandbox or, where that is not used (the installed app), by the runner itself.
        record.isolation = { process: true, files: proc.sandboxedFiles || !manifest.permissions?.includes("filesystem") };
      }
      for (const program of manifest.programs) this.registerProgram(manifest, program, dataDir);
      record.status = "active";
    } catch (err) {
      // Registering failed after the process started (a tool name already taken): end it and drop what it added.
      if (started && !this.active.some((a) => a.proc === started)) {
        await started.stop();
        for (const [name, tool] of this.tools) if (tool.pluginId === manifest.id) this.tools.delete(name);
      }
      record.status = "error";
      record.error = err instanceof Error ? err.message : String(err);
      console.warn(`[plugins] ${manifest.id} failed to activate: ${record.error}`);
    }
  }

  private contextFor(manifest: PluginManifest, dataDir: string): PluginContext {
    const prefix = `[plugin:${manifest.id}]`;
    return {
      pluginId: manifest.id,
      dataDir,
      settings: this.config.plugins[manifest.id]?.settings ?? {},
      log: {
        info: (m, d) => console.log(prefix, m, d ?? ""),
        warn: (m, d) => console.warn(prefix, m, d ?? ""),
        error: (m, d) => console.error(prefix, m, d ?? ""),
      },
      registerProviderFactory: (factory) => this.registry.registerFactory(factory),
      registerCategory: (category) => {
        if (!this.categories.some((c) => c.id === category.id)) this.categories.push(category);
      },
      registerTool: (tool) => {
        if (this.tools.has(tool.name)) throw new Error(`Tool "${tool.name}" is already registered`);
        this.tools.set(tool.name, { ...tool, pluginId: manifest.id });
      },
    };
  }

  /**
   * Turns a declared program into a tool. It always needs the user's
   * approval (plugin tools are "exec" risk), runs without a shell, and
   * either waits for it (with a time limit) or just starts it (an app with
   * a window, `timeoutSeconds: 0`).
   */
  private registerProgram(manifest: PluginManifest, program: PluginProgram, dataDir: string): void {
    const name = `${manifest.id.replace(/-/g, "_")}_${program.id}`;
    if (this.tools.has(name)) return;
    this.tools.set(name, {
      pluginId: manifest.id,
      name,
      description: `${program.description} (Starts ${program.name} on the user's computer; they approve first.)`,
      inputSchema: {
        type: "object",
        properties: {
          ...(program.extraArgs ? { args: { type: "array", items: { type: "string" }, description: "Extra command-line arguments." } } : {}),
          cwd: { type: "string", description: "Folder to run in (absolute). Default: the plugin's data folder." },
        },
      },
      run: (input, signal) =>
        new Promise((resolveRun, reject) => {
          const extra = program.extraArgs && Array.isArray(input.args) ? input.args.map(String) : [];
          const cwd = typeof input.cwd === "string" && input.cwd ? input.cwd : dataDir;
          const detached = program.timeoutSeconds === 0;
          const child = spawn(program.command, [...program.args, ...extra], { cwd, windowsHide: !detached, detached, stdio: detached ? "ignore" : "pipe" });
          child.on("error", (err) => reject(new Error(`Could not start ${program.name}: ${err.message}`)));
          if (detached) {
            child.unref();
            child.on("spawn", () => resolveRun(`${program.name} started.`));
            return;
          }
          let out = "";
          child.stdout?.on("data", (b: Buffer) => (out = (out + b.toString()).slice(-20_000)));
          child.stderr?.on("data", (b: Buffer) => (out = (out + b.toString()).slice(-20_000)));
          const timer = setTimeout(() => child.kill(), program.timeoutSeconds * 1000);
          signal.addEventListener("abort", () => child.kill(), { once: true });
          child.on("close", (code) => {
            clearTimeout(timer);
            resolveRun(`${out.trim() || "(no output)"}\n\n[${program.name} exited with code ${code}]`);
          });
        }),
    });
  }

  /**
   * Everything active plugins add to the interface.
   *
   * @returns Pages, panels, styles and composer buttons, each with its plugin id.
   */
  ui(): {
    pages: Array<{ pluginId: string; id: string; title: string; icon?: string; file: string; layout: "page" | "app"; uses: string[] }>;
    panels: Array<{ pluginId: string; id: string; title: string; file: string; uses: string[] }>;
    surfaces: Array<{ pluginId: string; id: string; title: { he: string; en: string }; kinds: string[]; fileTypes: string[]; card?: string; panel: string; phone: "edit" | "view+ask" | "open-on-pc"; uses: string[] }>;
    styles: Array<{ pluginId: string; file: string }>;
    composerActions: Array<{ pluginId: string; id: string; label: string; prompt: string }>;
  } {
    const active = this.plugins.filter((p) => p.status === "active" && p.manifest.ui);
    const each = <T>(pick: (p: LoadedPlugin) => T[]) => active.flatMap((p) => pick(p).map((x) => ({ pluginId: p.manifest.id, ...x })));
    return {
      pages: each((p) => p.manifest.ui!.pages.map((x) => ({ ...x, uses: p.manifest.uses }))),
      panels: each((p) => p.manifest.ui!.panels.map((x) => ({ ...x, uses: p.manifest.uses }))),
      surfaces: each((p) => p.manifest.ui!.surfaces.map((x) => ({ ...x, uses: p.manifest.uses }))),
      styles: each((p) => p.manifest.ui!.styles.map((file) => ({ file }))),
      composerActions: each((p) => p.manifest.ui!.composerActions),
    };
  }

  /**
   * A file inside a plugin's folder, for its pages and styles.
   *
   * @param id - Plugin id.
   * @param rel - Path inside the folder.
   * @returns The absolute path, or `undefined` if the plugin is unknown or the path leaves its folder.
   */
  fileOf(id: string, rel: string): string | undefined {
    const p = this.plugins.find((x) => x.manifest.id === id && x.status === "active");
    if (!p) return undefined;
    const full = resolve(p.dir, rel);
    return full.startsWith(resolve(p.dir) + sep) ? full : undefined;
  }

  /**
   * Installs a plugin from a Git repository (GitHub, GitLab, …) into the
   * user's plugin folder and loads it. The user sees its permissions in the
   * list and can turn it off.
   *
   * @param source - `https://…` Git URL, or `owner/repo` for GitHub.
   * @param into - The user's plugin folder.
   * @param beforeLoad - Runs before it loads (the server marks it off until the user turns it on).
   * @returns The plugin's id.
   */
  async install(source: string, into: string, beforeLoad?: (id: string) => Promise<void>): Promise<string> {
    const url = /^[\w.-]+\/[\w.-]+$/.test(source) ? `https://github.com/${source}.git` : source;
    if (!/^https:\/\/[\w.-]+\/[\w./-]+$/.test(url)) throw new Error("Give an https Git address, or owner/repo for GitHub.");
    await mkdir(into, { recursive: true });
    const folder = join(into, `install-${Date.now()}`);
    await new Promise<void>((ok, fail) => {
      const git = spawn("git", ["clone", "--depth", "1", url, folder], { windowsHide: true });
      let err = "";
      git.stderr.on("data", (b: Buffer) => (err += b.toString()));
      git.on("error", () => fail(new Error("Git is not installed. Install it (Settings → Tools, or the install_tool tool) and try again.")));
      git.on("close", (code) => (code === 0 ? ok() : fail(new Error(`git clone failed: ${err.trim().split("\n").pop()}`))));
    });
    let manifest: PluginManifest;
    try {
      manifest = PluginManifestSchema.parse(JSON.parse(await readFile(join(folder, "kesher-plugin.json"), "utf8")));
    } catch (err) {
      await rm(folder, { recursive: true, force: true });
      throw new Error(`That repository is not a KesherAI plugin (kesher-plugin.json is missing or invalid): ${(err as Error).message}`);
    }
    const final = join(into, manifest.id);
    if (this.plugins.some((p) => p.manifest.id === manifest.id) || existsSync(final)) {
      await rm(folder, { recursive: true, force: true });
      throw new Error(`A plugin with the id "${manifest.id}" is already installed.`);
    }
    const { rename } = await import("node:fs/promises");
    await rename(folder, final);
    await this.keeper?.forget(manifest.id);
    await beforeLoad?.(manifest.id);
    await this.loadOne(final);
    return manifest.id;
  }

  /**
   * Puts an already verified plugin folder (from the store) in place and loads it. A plugin that is already installed
   * is replaced (an update); a new one starts turned off.
   *
   * @param staged - Folder holding the unpacked plugin.
   * @param id - Plugin id (from its checked manifest).
   * @param into - The user's plugin folder.
   * @param beforeLoad - Runs before it loads (the server marks it off, or keeps the old on/off choice).
   * @param update - Replace an installed copy (only one in the user's folder).
   */
  async installStaged(staged: string, id: string, into: string, beforeLoad: (id: string) => Promise<void>, update: boolean): Promise<void> {
    const final = join(into, id);
    const have = this.plugins.find((p) => p.manifest.id === id);
    if (have && !update) throw new Error(`A plugin with the id "${id}" is already installed.`);
    if (have && !resolve(have.dir).startsWith(resolve(into) + sep)) throw new Error("This plugin ships with KesherAI and is updated with the app.");
    if (!have && existsSync(final)) throw new Error(`A plugin with the id "${id}" is already installed.`);
    const { rename } = await import("node:fs/promises");
    // What was agreed to was the old files.
    await this.keeper?.forget(id);
    await beforeLoad(id);
    await this.reload(async () => {
      await rm(final, { recursive: true, force: true });
      await rename(staged, final);
    });
  }

  /**
   * Removes a plugin the user installed (only from their plugin folder).
   *
   * @param id - Plugin id.
   * @param userDir - The user's plugin folder.
   */
  async uninstall(id: string, userDir: string): Promise<void> {
    const p = this.plugins.find((x) => x.manifest.id === id);
    if (!p) throw new Error("No such plugin.");
    if (!resolve(p.dir).startsWith(resolve(userDir) + sep)) throw new Error("This plugin ships with KesherAI and cannot be removed; turn it off instead.");
    await this.keeper?.forget(id);
    await this.reload(async () => rm(p.dir, { recursive: true, force: true }));
  }

  /**
   * Unloads every plugin and loads them again (after enabling, disabling or removing one).
   *
   * @param between - Runs while nothing is loaded.
   */
  async reload(between?: () => Promise<unknown>): Promise<void> {
    await this.deactivateAll();
    this.tools.clear();
    this.categories.length = 0;
    this.plugins.length = 0;
    await between?.();
    await this.loadAll(this.roots);
  }

  /** Calls every active plugin's `deactivate` (in its own process: it is asked to, then ended). */
  async deactivateAll(): Promise<void> {
    for (const { id, plugin, proc } of this.active.splice(0)) {
      if (proc) await proc.stop();
      else await Promise.resolve(plugin?.deactivate?.()).catch((err) => console.warn(`[plugins] ${id} deactivate failed`, err));
    }
  }
}
