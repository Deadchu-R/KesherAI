/**
 * Claude Desktop extensions (`.mcpb`, the MCP Bundle format; `.dxt` is its old name): a ZIP with a `manifest.json` and a
 * local MCP server. This file reads and checks the manifest, installs a bundle into KesherAI's extensions folder, keeps
 * the user's settings (the `sensitive` ones sealed, never in `mcp.json`) and turns the manifest into the command that
 * starts the server. The server is an ordinary MCP server in KesherAI's list; its program, arguments and environment are
 * worked out each time it starts (see {@link ExtensionStore.resolve}), so a key the user typed is never written in plain.
 *
 * The bundle's files are only unpacked, never run during install; the server starts when KesherAI connects it.
 */
import { createHash } from "node:crypto";
import { chmod, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { extensionCommand, extensionEnv } from "./extension-sandbox.js";
import { checkMcpbSignature, type McpbSignature } from "./mcpb-signature.js";
import { readZip, safeEntryName, ZipRefused } from "./safe-zip.js";
import { sealText, unsealText } from "./config.js";
import type { McpServerConfig } from "./mcp.js";
import type { SandboxReason } from "./sandbox-plan.js";
import { runtimeDirs, type SandboxRuntime, type SandboxStatus } from "./sandbox-runtime.js";

/** The platforms a manifest can name. */
export type McpbPlatform = "darwin" | "win32" | "linux";

/** A setting the user fills in before the server starts (`user_config`). */
export interface McpbField {
  type: "string" | "number" | "boolean" | "directory" | "file";
  title: string;
  description?: string;
  required: boolean;
  /** Kept sealed, and never shown again. */
  sensitive: boolean;
  /** A list of values. */
  multiple: boolean;
  default?: string | number | boolean | string[];
  min?: number;
  max?: number;
}

/** How to start the server on one platform. */
export interface McpbCommand {
  command: string;
  args: string[];
  env: Record<string, string>;
}

/** A checked manifest. */
export interface McpbManifest {
  /** `manifest_version` (or the old `dxt_version`). */
  spec: string;
  name: string;
  displayName: string;
  version: string;
  description: string;
  author?: string;
  type: "node" | "python" | "binary";
  entryPoint: string;
  /** The start command from `mcp_config`, with `${…}` still in it. */
  config: McpbCommand;
  /** Per-platform replacements from `mcp_config.platform_overrides`. */
  overrides: Partial<Record<McpbPlatform, Partial<McpbCommand>>>;
  userConfig: Record<string, McpbField>;
  /** `compatibility.platforms`, when the manifest limits them. */
  platforms?: McpbPlatform[];
  /** `compatibility.runtimes`, e.g. `{ node: ">=18" }` (shown to the user; not enforced). */
  runtimes: Record<string, string>;
  tools: Array<{ name: string; description: string }>;
}

/** A manifest or bundle that cannot be installed; the message says why. */
export class McpbError extends Error {}

const PLATFORMS: readonly McpbPlatform[] = ["darwin", "win32", "linux"];
const str = (v: unknown, max = 500): string | undefined => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : undefined);
const obj = (v: unknown): Record<string, unknown> | undefined => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined);
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").slice(0, 100) : []);
const strMap = (v: unknown): Record<string, string> =>
  Object.fromEntries(Object.entries(obj(v) ?? {}).filter((e): e is [string, string] => typeof e[1] === "string").slice(0, 100));

/**
 * Reads and checks a bundle's `manifest.json`.
 *
 * @param text - The file's text.
 * @param platform - The platform to check compatibility for.
 * @returns The manifest.
 * @throws {McpbError} When it is not valid, or not for this platform.
 */
export function parseManifest(text: string, platform: string = process.platform): McpbManifest {
  let j: Record<string, unknown> | undefined;
  try {
    j = obj(JSON.parse(text));
  } catch {
    /* handled below */
  }
  if (!j) throw new McpbError("manifest.json is not valid JSON.");
  // Both names count: the old `dxt_version`, and `manifest_version` (the MCPB tool still asks for the old one in places).
  const spec = str(j.manifest_version, 20) ?? str(j.dxt_version, 20);
  if (!spec) throw new McpbError("manifest.json has no manifest_version (or dxt_version).");
  const name = str(j.name, 100);
  const version = str(j.version, 50);
  const description = str(j.description, 2000);
  if (!name) throw new McpbError("manifest.json has no name.");
  if (!version) throw new McpbError("manifest.json has no version.");
  if (!description) throw new McpbError("manifest.json has no description.");
  const server = obj(j.server);
  const type = server?.type;
  if (type !== "node" && type !== "python" && type !== "binary") throw new McpbError('server.type must be "node", "python" or "binary".');
  const entryPoint = str(server?.entry_point, 300);
  if (!entryPoint || !safeEntryName(entryPoint)) throw new McpbError("server.entry_point is missing or points outside the bundle.");
  const mc = obj(server?.mcp_config);
  // Without mcp_config the type says how to start it: node/python run the entry point, a binary is the entry point.
  const fallback = type === "binary" ? { command: "${__dirname}/" + entryPoint, args: [] } : { command: type === "node" ? "node" : "python", args: ["${__dirname}/" + entryPoint] };
  const command = str(mc?.command, 500) ?? fallback.command;
  const config: McpbCommand = { command, args: mc ? strs(mc.args) : fallback.args, env: strMap(mc?.env) };
  const overrides: McpbManifest["overrides"] = {};
  for (const p of PLATFORMS) {
    const o = obj(obj(mc?.platform_overrides)?.[p]);
    if (!o) continue;
    overrides[p] = { ...(str(o.command, 500) ? { command: str(o.command, 500)! } : {}), ...(Array.isArray(o.args) ? { args: strs(o.args) } : {}), ...(obj(o.env) ? { env: strMap(o.env) } : {}) };
  }
  const userConfig = parseUserConfig(j.user_config);
  const compat = obj(j.compatibility);
  const platforms = Array.isArray(compat?.platforms) ? compat!.platforms.filter((p): p is McpbPlatform => PLATFORMS.includes(p as McpbPlatform)) : undefined;
  if (platforms?.length && !platforms.includes(platform as McpbPlatform)) throw new McpbError(`This extension is for ${platforms.join(", ")}, not for this computer (${platform}).`);
  const author = str(obj(j.author)?.name, 100);
  const tools = (Array.isArray(j.tools) ? j.tools : []).slice(0, 200).flatMap((t) => (obj(t) && str(obj(t)!.name, 100) ? [{ name: str(obj(t)!.name, 100)!, description: str(obj(t)!.description, 300) ?? "" }] : []));
  return {
    spec,
    name,
    displayName: str(j.display_name, 100) ?? name,
    version,
    description,
    ...(author ? { author } : {}),
    type,
    entryPoint,
    config,
    overrides,
    userConfig,
    ...(platforms?.length ? { platforms } : {}),
    runtimes: strMap(compat?.runtimes),
    tools,
  };
}

/**
 * Reads a manifest's settings list (`user_config` of an extension, `userConfig` of a Claude Code plugin: the same shape).
 *
 * @param list - The list as written in the manifest (anything; not a list gives none).
 * @returns The fields, at most 50.
 * @throws {McpbError} When a field's name or type is not valid.
 */
export function parseUserConfig(list: unknown): Record<string, McpbField> {
  const userConfig: Record<string, McpbField> = {};
  for (const [key, raw] of Object.entries(obj(list) ?? {}).slice(0, 50)) {
    const f = obj(raw);
    if (!/^[A-Za-z_][\w.-]{0,63}$/.test(key) || !f) throw new McpbError(`user_config "${key.slice(0, 40)}" is not valid.`);
    const t = f.type;
    if (t !== "string" && t !== "number" && t !== "boolean" && t !== "directory" && t !== "file") throw new McpbError(`user_config "${key}" has an unknown type.`);
    const def = f.default;
    userConfig[key] = {
      type: t,
      title: str(f.title, 120) ?? key,
      ...(str(f.description, 600) ? { description: str(f.description, 600)! } : {}),
      required: f.required === true,
      sensitive: f.sensitive === true,
      multiple: f.multiple === true,
      ...(typeof def === "string" || typeof def === "number" || typeof def === "boolean" || (Array.isArray(def) && def.every((x) => typeof x === "string")) ? { default: def as McpbField["default"] } : {}),
      ...(typeof f.min === "number" ? { min: f.min } : {}),
      ...(typeof f.max === "number" ? { max: f.max } : {}),
    };
  }
  return userConfig;
}

/** What the user entered: a text, number, yes/no, or a list of texts. */
export type McpbValue = string | number | boolean | string[];

/**
 * Checks the user's settings against `user_config` and fills the defaults.
 *
 * @param fields - The manifest's `user_config`.
 * @param given - What the user entered.
 * @returns The values to keep, and a message per field that is wrong or missing.
 */
export function checkUserConfig(fields: Record<string, McpbField>, given: Record<string, unknown>): { values: Record<string, McpbValue>; errors: Record<string, string> } {
  const values: Record<string, McpbValue> = {};
  const errors: Record<string, string> = {};
  for (const [key, f] of Object.entries(fields)) {
    let v: unknown = given[key];
    const empty = v === undefined || v === null || v === "" || (Array.isArray(v) && v.length === 0);
    if (empty) v = f.default;
    if (v === undefined || v === null || v === "" || (Array.isArray(v) && v.length === 0)) {
      if (f.required) errors[key] = "required";
      continue;
    }
    if (f.multiple) {
      const list = (Array.isArray(v) ? v : [v]).map((x) => String(x));
      values[key] = list.slice(0, 100);
    } else if (f.type === "number") {
      const n = Number(v);
      if (!Number.isFinite(n)) errors[key] = "number";
      else if ((f.min !== undefined && n < f.min) || (f.max !== undefined && n > f.max)) errors[key] = "range";
      else values[key] = n;
    } else if (f.type === "boolean") values[key] = v === true || v === "true";
    else values[key] = String(v).slice(0, 4000);
  }
  return { values, errors };
}

/** Where `${HOME}` and the folders named in a manifest point. */
export interface McpbPaths {
  home: string;
  desktop: string;
  documents: string;
  downloads: string;
}

/** @returns The user's usual folders (resolved at run time, never fixed in the code). */
export function defaultPaths(home = homedir()): McpbPaths {
  return { home, desktop: join(home, "Desktop"), documents: join(home, "Documents"), downloads: join(home, "Downloads") };
}

/**
 * Fills the `${…}` words of one text.
 *
 * @param text - A command, argument or environment value from the manifest.
 * @param ctx - The bundle's folder, the user's settings and the usual folders.
 */
export function expandTemplate(text: string, ctx: { dir: string; values: Record<string, McpbValue>; paths: McpbPaths }): string {
  return text.replace(/\$\{([^}]+)\}/g, (all, name: string) => {
    if (name === "__dirname") return ctx.dir;
    if (name === "HOME") return ctx.paths.home;
    if (name === "DESKTOP") return ctx.paths.desktop;
    if (name === "DOCUMENTS") return ctx.paths.documents;
    if (name === "DOWNLOADS") return ctx.paths.downloads;
    if (name === "pathSeparator" || name === "/") return sep;
    if (name.startsWith("user_config.")) {
      const v = ctx.values[name.slice(12)];
      return v === undefined ? "" : Array.isArray(v) ? v.join(",") : String(v);
    }
    return all;
  });
}

/**
 * The program, arguments and environment that start the server on this platform.
 *
 * @param m - The manifest.
 * @param dir - The bundle's folder.
 * @param values - The user's settings.
 * @param opts - The platform and the usual folders (tests give their own).
 * @returns The command. An argument that is exactly one setting expands to the whole list for a `multiple` setting, and
 *   goes away when the setting is empty; an empty environment value is left out.
 */
export function startCommand(m: McpbManifest, dir: string, values: Record<string, McpbValue>, opts: { platform?: string; paths?: McpbPaths } = {}): McpbCommand {
  const ctx = { dir, values, paths: opts.paths ?? defaultPaths() };
  const over = m.overrides[(opts.platform ?? process.platform) as McpbPlatform];
  const base: McpbCommand = { command: over?.command ?? m.config.command, args: over?.args ?? m.config.args, env: { ...m.config.env, ...over?.env } };
  const args: string[] = [];
  for (const a of base.args) {
    const single = /^\$\{user_config\.([^}]+)\}$/.exec(a);
    if (single) {
      const v = values[single[1]!];
      if (v === undefined) continue;
      if (Array.isArray(v)) args.push(...v);
      else args.push(String(v));
    } else args.push(expandTemplate(a, ctx));
  }
  const env = Object.fromEntries(Object.entries(base.env).map(([k, v]) => [k, expandTemplate(v, ctx)]).filter(([, v]) => v !== ""));
  return { command: expandTemplate(base.command, ctx), args, env };
}

/** What the extensions page shows about one installed extension: never a sensitive value. */
export interface ExtensionInfo {
  id: string;
  name: string;
  displayName: string;
  version: string;
  description: string;
  author?: string;
  type: McpbManifest["type"];
  runtimes: Record<string, string>;
  tools: McpbManifest["tools"];
  /** The settings form: each field, its current value (never a sensitive one) and whether a value is saved. */
  fields: Array<McpbField & { key: string; value?: McpbValue; has: boolean }>;
  /** Every required setting has a value, so the server can start. */
  ready: boolean;
  /** What starts on this computer (before settings are filled in): shown on the approval card. */
  runs: { command: string; args: string[] };
  /** The hash of this exact bundle and how it starts; the approval is for this hash only. */
  runHash: string;
  /** The user approved running this bundle (a new version or other files need a new approval). */
  approved: boolean;
  /**
   * How its server runs: in the OS sandbox or not (`off`: the setting is off; `no-tool`: no working tool here;
   * `unsupported-os`: Windows), and whether the network is open to it. The same shape as a plugin's `sandbox`.
   */
  sandbox: { state: "on" | SandboxReason; tool?: "bwrap" | "sandbox-exec"; network: boolean };
  /**
   * The publisher signature of the file it was installed from (`mcpb sign`); missing when it came from an unpacked
   * folder (Import from Claude) or was installed before signatures were checked (07.12). Shown, never a reason to skip
   * the approval.
   */
  signature?: McpbSignature;
  installedAt: string;
}

/**
 * The pre-install permission audit of a bundle (see `ExtensionStore.audit`): what it would run and ask for, before
 * anything is written. Field defaults are the manifest's; no setting value is in it.
 */
export interface ExtensionAudit extends Pick<ExtensionInfo, "id" | "name" | "displayName" | "version" | "description" | "author" | "type" | "runtimes" | "tools" | "runs" | "sandbox" | "signature"> {
  /** The settings it will ask for (a `sensitive` one is sealed by the system's protection, never in `mcp.json`). */
  fields: Array<McpbField & { key: string }>;
  /** How many files the bundle has and their size in bytes. */
  files: number;
  size: number;
  /** The installed version this file replaces (an update keeps its settings, but needs a new approval). */
  replaces?: string;
}

/** What is saved for one extension (`extension.json`). */
interface Saved {
  manifest: McpbManifest;
  installedAt: string;
  /** Settings that are not sensitive. */
  values: Record<string, McpbValue>;
  /** Sensitive settings, each sealed as JSON. */
  sealed: Record<string, string>;
  /** SHA-256 over every file of the bundle (name and content); missing for extensions installed before 30.11. */
  bundleHash?: string;
  /** The `runHash` the user approved, so nothing runs before the user saw what it is. */
  approved?: string;
  /**
   * Whether its sandboxed server may use the network. New installs start closed; missing means it was installed before
   * extensions were sandboxed (07.12) and stays open, so an extension that worked keeps working.
   */
  network?: boolean;
  /** What the bundle's signature said at install (see `ExtensionInfo.signature`). */
  signature?: McpbSignature;
}

/**
 * The hash an approval is for: the bundle's files and how it starts. A new version, other files or another command
 * give another hash, so the user is asked again (like a Claude Code plugin's hooks).
 */
function runHash(s: Saved): string {
  const m = s.manifest;
  return createHash("sha256").update(JSON.stringify({ name: m.name, version: m.version, type: m.type, entryPoint: m.entryPoint, config: m.config, overrides: m.overrides, bundle: s.bundleHash ?? "" })).digest("hex");
}

/** SHA-256 over the files of a bundle, in name order (each name and its content's own hash). */
export function bundleHash(files: ReadonlyMap<string, Uint8Array>): string {
  const h = createHash("sha256");
  for (const name of [...files.keys()].sort()) h.update(`${name}\0${createHash("sha256").update(files.get(name)!).digest("hex")}\n`);
  return h.digest("hex");
}

/** How the store tells the MCP list about the server. */
export interface ExtensionHost {
  /** Adds or replaces the server `cfg` in the MCP list. */
  upsert(cfg: McpServerConfig): Promise<unknown>;
  /** Removes a server. */
  remove(id: string): Promise<void>;
}

/** Keeps the installed extensions: `<dir>/<id>/app/` (the bundle) and `<dir>/<id>/extension.json`. */
export class ExtensionStore {
  /**
   * @param dir - KesherAI's extensions folder.
   * @param host - The MCP list.
   * @param seal - Seals and unseals the sensitive settings (the system's protection; tests give their own).
   */
  constructor(
    private readonly dir: string,
    private readonly host: ExtensionHost,
    private readonly seal: { seal(t: string): string; unseal(t: string): string | undefined } = { seal: sealText, unseal: unsealText },
    private readonly paths: McpbPaths = defaultPaths(),
  ) {}

  /** Where extension servers run: the OS sandbox (when the computer has one and the setting is on). */
  private sandbox?: SandboxRuntime;

  /**
   * Sets the OS sandbox the extensions' servers start in (the same one and setting as Claude Code plugins).
   *
   * @param rt - The sandbox runtime; undefined runs them as they are.
   */
  setSandbox(rt: SandboxRuntime | undefined): void {
    this.sandbox = rt;
  }

  /**
   * Lets an extension's sandboxed server use the network (or not). It applies the next time the server starts.
   *
   * @param id - The extension.
   * @param on - Whether the network is open to it.
   * @returns The extension.
   * @throws {McpbError} When there is no such extension.
   */
  async setNetwork(id: string, on: boolean): Promise<ExtensionInfo> {
    const s = await this.read(id);
    if (!s) throw new McpbError("No such extension.");
    const next: Saved = { ...s, network: on };
    await this.write(id, next);
    return this.publish(id, next);
  }

  /**
   * Wraps an extension server's resolved command in the OS sandbox: it reads its own bundle (and the program that runs
   * it), writes only its own data folder and the folders its settings name, never sees KesherAI's data folder (its
   * sealed settings included) or the user's keys, and has the network only when the user allowed it. Without a working
   * sandbox (Windows, no tool, setting off) the server comes back as it was; the card says so.
   *
   * @param cfg - The server (`managed.id` is the extension's id), already resolved by {@link resolve}.
   * @param env - The environment it starts with (its `PATH` is read for the program's own folders).
   */
  async sandboxServer(cfg: McpServerConfig, env: NodeJS.ProcessEnv): Promise<McpServerConfig> {
    const id = cfg.managed?.kind === "extension" ? cfg.managed.id : undefined;
    const s = id ? await this.read(id).catch(() => undefined) : undefined;
    if (!this.sandbox || !id || !s || cfg.transport !== "stdio" || !cfg.command) return cfg;
    const app = resolve(this.folder(id), "app");
    const data = join(this.folder(id), "data");
    await mkdir(data, { recursive: true });
    const read = [app, ...runtimeDirs(env.PATH ?? env.Path)];
    // The app's own Node (an Electron binary run as Node) lives outside PATH.
    if (cfg.command.startsWith("/") && cfg.command !== app && !cfg.command.startsWith(app + "/")) read.push(dirname(cfg.command));
    const write = [data];
    // A setting that names a folder or file is the folder the user chose for this extension.
    for (const [k, v] of Object.entries(this.valuesOf(s))) {
      const f = s.manifest.userConfig[k];
      for (const one of Array.isArray(v) ? v : [v]) if (typeof one === "string" && one.startsWith("/")) (f?.type === "directory" ? write : f?.type === "file" ? read : []).push(one);
    }
    const plan = await this.sandbox.plan(cfg.command, cfg.args ?? [], { readDirs: read, writeDirs: write, network: s.network !== false, cwd: app, trusted: [app, data] });
    return plan.kind === "none" ? cfg : { ...cfg, command: plan.command, args: plan.args };
  }

  /** The MCP server id for an extension (short, and recognisable in the connectors list). */
  static idOf(name: string): string {
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
    return `ext-${slug || "x"}`.slice(0, 31).replace(/-+$/, "");
  }

  private folder(id: string): string {
    if (!/^[a-z0-9][a-z0-9-]{0,30}$/.test(id)) throw new McpbError("No such extension.");
    return join(this.dir, id);
  }

  private async read(id: string): Promise<Saved | undefined> {
    try {
      return JSON.parse(await readFile(join(this.folder(id), "extension.json"), "utf8")) as Saved;
    } catch {
      return undefined;
    }
  }

  /**
   * Installs (or updates) an extension from a `.mcpb` / `.dxt` file. Nothing in it runs.
   *
   * @param bytes - The file.
   * @returns The extension; it starts once its required settings are filled.
   * @throws {McpbError} When the file is not a safe, valid extension.
   */
  async install(bytes: Uint8Array): Promise<ExtensionInfo> {
    try {
      // The signature block is cut off before unpacking, so its bytes are never read as part of the ZIP.
      const { content, signature } = checkMcpbSignature(bytes);
      return await this.installFiles(readZip(content), {}, signature);
    } catch (e) {
      if (e instanceof ZipRefused) throw new McpbError(e.message);
      throw e;
    }
  }

  /**
   * The pre-install permission audit (r-20261205-48): reads a `.mcpb` / `.dxt` file the way {@link install} does and says
   * what it would run and ask for, without writing or starting anything. The page shows it before the user installs.
   *
   * @param bytes - The file.
   * @returns What the bundle asks for.
   * @throws {McpbError} When the file is not a safe, valid extension.
   */
  async audit(bytes: Uint8Array): Promise<ExtensionAudit> {
    try {
      const { content, signature } = checkMcpbSignature(bytes);
      const files = readZip(content);
      const mf = files.get("manifest.json");
      if (!mf) throw new McpbError("The file has no manifest.json at its top.");
      const manifest = parseManifest(new TextDecoder().decode(mf));
      if (!files.has(manifest.entryPoint)) throw new McpbError(`The entry point ${manifest.entryPoint} is not in the bundle.`);
      const id = ExtensionStore.idOf(manifest.name);
      const old = await this.read(id);
      const sb = await this.sandbox?.status();
      const over = manifest.overrides[process.platform as McpbPlatform];
      let size = 0;
      for (const data of files.values()) size += data.byteLength;
      return {
        id,
        name: manifest.name,
        displayName: manifest.displayName,
        version: manifest.version,
        description: manifest.description,
        ...(manifest.author ? { author: manifest.author } : {}),
        type: manifest.type,
        runtimes: manifest.runtimes,
        tools: manifest.tools,
        fields: Object.entries(manifest.userConfig).map(([key, f]) => ({ key, ...f })),
        runs: { command: over?.command ?? manifest.config.command, args: over?.args ?? manifest.config.args },
        files: files.size,
        size,
        sandbox: { state: sb?.active ? "on" : (sb?.reason ?? "no-tool"), ...(sb?.active && sb.tool ? { tool: sb.tool } : {}), network: old ? old.network !== false : false },
        ...(signature ? { signature } : {}),
        ...(old ? { replaces: old.manifest.version } : {}),
      };
    } catch (e) {
      if (e instanceof ZipRefused) throw new McpbError(e.message);
      throw e;
    }
  }

  /**
   * Installs an extension from its files (already checked for safe names): the bundle's, or a folder Claude Desktop
   * unpacked.
   *
   * @param files - The files by relative path, with `manifest.json` at the top.
   * @param keep - Settings to start with (names to values; a sensitive one is sealed).
   * @param signature - What the file's signature said (only for a bundle file; a folder has none).
   */
  async installFiles(files: Map<string, Uint8Array>, keep: Record<string, unknown> = {}, signature?: McpbSignature): Promise<ExtensionInfo> {
    const mf = files.get("manifest.json");
    if (!mf) throw new McpbError("The file has no manifest.json at its top.");
    const manifest = parseManifest(new TextDecoder().decode(mf));
    if (!files.has(manifest.entryPoint)) throw new McpbError(`The entry point ${manifest.entryPoint} is not in the bundle.`);
    const id = ExtensionStore.idOf(manifest.name);
    const root = this.folder(id);
    const app = join(root, "app");
    const old = await this.read(id);
    await rm(app, { recursive: true, force: true });
    for (const [name, data] of files) {
      const target = resolve(app, name);
      if (!target.startsWith(resolve(app) + sep)) throw new McpbError("The bundle has a file outside its folder.");
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, data);
    }
    // A binary has to be runnable (Windows ignores the mode).
    if (manifest.type === "binary") await chmod(resolve(app, manifest.entryPoint), 0o755).catch(() => undefined);
    const kept = old ? { values: old.values, sealed: old.sealed } : { values: {}, sealed: {} };
    // Settings the new version no longer has are dropped.
    const saved: Saved = {
      manifest,
      installedAt: new Date().toISOString(),
      bundleHash: bundleHash(files),
      values: Object.fromEntries(Object.entries(kept.values).filter(([k]) => manifest.userConfig[k] && !manifest.userConfig[k]!.sensitive)),
      sealed: Object.fromEntries(Object.entries(kept.sealed).filter(([k]) => manifest.userConfig[k]?.sensitive)),
      // A new extension's server starts without the network until the user opens it; an update keeps the choice.
      ...(old ? (old.network !== undefined ? { network: old.network } : {}) : { network: false }),
      ...(signature ? { signature } : {}),
    };
    if (old?.approved && old.approved === runHash(saved)) saved.approved = old.approved;
    await this.write(id, saved);
    if (Object.keys(keep).length) {
      const { values } = checkUserConfig(manifest.userConfig, { ...this.valuesOf(saved), ...keep });
      return (await this.configure(id, values)).info;
    }
    return this.publish(id, saved);
  }

  private async write(id: string, saved: Saved): Promise<void> {
    await mkdir(this.folder(id), { recursive: true });
    await writeFile(join(this.folder(id), "extension.json"), JSON.stringify(saved, null, 2), { mode: 0o600 });
  }

  /** Reads every setting (sealed ones opened); one that cannot be opened (sealed on another account) counts as empty. */
  private valuesOf(s: Saved): Record<string, McpbValue> {
    const out: Record<string, McpbValue> = { ...s.values };
    for (const [k, sealed] of Object.entries(s.sealed)) {
      const open = this.seal.unseal(sealed);
      if (open === undefined) continue;
      try {
        out[k] = JSON.parse(open) as McpbValue;
      } catch {
        /* unreadable: counts as empty */
      }
    }
    return out;
  }

  /** Adds the server to the MCP list (turned on only when its required settings are filled and the user approved it). */
  private async publish(id: string, s: Saved): Promise<ExtensionInfo> {
    const info = this.info(id, s, await this.sandbox?.status());
    await this.host.upsert({ id, name: s.manifest.displayName, transport: "stdio", command: "mcpb", args: [], env: {}, enabled: info.ready && info.approved, managed: { kind: "extension", id } });
    return info;
  }

  private info(id: string, s: Saved, sb?: SandboxStatus): ExtensionInfo {
    const values = this.valuesOf(s);
    const { errors } = checkUserConfig(s.manifest.userConfig, values);
    return {
      id,
      name: s.manifest.name,
      displayName: s.manifest.displayName,
      version: s.manifest.version,
      description: s.manifest.description,
      ...(s.manifest.author ? { author: s.manifest.author } : {}),
      type: s.manifest.type,
      runtimes: s.manifest.runtimes,
      tools: s.manifest.tools,
      fields: Object.entries(s.manifest.userConfig).map(([key, f]) => ({ key, ...f, has: values[key] !== undefined, ...(!f.sensitive && values[key] !== undefined ? { value: values[key]! } : {}) })),
      ready: Object.keys(errors).length === 0,
      runs: { command: s.manifest.overrides[process.platform as McpbPlatform]?.command ?? s.manifest.config.command, args: s.manifest.overrides[process.platform as McpbPlatform]?.args ?? s.manifest.config.args },
      runHash: runHash(s),
      approved: s.approved === runHash(s),
      // Every extension brings a program (its server), so there is always something to say about the sandbox.
      sandbox: { state: sb?.active ? "on" : (sb?.reason ?? "no-tool"), ...(sb?.active && sb.tool ? { tool: sb.tool } : {}), network: s.network !== false },
      ...(s.signature ? { signature: s.signature } : {}),
      installedAt: s.installedAt,
    };
  }

  /** @returns The installed extensions. */
  async list(): Promise<ExtensionInfo[]> {
    const names = await readdir(this.dir).catch(() => [] as string[]);
    const sb = await this.sandbox?.status();
    const out: ExtensionInfo[] = [];
    for (const id of names.sort()) {
      const s = await this.read(id).catch(() => undefined);
      if (s) out.push(this.info(id, s, sb));
    }
    return out;
  }

  /**
   * Saves the user's settings. A sensitive value sent back as `••••` (or not sent) keeps what is saved.
   *
   * @param id - The extension.
   * @param given - The form's values.
   * @returns The extension, and what is wrong (a message key per field) when a value is refused: nothing is saved then.
   */
  async configure(id: string, given: Record<string, unknown>): Promise<{ info: ExtensionInfo; errors: Record<string, string> }> {
    const s = await this.read(id);
    if (!s) throw new McpbError("No such extension.");
    const have = this.valuesOf(s);
    const merged: Record<string, unknown> = { ...given };
    for (const [k, f] of Object.entries(s.manifest.userConfig)) if (f.sensitive && (given[k] === undefined || given[k] === "••••")) merged[k] = have[k];
    const { values, errors } = checkUserConfig(s.manifest.userConfig, merged);
    // A required setting that is empty is not an error for saving a part of the form: the server just stays off.
    const hard = Object.fromEntries(Object.entries(errors).filter(([, e]) => e !== "required"));
    if (Object.keys(hard).length) return { info: this.info(id, s, await this.sandbox?.status()), errors: hard };
    const next: Saved = { ...s, values: {}, sealed: {} };
    for (const [k, v] of Object.entries(values)) {
      if (s.manifest.userConfig[k]!.sensitive) next.sealed[k] = this.seal.seal(JSON.stringify(v));
      else next.values[k] = v;
    }
    await this.write(id, next);
    return { info: await this.publish(id, next), errors: {} };
  }

  /**
   * The command that starts an extension's server now (the MCP list calls this on every connect).
   *
   * @param cfg - The server as listed.
   * @returns The same server with its real program, arguments and environment.
   * @throws {McpbError} When a required setting is empty.
   */
  async resolve(cfg: McpServerConfig): Promise<McpServerConfig> {
    const id = cfg.managed?.id;
    const s = id ? await this.read(id) : undefined;
    if (!id || !s) throw new McpbError("This extension is not installed any more.");
    if (s.approved !== runHash(s)) throw new McpbError("Approve what this extension runs first (Settings › Connections › Extensions).");
    const values = this.valuesOf(s);
    const { errors } = checkUserConfig(s.manifest.userConfig, values);
    const missing = Object.keys(errors);
    if (missing.length) throw new McpbError(`Fill in the settings first: ${missing.map((k) => s.manifest.userConfig[k]?.title ?? k).join(", ")}.`);
    const c = startCommand(s.manifest, resolve(this.folder(id), "app"), values, { paths: this.paths });
    // A Node server runs on the app's own Node, so the user does not have to install it (like Claude Desktop).
    const run = extensionCommand({ runtime: s.manifest.type, command: c.command, ...(process.versions.electron ? { electronExecPath: process.execPath } : {}) });
    // Its declared environment, without names that load code into the sandbox tool or the app's Node (extension-sandbox.ts);
    // mcp.ts adds only the allowlisted system names (child-env.ts). It starts in its own folder (on Windows the only confinement).
    const { env } = extensionEnv({}, { runtime: s.manifest.type, declared: c.env, builtInNode: run.builtInNode });
    return { ...cfg, command: run.command, args: c.args, env, cwd: resolve(this.folder(id), "app") };
  }

  /**
   * Approves running an extension (or takes the approval back). Nothing of an extension runs before this.
   *
   * @param id - The extension.
   * @param hash - `runHash` as the card showed it, so a bundle that changed in between cannot be approved by an old
   *   screen; undefined takes the approval back (the server stops).
   * @returns The extension.
   * @throws {McpbError} When the extension is not installed or changed since the card was shown.
   */
  async approve(id: string, hash: string | undefined): Promise<ExtensionInfo> {
    const s = await this.read(id);
    if (!s) throw new McpbError("No such extension.");
    if (hash !== undefined && hash !== runHash(s)) throw new McpbError("The extension changed. Look at it again.");
    const next: Saved = { ...s };
    if (hash === undefined) delete next.approved;
    else next.approved = hash;
    await this.write(id, next);
    return this.publish(id, next);
  }

  /** Removes an extension: its server, its files and its saved settings. */
  async uninstall(id: string): Promise<void> {
    const folder = this.folder(id);
    await this.host.remove(id);
    await rm(folder, { recursive: true, force: true });
  }
}
