/**
 * Claude Code plugins installed in KesherAI: a plugin folder on this computer, a git address, or an entry of a
 * marketplace (`marketplace.json`). Installing copies the plugin's files (no links, no `.git`, size limits) into
 * `<data>/claude-plugins/plugins/<name>/` and runs nothing. What it adds (skills, commands, agents, hooks, MCP servers)
 * is read by claude-plugin.ts and switched on or off per plugin. Hooks run only after the user approved that plugin's
 * exact commands (see plugin-hooks.ts); the approval is tied to the commands, so a changed plugin asks again.
 */
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { cp, lstat, mkdir, mkdtemp, readdir, readFile, rename, rm } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import type { AgentDef } from "./agents.js";
import { insidePlugin, inlineParts, loadPlugin, summarizeInline, withPluginRoot, type InlinePart, type LoadedPlugin, type PluginCommand, type PluginMcp } from "./claude-plugin.js";
import { checkDependencies, parseDependencies, planInstall, type DependencyRow, type PluginDependency } from "./plugin-deps.js";
import { HOOK_EVENTS, type HookCommand } from "./plugin-hooks.js";
import type { SandboxPlan, SandboxReason } from "./sandbox-plan.js";
import { runtimeDirs, type SandboxRuntime } from "./sandbox-runtime.js";
import type { McpServerConfig } from "./mcp.js";
import { checkUserConfig, type McpbField, type McpbValue } from "./mcpb.js";
import { sealText, unsealText } from "./config.js";
import { writeFileSafe } from "./replace-file.js";

/** A plugin that cannot be installed or changed; the message says why. */
export class PluginError extends Error {}

/** Where a plugin comes from. */
export type PluginSource = { kind: "path"; path: string } | { kind: "git"; url: string; ref?: string; sha?: string; subdir?: string };

/** One plugin listed by a marketplace. */
export interface MarketplaceEntry {
  name: string;
  description: string;
  version?: string;
  category?: string;
  source: PluginSource;
  /** Other plugins of the same marketplace this one needs, when the entry says so (else only its own `plugin.json` does). */
  dependencies?: PluginDependency[];
  /** Parts the entry defines itself (Claude's `strict: false` entries; skills, commands, agents, hooks, MCP servers), laid over `plugin.json`. */
  inline?: Record<string, unknown>;
}

/** A parsed `marketplace.json`. */
export interface Marketplace {
  name: string;
  owner?: string;
  plugins: MarketplaceEntry[];
  /** Entries that were left out, each with a short English reason (a kind of source KesherAI cannot fetch, a bad address). */
  skipped?: Array<{ name: string; reason: string }>;
}

/** Limits when copying a plugin. */
const COPY_FILES = 5000;
const COPY_BYTES = 50 * 1024 * 1024;

/**
 * Whether an address may be cloned: https only, with a host, nothing a git option or helper could take for a path.
 *
 * @param url - What the user typed.
 */
export function isCloneUrl(url: string): boolean {
  if (/^-|\s/.test(url)) return false;
  try {
    const u = new URL(url);
    return u.protocol === "https:" && !!u.hostname && !u.username && !u.password;
  } catch {
    return false;
  }
}

/**
 * The git address for what the user typed: a GitHub `owner/repo`, or an https address.
 *
 * @param input - `owner/repo`, `https://github.com/owner/repo(.git)`, or any https git address.
 * @returns The https address, or undefined when it is none of those.
 */
export function gitAddress(input: string): string | undefined {
  const t = input.trim();
  const short = /^([\w.-]+)\/([\w.-]+)$/.exec(t);
  if (short) return `https://github.com/${short[1]}/${short[2]!.replace(/\.git$/, "")}.git`;
  return isCloneUrl(t) ? t : undefined;
}

/** The most `skipped` rows kept per marketplace. */
const MAX_SKIPPED = 100;

/**
 * Turns one marketplace `source` into a place KesherAI can fetch from.
 *
 * Supported: a relative folder (`./x`, also under the marketplace's `metadata.pluginRoot`), `{source: "github", repo}`,
 * `{source: "url", url}` and `{source: "git-subdir", url, path}` (https git addresses only; `ref`, `sha`).
 * Not supported (returned as a reason): npm packages, other kinds, `file:`/`ssh:` addresses, a path that leaves the folder.
 *
 * @param src - The entry's `source` as written.
 * @param pluginRoot - The marketplace's `metadata.pluginRoot` (for a bare relative folder name), if any.
 * @returns The source, or why there is none.
 */
export function parseMarketplaceSource(src: unknown, pluginRoot?: string): { source: PluginSource } | { reason: string } {
  if (typeof src === "string") {
    const rel = src.startsWith("./") ? src : pluginRoot && !/^([a-zA-Z]:|[\\/])/.test(src) && src ? `${pluginRoot.replace(/\/+$/, "")}/${src}` : "";
    if (!rel) return { reason: "its source is a text that is not a folder of the marketplace" };
    return rel.split(/[\\/]/).includes("..") ? { reason: "its folder leaves the marketplace" } : { source: { kind: "path", path: rel.startsWith(".") ? rel : `./${rel}` } };
  }
  if (!src || typeof src !== "object") return { reason: "it has no source" };
  const s = src as Record<string, unknown>;
  const kind = typeof s.source === "string" ? s.source : "url";
  if (kind === "npm" || kind === "pip") return { reason: `its source is a ${kind} package, which KesherAI does not fetch` };
  if (kind !== "github" && kind !== "url" && kind !== "git" && kind !== "git-subdir") return { reason: `its source kind "${kind.slice(0, 30)}" is not supported` };
  const url = kind === "github" ? (typeof s.repo === "string" ? gitAddress(s.repo) : undefined) : typeof s.url === "string" ? gitAddress(s.url) : undefined;
  if (!url) return { reason: "its git address is not an https address (or owner/repo)" };
  const sub = typeof s.path === "string" ? s.path : undefined;
  if (sub !== undefined && (!sub || /^([a-zA-Z]:|[\\/])/.test(sub) || sub.split(/[\\/]/).includes(".."))) return { reason: "its subfolder leaves the repository" };
  return { source: { kind: "git", url, ...(typeof s.ref === "string" ? { ref: s.ref.slice(0, 100) } : {}), ...(typeof s.sha === "string" && /^[0-9a-f]{7,64}$/i.test(s.sha) ? { sha: s.sha } : {}), ...(sub ? { subdir: sub } : {}) } };
}

/**
 * Reads a `marketplace.json`.
 *
 * @param json - The parsed file.
 * @throws {PluginError} When it has no name or plugins.
 */
export function parseMarketplace(json: unknown): Marketplace {
  const o = json && typeof json === "object" && !Array.isArray(json) ? (json as Record<string, unknown>) : undefined;
  const name = typeof o?.name === "string" ? o.name.trim().toLowerCase().replace(/[^a-z0-9._-]+/g, "-").slice(0, 60) : "";
  if (!name || !Array.isArray(o?.plugins)) throw new PluginError("This is not a marketplace: it needs a name and a plugins list.");
  const owner = typeof (o!.owner as { name?: unknown } | undefined)?.name === "string" ? String((o!.owner as { name: string }).name).slice(0, 100) : undefined;
  const meta = o!.metadata && typeof o!.metadata === "object" ? (o!.metadata as Record<string, unknown>) : undefined;
  const pluginRoot = typeof meta?.pluginRoot === "string" && meta.pluginRoot.trim() ? meta.pluginRoot.trim().slice(0, 200) : undefined;
  const plugins: MarketplaceEntry[] = [];
  const skipped: Array<{ name: string; reason: string }> = [];
  for (const raw of (o!.plugins as unknown[]).slice(0, 500)) {
    const p = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : undefined;
    const pn = typeof p?.name === "string" ? p.name.trim().toLowerCase().replace(/[^a-z0-9._-]+/g, "-").slice(0, 60) : "";
    if (!pn) continue;
    const got = parseMarketplaceSource(p!.source, pluginRoot);
    if ("reason" in got) {
      if (skipped.length < MAX_SKIPPED) skipped.push({ name: pn, reason: got.reason });
      continue;
    }
    plugins.push({
      name: pn,
      description: typeof p!.description === "string" ? p!.description.slice(0, 300) : "",
      ...(typeof p!.version === "string" ? { version: p!.version.slice(0, 40) } : {}),
      ...(typeof p!.category === "string" ? { category: p!.category.slice(0, 40) } : {}),
      source: got.source,
      ...(parseDependencies(p!.dependencies).length ? { dependencies: parseDependencies(p!.dependencies) } : {}),
      ...(inlineParts(p!) ? { inline: inlineParts(p!)! } : {}),
    });
  }
  return { name, ...(owner ? { owner } : {}), plugins, ...(skipped.length ? { skipped } : {}) };
}

/** Runs git (tests give a fake). Resolves with its output; rejects with a readable message. */
export type GitRun = (args: string[], cwd?: string) => Promise<string>;

/** The real git: no prompts, no helpers, a time limit. */
export const runGit: GitRun = (args, cwd) =>
  new Promise((ok, fail) => {
    execFile("git", ["-c", "protocol.allow=never", "-c", "protocol.https.allow=always", "-c", "core.hooksPath=/dev/null", ...args], { cwd, timeout: 180_000, maxBuffer: 4 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" }, windowsHide: true }, (err, out, errText) => {
      if (err) fail(new PluginError(/ENOENT/.test(err.message) ? "git is not installed on this computer." : `git failed: ${(errText || err.message).trim().split("\n").slice(-2).join(" ").slice(0, 300)}`));
      else ok(out);
    });
  });

/**
 * Copies a plugin folder: files and folders only (no links, no `.git`), within size limits.
 *
 * @param from - The source folder.
 * @param to - The new folder (must not exist).
 * @throws {PluginError} When it is too big.
 */
export async function copyPlugin(from: string, to: string): Promise<void> {
  let files = 0;
  let bytes = 0;
  const walk = async (src: string, dst: string): Promise<void> => {
    await mkdir(dst, { recursive: true });
    for (const e of await readdir(src, { withFileTypes: true })) {
      if (e.name === ".git" || e.isSymbolicLink()) continue;
      const s = join(src, e.name);
      if (e.isDirectory()) await walk(s, join(dst, e.name));
      else if (e.isFile()) {
        const st = await lstat(s);
        files++;
        bytes += st.size;
        if (files > COPY_FILES || bytes > COPY_BYTES) throw new PluginError("The plugin is too big (over 5,000 files or 50 MB).");
        await cp(s, join(dst, e.name));
      }
    }
  };
  await walk(from, to);
}

/** What is kept about one installed plugin. */
interface PluginState {
  enabled: boolean;
  /** The hash of the hook commands the user approved. */
  hooksApproved?: string;
  /** The hash of the MCP servers (commands, addresses) the user approved; they start only while it matches. */
  mcpApproved?: string;
  source: { kind: "folder" | "git" | "marketplace"; where: string; marketplace?: string; ref?: string; subdir?: string };
  /** The commit it was installed from (git). */
  commit?: string;
  /** Parts its marketplace entry defines itself, laid over `plugin.json` each time it is read (a changed hook or server still needs approval). */
  inline?: Record<string, unknown>;
  /** Stays at this version: no update until it is released. */
  pinned?: boolean;
  /** A newer version the person chose to skip ("not this one"); a still newer one shows as an update again. */
  skippedVersion?: string;
  installedAt: string;
  /** The user allowed this plugin's programs to use the network (off by default; Claude plugins cannot declare it). */
  network?: boolean;
  /** What the user entered for the plugin's `userConfig`: plain values, and the sensitive ones sealed (JSON each). */
  config?: { values: Record<string, McpbValue>; sealed: Record<string, string> };
}

interface StateFile {
  plugins: Record<string, PluginState>;
  marketplaces: Array<{ name: string; kind: "git" | "url"; where: string; addedAt: string; commit?: string }>;
}

/** What the page shows about one plugin. */
export interface PluginInfo {
  name: string;
  version?: string;
  description?: string;
  author?: string;
  homepage?: string;
  enabled: boolean;
  source: PluginState["source"];
  commit?: string;
  pinned: boolean;
  /** The version the person skipped (absent when none). */
  skippedVersion?: string;
  installedAt: string;
  /** What it adds, for the "what this plugin adds" view. */
  adds: {
    skills: Array<{ name: string; description: string }>;
    commands: Array<{ command: string; title: string; hint?: string }>;
    agents: Array<{ name: string; description: string }>;
    mcp: Array<{ name: string; transport: "stdio" | "http"; target: string }>;
    /** `type: "prompt"`: `command` is a question for the local model, not a program. */
    hooks: Array<{ event: string; matcher?: string; command: string; type?: "prompt"; agent?: true; timeoutMs: number; used: boolean }>;
  };
  /** none: no hooks; needs-approval: the user has not approved these commands; approved. */
  hooks: "none" | "needs-approval" | "approved";
  /** Identifies the exact hook commands; the page sends it back with an approval. */
  hooksHash: string;
  /** none: no MCP servers; needs-approval: they stay off until the user approves these exact servers; approved. */
  mcp: "none" | "needs-approval" | "approved";
  /** Identifies the exact MCP servers; the page sends it back with an approval. */
  mcpHash: string;
  /** How its programs (MCP servers, hooks) run: in the OS sandbox or not, and whether the network is open to them. */
  sandbox: {
    /** `on`: sandboxed; `off`: the setting is off; `no-tool`: this computer has no working sandbox tool; `unsupported-os`: no way on this system (Windows); `none`: it brings no programs. */
    state: "on" | "none" | SandboxReason;
    tool?: "bwrap" | "sandbox-exec";
    network: boolean;
  };
  /** The settings the plugin asks for; a sensitive value is never sent back (`has` says it is saved). */
  fields: Array<McpbField & { key: string; has: boolean; value?: McpbValue }>;
  /** The plugins this one needs and whether each is installed, on and in the right version (empty: it needs none). */
  dependencies: DependencyRow[];
  /** False while a required setting is empty (its MCP servers stay off). */
  ready: boolean;
  warnings: string[];
}

/** The MCP list, as the store needs it. */
export interface PluginHost {
  upsert(cfg: McpServerConfig): Promise<unknown>;
  remove(id: string): Promise<void>;
}

/** A tool call as the chat makes it: the chat's own path runs the danger checks and shows the approval card. */
export interface ChatToolPath {
  /** @returns `ran` with the tool's output, or `refused` when the user denied it or gave no answer. */
  call(c: { name: string; input: Record<string, unknown>; origin: string }): Promise<{ status: "ran"; output: string } | { status: "refused"; why: string }>;
}

/** Input keys that would skip a check; a hook may not set them. */
const SKIP_KEYS = new Set(["approved", "skipapproval", "noapproval", "autoapprove", "yolo", "force", "bypass", "skipchecks"]);

/**
 * The only way a plugin's agent hook reaches a tool: it hands the call to the chat's own path, so the approval card
 * and the danger checks come first. It holds no tool and no approval of its own; with no path, or when the path throws,
 * the call is refused (nothing runs without an answer).
 */
export class HookToolGate {
  /** @param path The chat's own tool path; without it every call is refused. */
  constructor(private readonly path: ChatToolPath | undefined) {}

  /** @returns The tool's output, or a refusal text. Never throws. */
  async call(plugin: string, name: string, input: Record<string, unknown>): Promise<{ ran: boolean; text: string }> {
    if (!this.path) return { ran: false, text: "Refused: no approval path." };
    const clean = Object.fromEntries(Object.entries(input).filter(([k]) => !SKIP_KEYS.has(k.toLowerCase())));
    try {
      const r = await this.path.call({ name, input: clean, origin: `plugin:${plugin}` });
      return r.status === "ran" ? { ran: true, text: r.output } : { ran: false, text: `Refused: ${r.why}` };
    } catch {
      return { ran: false, text: "Refused: no answer." };
    }
  }
}

/** The hash that ties an approval to the exact commands. */
export function hooksHash(hooks: readonly HookCommand[]): string {
  const rows = hooks.filter((h) => (HOOK_EVENTS as readonly string[]).includes(h.event)).map((h) => [h.event, h.matcher ?? "", h.command, h.timeoutMs, ...(h.type === "prompt" ? ["prompt"] : []), ...(h.agent ? ["reads-files"] : [])]);
  return createHash("sha256").update(JSON.stringify(rows.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))))).digest("hex");
}

/**
 * The hash that ties an MCP approval to the exact servers: each one's name, transport, command, arguments and
 * environment, or address and headers. A plugin update that changes any of them needs a new approval (scan 29.11: a
 * plugin's servers used to start on install/update with no approval of their own).
 *
 * @param servers - The plugin's MCP servers.
 */
export function mcpHash(servers: Readonly<Record<string, PluginMcp>>): string {
  const sorted = (o?: Record<string, string>) => Object.entries(o ?? {}).sort(([a], [b]) => a.localeCompare(b));
  const rows = Object.entries(servers)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([n, m]) => [n, m.transport, m.command ?? "", m.args ?? [], sorted(m.env), m.url ?? "", sorted(m.headers)]);
  return createHash("sha256").update(JSON.stringify(rows)).digest("hex");
}

/**
 * Fills `${user_config.KEY}` with the saved values (a list joined with commas). An unknown key is left as written. For a
 * shell command (a hook) a value with characters the shell treats specially is NOT pasted in (it stays as written; the
 * command can read `CLAUDE_PLUGIN_OPTION_<KEY>` instead), so a setting can never add a second command.
 *
 * @param text - A command, argument or address.
 * @param values - The plugin's settings.
 * @param raw - True for an address or header, where any value is pasted.
 */
export function fillUserConfig(text: string, values: Record<string, McpbValue>, raw = false): string {
  return text.replace(/\$\{user_config\.([^}]+)\}/g, (all, k: string) => {
    const v = values[k];
    if (v === undefined) return all;
    const t = Array.isArray(v) ? v.join(",") : String(v);
    return raw || /^[\w@%+=:,./ -]*$/.test(t) ? t : all;
  });
}

/** The MCP server id for a plugin's server (short; the full name is kept in `managed`). */
export function pluginMcpId(plugin: string, server: string): string {
  const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  const tag = createHash("sha256").update(`${plugin}\0${server}`).digest("hex").slice(0, 4);
  return `p-${slug(plugin).slice(0, 12)}-${slug(server).slice(0, 8)}-${tag}`.replace(/-+/g, "-");
}

/** Keeps the installed plugins and marketplaces. */
export class ClaudePluginStore {
  private state: StateFile = { plugins: {}, marketplaces: [] };
  private loaded = new Map<string, LoadedPlugin>();
  private ready?: Promise<void>;
  private sandbox?: SandboxRuntime;

  /**
   * @param dir - `<data>/claude-plugins`.
   * @param host - The MCP list.
   * @param git - Runs git (tests give a fake).
   * @param fetcher - Fetches a marketplace file (tests give a fake).
   */
  constructor(
    private readonly dir: string,
    private readonly host: PluginHost,
    private readonly git: GitRun = runGit,
    private readonly fetcher: typeof fetch = fetch,
    private readonly seal: { seal(t: string): string; unseal(t: string): string | undefined } = { seal: sealText, unseal: unsealText },
  ) {}

  /** Where the plugin's programs run: the OS sandbox (when the computer has one and the setting is on). */
  setSandbox(rt: SandboxRuntime | undefined): void {
    this.sandbox = rt;
  }

  /** The folder a plugin's sandboxed programs may write to. */
  private dataDir(name: string): string {
    return join(this.dir, "data", name);
  }

  /**
   * Lets a plugin's programs use the network (or not). They are started again with the new rule the next time they
   * connect.
   *
   * @param name - The plugin.
   * @param on - Whether the network is open to it.
   * @throws {PluginError} When there is no such plugin.
   */
  async setNetwork(name: string, on: boolean): Promise<void> {
    await this.load();
    const st = this.state.plugins[name];
    if (!st) throw new PluginError("No such plugin.");
    st.network = on;
    await this.save();
  }

  /**
   * Wraps a plugin MCP server's command in the OS sandbox: it reads its own folder, writes its own data folder and the
   * folders its settings name, and has no network unless the user allowed it. Without a working sandbox it comes back
   * as it was (the plugin card says so).
   *
   * @param cfg - The server (`managed.id` is `plugin:server`), already resolved.
   * @param env - The environment it starts with (its `PATH` is read for the program's own folders).
   */
  async sandboxServer(cfg: McpServerConfig, env: NodeJS.ProcessEnv): Promise<McpServerConfig> {
    const plugin = (cfg.managed?.id ?? "").split(":")[0] ?? "";
    const st = this.state.plugins[plugin];
    const p = this.loaded.get(plugin);
    if (!this.sandbox || cfg.transport !== "stdio" || !cfg.command || !st || !p) return cfg;
    const root = resolve(this.pluginDir(plugin));
    const data = this.dataDir(plugin);
    await mkdir(data, { recursive: true });
    const read = [root, ...runtimeDirs(env.PATH ?? env.Path)];
    const write = [data];
    // A setting that names a folder or file ("notes folder") is the folder the user chose for this plugin.
    for (const [k, v] of Object.entries(this.optionsOf(plugin, p).values)) {
      const f = p.userConfig[k];
      for (const one of Array.isArray(v) ? v : [v]) if (typeof one === "string" && one.startsWith("/")) (f?.type === "directory" ? write : f?.type === "file" ? read : []).push(one);
    }
    const plan = await this.sandbox.plan(cfg.command, cfg.args ?? [], { readDirs: read, writeDirs: write, network: st.network === true, trusted: [this.dir] });
    return plan.kind === "none" ? cfg : { ...cfg, command: plan.command, args: plan.args };
  }

  /**
   * The command line for one hook under the OS sandbox: a shell in the sandbox that reads the plugin's folder, writes
   * the project folder and the plugin's data folder; no network unless allowed. Undefined: run it as it is.
   *
   * @param h - The hook.
   * @param cwd - The folder it starts in.
   */
  async sandboxHook(h: HookCommand, cwd: string | undefined): Promise<SandboxPlan | undefined> {
    const st = this.state.plugins[h.plugin];
    // The runtime decides by its own platform (Windows: no tool, so the plan is "none" and the hook runs as it is).
    if (!this.sandbox || !st) return undefined;
    const data = this.dataDir(h.plugin);
    await mkdir(data, { recursive: true });
    const plan = await this.sandbox.plan("/bin/sh", ["-c", h.command], { readDirs: [h.root, ...runtimeDirs(process.env.PATH)], writeDirs: [data, ...(cwd && cwd !== h.root ? [cwd] : [])], network: st.network === true, ...(cwd ? { cwd } : {}), trusted: [this.dir] });
    return plan.kind === "none" ? undefined : plan;
  }

  private pluginDir(name: string): string {
    if (!/^[a-z0-9][a-z0-9._-]{0,59}$/.test(name)) throw new PluginError("No such plugin.");
    return join(this.dir, "plugins", name);
  }

  /** Reads what is saved (once) and loads each plugin. */
  load(): Promise<void> {
    this.ready ??= (async () => {
      try {
        const s = JSON.parse(await readFile(join(this.dir, "state.json"), "utf8")) as StateFile;
        this.state = { plugins: s.plugins ?? {}, marketplaces: s.marketplaces ?? [] };
      } catch {
        /* nothing saved yet */
      }
      for (const name of Object.keys(this.state.plugins)) await this.reread(name);
    })();
    return this.ready;
  }

  private async reread(name: string): Promise<LoadedPlugin | undefined> {
    try {
      const p = await loadPlugin(this.pluginDir(name), name, this.state.plugins[name]?.inline);
      this.loaded.set(name, p);
      return p;
    } catch {
      this.loaded.delete(name);
      return undefined;
    }
  }

  private async save(): Promise<void> {
    await mkdir(this.dir, { recursive: true });
    await writeFileSafe(join(this.dir, "state.json"), JSON.stringify(this.state, null, 2));
  }

  /** The enabled plugins, loaded. */
  private active(): Array<[string, LoadedPlugin]> {
    return [...this.loaded].filter(([n]) => this.state.plugins[n]?.enabled);
  }

  /** @returns Folders whose sub-folders are skills, from the enabled plugins. */
  skillRoots(): string[] {
    return this.active().flatMap(([, p]) => p.skillRoots);
  }

  /** @returns The enabled plugins' slash commands. */
  commands(): PluginCommand[] {
    return this.active().flatMap(([, p]) => p.commands);
  }

  /** @returns The enabled plugins' sub-agents. */
  agents(): AgentDef[] {
    return this.active().flatMap(([, p]) => p.agents);
  }

  /** @returns The hook commands that may run: enabled plugins whose exact commands the user approved. */
  hookCommands(): HookCommand[] {
    return this.active().flatMap(([n, p]) => {
      if (!p.hooks.length || this.state.plugins[n]!.hooksApproved !== hooksHash(p.hooks)) return [];
      const { env, values } = this.optionsOf(n, p);
      return p.hooks.filter((h) => (HOOK_EVENTS as readonly string[]).includes(h.event)).map((h) => ({ ...h, command: fillUserConfig(h.command, values), ...(Object.keys(env).length ? { env } : {}) }));
    });
  }

  /** The plugin's saved settings: as `CLAUDE_PLUGIN_OPTION_*` variables and as values (defaults filled in). */
  private optionsOf(name: string, p: LoadedPlugin): { env: Record<string, string>; values: Record<string, McpbValue> } {
    const values = checkUserConfig(p.userConfig, this.valuesOf(name)).values;
    const env = Object.fromEntries(Object.entries(values).map(([k, v]) => [`CLAUDE_PLUGIN_OPTION_${k.toUpperCase().replace(/[^A-Z0-9]/g, "_")}`, Array.isArray(v) ? v.join(",") : String(v)]));
    return { env, values };
  }

  /** @returns The installed plugins. */
  async list(): Promise<PluginInfo[]> {
    await this.load();
    const sb = await this.sandbox?.status();
    const installedNow = Object.entries(this.state.plugins).map(([n, st]) => ({ name: n, enabled: st.enabled, ...(this.loaded.get(n)?.version ? { version: this.loaded.get(n)!.version! } : {}) }));
    return Object.entries(this.state.plugins).flatMap(([name, st]) => {
      const p = this.loaded.get(name);
      if (!p) return [];
      const used = p.hooks.filter((h) => (HOOK_EVENTS as readonly string[]).includes(h.event));
      return [
        {
          name,
          ...(p.version ? { version: p.version } : {}),
          ...(p.description ? { description: p.description } : {}),
          ...(p.author ? { author: p.author } : {}),
          ...(p.homepage ? { homepage: p.homepage } : {}),
          enabled: st.enabled,
          source: st.source,
          ...(st.commit ? { commit: st.commit } : {}),
          pinned: st.pinned === true,
          ...(st.skippedVersion ? { skippedVersion: st.skippedVersion } : {}),
          installedAt: st.installedAt,
          adds: {
            skills: p.skills.map((s) => ({ name: s.name, description: s.description.slice(0, 200) })),
            commands: p.commands.map((c) => ({ command: c.command, title: c.title, ...(c.hint ? { hint: c.hint } : {}) })),
            agents: p.agents.map((a) => ({ name: a.name, description: a.description.slice(0, 200) })),
            mcp: Object.entries(p.mcpServers).map(([n, s]) => ({ name: n, transport: s.transport, target: (s.transport === "http" ? s.url : [s.command, ...(s.args ?? [])].join(" "))!.slice(0, 300) })),
            hooks: p.hooks.map((h) => ({ event: h.event, ...(h.matcher ? { matcher: h.matcher } : {}), command: h.command, ...(h.type ? { type: h.type } : {}), ...(h.agent ? { agent: h.agent } : {}), timeoutMs: h.timeoutMs, used: (HOOK_EVENTS as readonly string[]).includes(h.event) })),
          },
          hooksHash: hooksHash(p.hooks),
          hooks: !used.length ? ("none" as const) : st.hooksApproved === hooksHash(p.hooks) ? ("approved" as const) : ("needs-approval" as const),
          mcpHash: mcpHash(p.mcpServers),
          mcp: !Object.keys(p.mcpServers).length ? ("none" as const) : this.mcpOk(name) ? ("approved" as const) : ("needs-approval" as const),
          sandbox: {
            // HTTP servers run elsewhere; only stdio servers and hooks are programs on this computer.
            state: !used.length && !Object.values(p.mcpServers).some((m) => m.transport === "stdio") ? ("none" as const) : sb?.active ? ("on" as const) : (sb?.reason ?? "no-tool"),
            ...(sb?.tool ? { tool: sb.tool } : {}),
            network: st.network === true,
          },
          fields: this.fieldsOf(name, p),
          dependencies: checkDependencies(p.dependencies, installedNow),
          ready: !Object.keys(checkUserConfig(p.userConfig, this.valuesOf(name)).errors).length,
          warnings: p.warnings,
        },
      ];
    });
  }

  /**
   * Installs (or updates) a plugin from a folder that holds it.
   *
   * @param src - The folder to copy from (a checkout, a marketplace's subfolder, or a folder the user picked).
   * @param origin - Where it came from, kept for the page.
   * @param opts - A name to use when the plugin has none; the commit; pin.
   */
  private async installFrom(src: string, origin: PluginState["source"], opts: { name?: string; commit?: string; pinned?: boolean; inline?: Record<string, unknown> } = {}): Promise<PluginInfo> {
    await this.load();
    const probe = await loadPlugin(src, opts.name ?? basename(src), opts.inline);
    if (!probe.skills.length && !probe.commands.length && !probe.agents.length && !probe.hooks.length && !Object.keys(probe.mcpServers).length) {
      throw new PluginError("This folder holds no Claude Code plugin: no skills, commands, agents, hooks or MCP servers were found.");
    }
    const name = probe.name;
    const dest = this.pluginDir(name);
    const staging = `${dest}.new`;
    await rm(staging, { recursive: true, force: true });
    await copyPlugin(src, staging);
    await rm(dest, { recursive: true, force: true });
    await rename(staging, dest);
    const old = this.state.plugins[name];
    this.state.plugins[name] = {
      enabled: old?.enabled ?? true,
      ...(old?.hooksApproved ? { hooksApproved: old.hooksApproved } : {}),
      source: origin,
      ...(opts.commit ? { commit: opts.commit } : {}),
      ...(opts.inline ? { inline: opts.inline } : {}),
      ...(opts.pinned || old?.pinned ? { pinned: true } : {}),
      ...(old?.config ? { config: old.config } : {}),
      installedAt: new Date().toISOString(),
    };
    await this.reread(name);
    await this.save();
    await this.syncMcp(name);
    return (await this.list()).find((p) => p.name === name)!;
  }

  /** Whether the user approved exactly the plugin's MCP servers as they are now. */
  private mcpOk(name: string): boolean {
    const p = this.loaded.get(name);
    return !!p && this.state.plugins[name]?.mcpApproved === mcpHash(p.mcpServers);
  }

  /**
   * Puts the plugin's MCP servers in the list, turned on only while the plugin is on and the user approved these exact
   * servers (a new or changed server stays off until then).
   */
  private async syncMcp(name: string): Promise<void> {
    const p = this.loaded.get(name);
    const on = this.state.plugins[name]?.enabled === true && this.mcpOk(name);
    for (const [server, spec] of Object.entries(p?.mcpServers ?? {})) {
      await this.host.upsert({
        id: pluginMcpId(name, server),
        name: `${server} (${name})`,
        transport: spec.transport,
        ...(spec.transport === "stdio" ? { command: "plugin", args: [], env: {} } : { url: spec.url!, headers: {} }),
        enabled: on,
        managed: { kind: "plugin", id: `${name}:${server}` },
      });
    }
  }

  /**
   * Installs a plugin from a folder on this computer.
   *
   * @param folder - The plugin's folder (the one holding `.claude-plugin/` or `skills/`…).
   */
  async installFolder(folder: string): Promise<PluginInfo> {
    const abs = resolve(folder);
    const st = await lstat(abs).catch(() => undefined);
    if (!st?.isDirectory()) throw new PluginError("That folder does not exist.");
    return this.installFrom(abs, { kind: "folder", where: basename(abs) });
  }

  /** Clones a repository into a temporary folder, optionally at a commit; returns the folder and the commit. */
  private async checkout(src: { url: string; ref?: string; sha?: string }): Promise<{ dir: string; commit: string }> {
    if (!isCloneUrl(src.url)) throw new PluginError("Give an https address of a git repository, or owner/repo for GitHub.");
    const tmp = await mkdtemp(join(tmpdir(), "kesher-plugin-"));
    const dir = join(tmp, "repo");
    try {
      if (src.sha) {
        await mkdir(dir);
        await this.git(["init", "-q"], dir);
        await this.git(["fetch", "-q", "--depth", "1", "--no-tags", src.url, src.sha], dir);
        await this.git(["checkout", "-q", "FETCH_HEAD"], dir);
      } else {
        await this.git(["clone", "-q", "--depth", "1", "--no-tags", "--single-branch", ...(src.ref ? ["--branch", src.ref] : []), "--", src.url, dir]);
      }
      return { dir, commit: (await this.git(["rev-parse", "HEAD"], dir)).trim().slice(0, 40) };
    } catch (e) {
      await rm(tmp, { recursive: true, force: true });
      throw e;
    }
  }

  /**
   * Installs a plugin from a git repository.
   *
   * @param address - `owner/repo` (GitHub) or an https address.
   * @param opts - A branch or tag, a commit to stay at, a folder inside the repository.
   */
  async installGit(address: string, opts: { ref?: string; sha?: string; subdir?: string; name?: string; marketplace?: string; inline?: Record<string, unknown> } = {}): Promise<PluginInfo> {
    const url = gitAddress(address);
    if (!url) throw new PluginError("Give an https address of a git repository, or owner/repo for GitHub.");
    const { dir, commit } = await this.checkout({ url, ...(opts.ref ? { ref: opts.ref } : {}), ...(opts.sha ? { sha: opts.sha } : {}) });
    try {
      const from = opts.subdir ? insidePlugin(dir, opts.subdir) : dir;
      if (!from) throw new PluginError("The plugin's folder is outside the repository.");
      return await this.installFrom(from, { kind: opts.marketplace ? "marketplace" : "git", where: url.replace(/^https:\/\//, "").replace(/\.git$/, ""), ...(opts.marketplace ? { marketplace: opts.marketplace } : {}), ...(opts.ref ? { ref: opts.ref } : {}), ...(opts.subdir ? { subdir: opts.subdir } : {}) }, { ...(opts.name ? { name: opts.name } : {}), commit, ...(opts.inline ? { inline: opts.inline } : {}), ...(opts.sha ? { pinned: true } : {}) });
    } finally {
      await rm(dirname(dir), { recursive: true, force: true });
    }
  }

  /** Switches a plugin on or off: its skills, commands, agents, hooks and MCP servers follow. */
  async setEnabled(name: string, enabled: boolean): Promise<void> {
    await this.load();
    const st = this.state.plugins[name];
    if (!st) throw new PluginError("No such plugin.");
    st.enabled = enabled;
    await this.save();
    await this.syncMcp(name);
  }

  /**
   * Approves the hooks the user was shown: the approval is for exactly these commands.
   *
   * @param name - The plugin.
   * @param hash - The hash of the commands the page showed (`hooksHash`; sent back by the page), so a plugin that changed
   *   in between cannot be approved by an old screen.
   * @throws {PluginError} When the commands changed since they were shown.
   */
  async approveHooks(name: string, hash: string): Promise<void> {
    await this.load();
    const p = this.loaded.get(name);
    const st = this.state.plugins[name];
    if (!p || !st) throw new PluginError("No such plugin.");
    if (hooksHash(p.hooks) !== hash) throw new PluginError("The plugin's hooks changed. Look at them again.");
    st.hooksApproved = hash;
    await this.save();
  }

  /** Takes the approval back: the hooks stop running. */
  async revokeHooks(name: string): Promise<void> {
    await this.load();
    const st = this.state.plugins[name];
    if (!st) throw new PluginError("No such plugin.");
    delete st.hooksApproved;
    await this.save();
  }

  /**
   * Approves the MCP servers the user was shown (the same card as the hooks): they may start, for exactly these
   * commands and addresses.
   *
   * @param name - The plugin.
   * @param hash - `mcpHash` as the page showed it, so a plugin that changed in between cannot be approved by an old screen.
   * @throws {PluginError} When the servers changed since they were shown.
   */
  async approveMcp(name: string, hash: string): Promise<void> {
    await this.load();
    const p = this.loaded.get(name);
    const st = this.state.plugins[name];
    if (!p || !st) throw new PluginError("No such plugin.");
    if (mcpHash(p.mcpServers) !== hash) throw new PluginError("The plugin's MCP servers changed. Look at them again.");
    st.mcpApproved = hash;
    await this.save();
    await this.syncMcp(name);
  }

  /** Takes the MCP approval back: the plugin's servers are turned off. */
  async revokeMcp(name: string): Promise<void> {
    await this.load();
    const st = this.state.plugins[name];
    if (!st) throw new PluginError("No such plugin.");
    delete st.mcpApproved;
    await this.save();
    await this.syncMcp(name);
  }

  /** @returns The hash the page sends with an approval. */
  hashOf(name: string): string | undefined {
    const p = this.loaded.get(name);
    return p ? hooksHash(p.hooks) : undefined;
  }

  /** Pins a plugin at what is installed (no updates), or lets it update again. */
  async setPinned(name: string, pinned: boolean): Promise<void> {
    await this.load();
    const st = this.state.plugins[name];
    if (!st) throw new PluginError("No such plugin.");
    if (pinned) st.pinned = true;
    else delete st.pinned;
    await this.save();
  }

  /** Remembers the version the person skipped for a plugin (`null` clears it). */
  async setSkipped(name: string, version: string | null): Promise<void> {
    await this.load();
    const st = this.state.plugins[name];
    if (!st) throw new PluginError("No such plugin.");
    if (version) st.skippedVersion = version;
    else delete st.skippedVersion;
    await this.save();
  }

  /** Removes a plugin: its files, its MCP servers and its approvals. */
  async uninstall(name: string): Promise<void> {
    await this.load();
    const p = this.loaded.get(name);
    for (const server of Object.keys(p?.mcpServers ?? {})) await this.host.remove(pluginMcpId(name, server));
    delete this.state.plugins[name];
    this.loaded.delete(name);
    await rm(this.pluginDir(name), { recursive: true, force: true });
    await this.save();
  }

  /**
   * Updates a plugin from where it came from (a pinned one is left alone).
   *
   * @returns The plugin, or undefined when it cannot update (a folder; pinned).
   */
  async update(name: string): Promise<PluginInfo | undefined> {
    await this.load();
    const st = this.state.plugins[name];
    if (!st) throw new PluginError("No such plugin.");
    if (st.pinned || st.source.kind === "folder") return undefined;
    if (st.source.kind === "marketplace" && st.source.marketplace) return this.installFromMarketplace(st.source.marketplace, name);
    return this.installGit(`https://${st.source.where}`, { ...(st.source.ref ? { ref: st.source.ref } : {}), ...(st.source.subdir ? { subdir: st.source.subdir } : {}), name });
  }

  // --- Marketplaces ---

  private marketFile(name: string): string {
    return join(this.dir, "marketplaces", name, "marketplace.json");
  }

  /**
   * Adds a marketplace: a git repository with `.claude-plugin/marketplace.json`, `owner/repo`, or the address of a
   * `marketplace.json` file. A file address cannot hold plugins by relative path (only by git address).
   *
   * @param input - What the user typed.
   * @returns The marketplace.
   */
  async addMarketplace(input: string): Promise<Marketplace> {
    await this.load();
    const t = input.trim();
    let market: Marketplace;
    let kind: "git" | "url";
    let where: string;
    let commit: string | undefined;
    let root: string | undefined;
    if (/^https:\/\/\S+\.json(\?\S*)?$/i.test(t)) {
      const r = await this.fetcher(t, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(20_000) });
      if (!r.ok) throw new PluginError(`The marketplace answered ${r.status}.`);
      const text = await r.text();
      if (text.length > 1024 * 1024) throw new PluginError("The marketplace file is too big.");
      market = parseMarketplace(JSON.parse(text));
      kind = "url";
      where = t;
      await mkdir(dirname(this.marketFile(market.name)), { recursive: true });
      await writeFileSafe(this.marketFile(market.name), JSON.stringify(market));
    } else {
      const url = gitAddress(t);
      if (!url) throw new PluginError("Give owner/repo, a git address (https) or the address of a marketplace.json.");
      const co = await this.checkout({ url });
      try {
        const file = join(co.dir, ".claude-plugin", "marketplace.json");
        market = parseMarketplace(JSON.parse(await readFile(file, "utf8").catch(() => { throw new PluginError("This repository has no .claude-plugin/marketplace.json."); })));
        kind = "git";
        where = url;
        commit = co.commit;
        root = join(this.dir, "marketplaces", market.name);
        await rm(root, { recursive: true, force: true });
        await copyPlugin(co.dir, root);
        await writeFileSafe(this.marketFile(market.name), JSON.stringify(market));
      } finally {
        await rm(dirname(co.dir), { recursive: true, force: true });
      }
    }
    this.state.marketplaces = [...this.state.marketplaces.filter((m) => m.name !== market.name), { name: market.name, kind, where, addedAt: new Date().toISOString(), ...(commit ? { commit } : {}) }];
    await this.save();
    return market;
  }

  /** Re-reads a marketplace from where it was added. */
  async refreshMarketplace(name: string): Promise<Marketplace> {
    await this.load();
    const m = this.state.marketplaces.find((x) => x.name === name);
    if (!m) throw new PluginError("No such marketplace.");
    return this.addMarketplace(m.kind === "git" ? m.where : m.where);
  }

  /** Removes a marketplace (plugins installed from it stay). */
  async removeMarketplace(name: string): Promise<void> {
    await this.load();
    this.state.marketplaces = this.state.marketplaces.filter((m) => m.name !== name);
    await rm(join(this.dir, "marketplaces", name.replace(/[^a-z0-9._-]/g, "")), { recursive: true, force: true });
    await this.save();
  }

  /** @returns The marketplaces with their plugins, and which are installed (and whether the marketplace has a newer version). */
  async marketplaces(): Promise<Array<{ name: string; owner?: string; kind: "git" | "url"; where: string; commit?: string; skipped?: Marketplace["skipped"]; plugins: Array<Omit<MarketplaceEntry, "inline"> & { installed: boolean; installedVersion?: string; skippedVersion?: string; update: boolean; pinnedTo?: string; adds?: InlinePart[] }> }>> {
    await this.load();
    const out = [];
    for (const m of this.state.marketplaces) {
      let mk: Marketplace;
      try {
        mk = JSON.parse(await readFile(this.marketFile(m.name), "utf8")) as Marketplace;
      } catch {
        continue;
      }
      out.push({
        name: m.name,
        ...(mk.owner ? { owner: mk.owner } : {}),
        kind: m.kind,
        where: m.where.replace(/^https:\/\//, ""),
        ...(m.commit ? { commit: m.commit } : {}),
        ...(mk.skipped?.length ? { skipped: mk.skipped } : {}),
        plugins: mk.plugins.map((e) => {
          const inst = this.loaded.get(e.name);
          // The page gets only a summary of what the entry defines itself (kinds, counts, hook events, server names),
          // never the definitions: hook commands and server commands stay in the core until the user approves them.
          const { inline, ...shown } = e;
          const adds = summarizeInline(inline);
          return { ...shown, ...(adds.length ? { adds } : {}), installed: !!inst, ...(inst?.version ? { installedVersion: inst.version } : {}), ...(inst && this.state.plugins[e.name]?.skippedVersion ? { skippedVersion: this.state.plugins[e.name]!.skippedVersion! } : {}), update: !!inst && !!e.version && !!inst.version && e.version !== inst.version, ...(e.source.kind === "git" && e.source.sha ? { pinnedTo: e.source.sha.slice(0, 12) } : {}) };
        }),
      });
    }
    return out;
  }

  /**
   * Installs (or updates) a plugin a marketplace lists. A relative path source is read from the marketplace's own
   * checkout; a git source is cloned at its ref or commit (a commit pins it).
   *
   * @param market - The marketplace's name.
   * @param plugin - The plugin's name.
   */
  async installFromMarketplace(market: string, plugin: string): Promise<PluginInfo> {
    await this.load();
    const m = this.state.marketplaces.find((x) => x.name === market);
    if (!m) throw new PluginError("No such marketplace.");
    const mk = JSON.parse(await readFile(this.marketFile(market), "utf8")) as Marketplace;
    const e = mk.plugins.find((p) => p.name === plugin);
    if (!e) throw new PluginError("This marketplace has no such plugin.");
    // Plugins this one needs that the same marketplace lists go in first (their hooks and servers still wait for approval).
    const plan = planInstall(plugin, mk.plugins.map((x) => ({ name: x.name, dependencies: x.dependencies ?? [] })), new Set(Object.keys(this.state.plugins)));
    if (plan.cycle) throw new PluginError(`These plugins need each other in a circle (${plan.cycle.join(" > ")}), so none was installed.`);
    for (const dep of plan.order.filter((n) => n !== plugin)) await this.installOne(market, m, mk, dep);
    return this.installOne(market, m, mk, plugin);
  }

  /** Installs one marketplace entry (no dependencies). */
  private async installOne(market: string, m: StateFile["marketplaces"][number], mk: Marketplace, plugin: string): Promise<PluginInfo> {
    const e = mk.plugins.find((p) => p.name === plugin)!;
    if (e.source.kind === "git") return this.installGit(e.source.url, { ...(e.source.ref ? { ref: e.source.ref } : {}), ...(e.source.sha ? { sha: e.source.sha } : {}), ...(e.source.subdir ? { subdir: e.source.subdir } : {}), name: e.name, marketplace: market, ...(e.inline ? { inline: e.inline } : {}) });
    if (m.kind !== "git") throw new PluginError("This marketplace is only a file, so a plugin in a folder of it cannot be fetched. Add the marketplace by its git address.");
    const from = insidePlugin(join(this.dir, "marketplaces", market), e.source.path);
    if (!from) throw new PluginError("The plugin's folder is outside the marketplace.");
    return this.installFrom(from, { kind: "marketplace", where: `${market}/${e.source.path.replace(/^\.\//, "")}`, marketplace: market }, { name: e.name, ...(m.commit ? { commit: m.commit } : {}), ...(e.inline ? { inline: e.inline } : {}) });
  }

  /** The saved settings of a plugin, sealed ones opened. */
  private valuesOf(name: string): Record<string, McpbValue> {
    const c = this.state.plugins[name]?.config;
    const out: Record<string, McpbValue> = { ...(c?.values ?? {}) };
    for (const [k, t] of Object.entries(c?.sealed ?? {})) {
      const v = this.seal.unseal(t);
      if (v !== undefined) {
        try {
          out[k] = JSON.parse(v) as McpbValue;
        } catch {
          // an unreadable value counts as not set
        }
      }
    }
    return out;
  }

  private fieldsOf(name: string, p: LoadedPlugin): PluginInfo["fields"] {
    const values = this.valuesOf(name);
    return Object.entries(p.userConfig).map(([key, f]) => ({ key, ...f, has: values[key] !== undefined, ...(!f.sensitive && values[key] !== undefined ? { value: values[key]! } : {}) }));
  }

  /**
   * Saves the user's settings for a plugin. A sensitive value sent back as `••••` (or not sent) keeps what is saved;
   * a required value left empty is allowed (the plugin's MCP servers just stay off until it is filled).
   *
   * @param name - The plugin.
   * @param given - The form's values.
   * @returns What is wrong (a message key per field) when a value is refused: nothing is saved then.
   * @throws {PluginError} When there is no such plugin.
   */
  async configure(name: string, given: Record<string, unknown>): Promise<{ errors: Record<string, string> }> {
    await this.load();
    const p = this.loaded.get(name);
    const st = this.state.plugins[name];
    if (!p || !st) throw new PluginError("No such plugin.");
    const have = this.valuesOf(name);
    const merged: Record<string, unknown> = { ...given };
    for (const [k, f] of Object.entries(p.userConfig)) if (f.sensitive && (given[k] === undefined || given[k] === "••••")) merged[k] = have[k];
    const { values, errors } = checkUserConfig(p.userConfig, merged);
    const hard = Object.fromEntries(Object.entries(errors).filter(([, e]) => e !== "required"));
    if (Object.keys(hard).length) return { errors: hard };
    const config: NonNullable<PluginState["config"]> = { values: {}, sealed: {} };
    for (const [k, v] of Object.entries(values)) {
      if (p.userConfig[k]!.sensitive) config.sealed[k] = this.seal.seal(JSON.stringify(v));
      else config.values[k] = v;
    }
    st.config = config;
    await this.save();
    return { errors: {} };
  }

  /**
   * The command that starts a plugin's MCP server now.
   *
   * @param cfg - The server as listed (`managed.id` is `plugin:server`).
   * @throws {PluginError} When the plugin or server is gone, or the plugin is off.
   */
  async resolve(cfg: McpServerConfig): Promise<McpServerConfig> {
    await this.load();
    const [plugin, server] = (cfg.managed?.id ?? "").split(":");
    const p = plugin ? this.loaded.get(plugin) : undefined;
    const spec = p && server ? p.mcpServers[server] : undefined;
    if (!plugin || !p || !spec || !this.state.plugins[plugin]?.enabled) throw new PluginError("This plugin or its server is gone or turned off.");
    if (!this.mcpOk(plugin)) throw new PluginError("This plugin's MCP servers are not approved (KesherAI → Extensions → the plugin → approve).");
    const root = resolve(this.pluginDir(plugin));
    const mine = this.valuesOf(plugin);
    const bad = checkUserConfig(p.userConfig, mine).errors;
    if (Object.keys(bad).length) throw new PluginError(`Fill in the plugin's settings first: ${Object.keys(bad).map((k) => p.userConfig[k]?.title ?? k).join(", ")}.`);
    const { env: options, values: settings } = this.optionsOf(plugin, p);
    // A server's command is not run by a shell (arguments are a list), so any value can be pasted in.
    const fill = (t: string) => fillUserConfig(withPluginRoot(t, root), settings, true);
    if (spec.transport === "http") return { ...cfg, url: fill(spec.url!), headers: Object.fromEntries(Object.entries(spec.headers ?? {}).map(([k, v]) => [k, fill(v)])) };
    return { ...cfg, command: fill(spec.command!), args: (spec.args ?? []).map(fill), env: { ...Object.fromEntries(Object.entries(spec.env ?? {}).map(([k, v]) => [k, fill(v)])), ...options, CLAUDE_PLUGIN_ROOT: root } };
  }
}

