/**
 * Extension sync (task r-20261130-97): what the PC has installed (Claude Desktop extensions, Claude Code plugins) and
 * its slash commands (saved prompts and plugin commands), as one snapshot the phone keeps, so its `/` menu and the
 * list of extensions are there at once, even before (or without) a live link to the PC.
 *
 * Machine-specific parts never leave the PC: no folders or file paths (a folder plugin's source, an extension's
 * start command and arguments, any absolute path inside a command's text becomes `<path>`), no setting values (only
 * which settings exist and whether each has a value), no credentials in a git address. Shared by the PC (which
 * builds it, core routes/extensions.ts) and the phone page (which checks and keeps it, web extension-sync-cache.ts).
 */

/** What replaces a machine-specific path. */
export const PATH_PLACEHOLDER = "<path>";

/** The snapshot's format version. */
export const EXTENSION_SYNC_VERSION = 1;

/** One installed Claude Desktop extension (`.mcpb`), without how it starts on this PC. */
export interface SyncedExtension {
  id: string;
  name: string;
  version: string;
  description: string;
  author?: string;
  tools: Array<{ name: string; description: string }>;
  /** The settings it asks for: their keys and titles, and whether each has a value on the PC (never the value). */
  settings: Array<{ key: string; title: string; has: boolean }>;
  approved: boolean;
}

/** One installed Claude Code plugin, without its folder. */
export interface SyncedPlugin {
  name: string;
  version?: string;
  description?: string;
  author?: string;
  homepage?: string;
  enabled: boolean;
  /** Where it came from: a git address (credentials removed) or a marketplace; a folder plugin says only "folder". */
  source: { kind: "folder" | "git" | "marketplace"; where?: string; marketplace?: string; ref?: string };
  commit?: string;
  commands: string[];
  skills: string[];
  agents: string[];
}

/** One slash command: a saved prompt (`saved`) or a plugin's command (`plugin`, named `plugin:command`). */
export interface SyncedCommand {
  command: string;
  title: string;
  /** The prompt text, with machine paths replaced by {@link PATH_PLACEHOLDER}. */
  text: string;
  from: "saved" | "plugin";
  plugin?: string;
  hint?: string;
}

/** The whole snapshot. */
export interface ExtensionSyncSnapshot {
  v: number;
  /** When the PC built it (ms since 1970). */
  at: number;
  extensions: SyncedExtension[];
  plugins: SyncedPlugin[];
  commands: SyncedCommand[];
}

/** What the PC builds the snapshot from (the shapes its stores list; extra fields are ignored). */
export interface ExtensionSyncInput {
  extensions: Array<{
    id: string;
    name: string;
    displayName?: string;
    version: string;
    description: string;
    author?: string;
    tools?: Array<{ name: string; description: string }>;
    fields?: Array<{ key: string; title: string; has: boolean }>;
    approved: boolean;
  }>;
  plugins: Array<{
    name: string;
    version?: string;
    description?: string;
    author?: string;
    homepage?: string;
    enabled: boolean;
    source: { kind: "folder" | "git" | "marketplace"; where: string; marketplace?: string; ref?: string };
    commit?: string;
    adds?: { commands?: Array<{ command: string }>; skills?: Array<{ name: string }>; agents?: Array<{ name: string }> };
  }>;
  /** The saved prompts and the enabled plugins' commands (as `/api/prompts` lists them). */
  commands: Array<{ command: string; title: string; text: string; plugin?: string; hint?: string }>;
}

const MAX_TEXT = 20_000;
const WIN_PATH = /\b[A-Za-z]:[\\/][^\s"'`<>|]*/g;
const UNC_PATH = /\\\\[^\s"'`<>|\\]+\\[^\s"'`<>|]*/g;
const FILE_URL = /file:\/\/[^\s"'`<>]*/gi;
const POSIX_PATH = /(^|[\s"'`(=:,[])(\/(?:Users|home|root|var|tmp|opt|mnt|media|Volumes|private|etc|usr|srv|data|Applications|Library)\/[^\s"'`<>)\]]*)/g;
const TILDE_PATH = /(^|[\s"'`(=:,[])~[\\/][^\s"'`<>)\]]*/g;

/**
 * Replaces every machine-specific path in a text with {@link PATH_PLACEHOLDER}: Windows drive paths (`C:\…`), UNC
 * shares (`\\server\…`), `file://` addresses, home and system folders on macOS/Linux (`/Users/…`, `/home/…`, `/tmp/…`)
 * and `~/…`. Portable references (`${CLAUDE_PLUGIN_ROOT}`, relative paths, web addresses) are kept.
 *
 * @param text - Any text.
 * @returns The text without machine paths.
 */
export function stripMachinePaths(text: string): string {
  return text
    .replace(FILE_URL, PATH_PLACEHOLDER)
    .replace(UNC_PATH, PATH_PLACEHOLDER)
    .replace(WIN_PATH, PATH_PLACEHOLDER)
    .replace(POSIX_PATH, (_m, pre: string) => `${pre}${PATH_PLACEHOLDER}`)
    .replace(TILDE_PATH, (_m, pre: string) => `${pre}${PATH_PLACEHOLDER}`);
}

/**
 * A git address safe to share: an http(s), ssh or git address without user name or password; anything else (a local
 * folder, a `file://` address) gives undefined.
 *
 * @param where - The address the plugin was installed from.
 */
export function shareableGitAddress(where: string): string | undefined {
  if (/^[\w.-]+@[\w.-]+:[\w./-]+$/.test(where)) return where.replace(/^[^@]+@/, "git@");
  try {
    const u = new URL(where);
    if (!["https:", "http:", "ssh:", "git:"].includes(u.protocol)) return undefined;
    u.username = "";
    u.password = "";
    u.search = "";
    u.hash = "";
    return u.href;
  } catch {
    return /^[\w.-]+\/[\w.-]+$/.test(where) ? where : undefined;
  }
}

const short = (s: string | undefined, n: number) => (typeof s === "string" ? stripMachinePaths(s).slice(0, n) : undefined);

/**
 * Builds the snapshot the phone keeps, leaving out everything machine-specific (see the file's comment).
 *
 * @param input - The PC's extensions, plugins and commands.
 * @param at - When it is built (ms).
 */
export function buildExtensionSnapshot(input: ExtensionSyncInput, at: number): ExtensionSyncSnapshot {
  const extensions = input.extensions.slice(0, 200).map(
    (e): SyncedExtension => ({
      id: e.id,
      name: short(e.displayName || e.name, 200)!,
      version: short(e.version, 50)!,
      description: short(e.description, 500)!,
      ...(e.author ? { author: short(e.author, 200)! } : {}),
      tools: (e.tools ?? []).slice(0, 200).map((t) => ({ name: t.name.slice(0, 100), description: short(t.description, 300)! })),
      settings: (e.fields ?? []).slice(0, 50).map((f) => ({ key: f.key.slice(0, 100), title: short(f.title, 200)!, has: !!f.has })),
      approved: !!e.approved,
    }),
  );
  const plugins = input.plugins.slice(0, 200).map((p): SyncedPlugin => {
    const where = p.source.kind === "git" ? shareableGitAddress(p.source.where) : p.source.kind === "marketplace" ? short(p.source.where, 200) : undefined;
    return {
      name: p.name,
      ...(p.version ? { version: short(p.version, 50)! } : {}),
      ...(p.description ? { description: short(p.description, 500)! } : {}),
      ...(p.author ? { author: short(p.author, 200)! } : {}),
      ...(p.homepage && /^https?:\/\//.test(p.homepage) ? { homepage: p.homepage.slice(0, 200) } : {}),
      enabled: !!p.enabled,
      source: { kind: p.source.kind, ...(where ? { where } : {}), ...(p.source.marketplace ? { marketplace: short(p.source.marketplace, 100)! } : {}), ...(p.source.ref ? { ref: short(p.source.ref, 100)! } : {}) },
      ...(p.commit && /^[0-9a-f]{7,40}$/i.test(p.commit) ? { commit: p.commit } : {}),
      commands: (p.adds?.commands ?? []).slice(0, 200).map((c) => c.command.slice(0, 100)),
      skills: (p.adds?.skills ?? []).slice(0, 200).map((s) => s.name.slice(0, 100)),
      agents: (p.adds?.agents ?? []).slice(0, 200).map((a) => a.name.slice(0, 100)),
    };
  });
  const seen = new Set<string>();
  const commands: SyncedCommand[] = [];
  for (const c of input.commands) {
    if (!c.command || seen.has(c.command) || commands.length >= 500) continue;
    seen.add(c.command);
    commands.push({
      command: c.command.slice(0, 100),
      title: short(c.title, 200) ?? "",
      text: stripMachinePaths(c.text).slice(0, MAX_TEXT),
      from: c.plugin ? "plugin" : "saved",
      ...(c.plugin ? { plugin: c.plugin.slice(0, 100) } : {}),
      ...(c.hint ? { hint: short(c.hint, 100)! } : {}),
    });
  }
  return { v: EXTENSION_SYNC_VERSION, at, extensions, plugins, commands };
}

const isStr = (v: unknown, max: number): v is string => typeof v === "string" && v.length <= max;
const strList = (v: unknown, max: number): string[] => (Array.isArray(v) ? v.filter((x): x is string => isStr(x, 100)).slice(0, max) : []);

/**
 * Checks a snapshot that came in (from the PC, or from the phone's own storage) before it is used: the right version,
 * the right shapes and sizes, and no machine path left in any command text (they are stripped again). Items that do
 * not fit are dropped; a snapshot that does not fit at all gives undefined.
 *
 * @param raw - What arrived.
 */
export function parseExtensionSnapshot(raw: unknown): ExtensionSyncSnapshot | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const r = raw as Record<string, unknown>;
  if (r.v !== EXTENSION_SYNC_VERSION || typeof r.at !== "number" || !Number.isFinite(r.at)) return undefined;
  if (!Array.isArray(r.extensions) || !Array.isArray(r.plugins) || !Array.isArray(r.commands)) return undefined;
  const extensions = r.extensions.slice(0, 200).flatMap((x): SyncedExtension[] => {
    const e = x as Record<string, unknown>;
    if (!e || !isStr(e.id, 200) || !isStr(e.name, 200) || !isStr(e.version, 50) || !isStr(e.description, 500)) return [];
    const tools = Array.isArray(e.tools) ? e.tools.flatMap((t) => (t && isStr((t as { name?: unknown }).name, 100) ? [{ name: (t as { name: string }).name, description: String((t as { description?: unknown }).description ?? "").slice(0, 300) }] : [])).slice(0, 200) : [];
    const settings = Array.isArray(e.settings) ? e.settings.flatMap((f) => (f && isStr((f as { key?: unknown }).key, 100) ? [{ key: (f as { key: string }).key, title: String((f as { title?: unknown }).title ?? "").slice(0, 200), has: (f as { has?: unknown }).has === true }] : [])).slice(0, 50) : [];
    return [{ id: e.id, name: e.name, version: e.version, description: e.description, ...(isStr(e.author, 200) ? { author: e.author } : {}), tools, settings, approved: e.approved === true }];
  });
  const plugins = r.plugins.slice(0, 200).flatMap((x): SyncedPlugin[] => {
    const p = x as Record<string, unknown>;
    const src = p?.source as Record<string, unknown> | undefined;
    if (!p || !isStr(p.name, 200) || !src || !["folder", "git", "marketplace"].includes(src.kind as string)) return [];
    const kind = src.kind as SyncedPlugin["source"]["kind"];
    const where = kind === "folder" ? undefined : kind === "git" && isStr(src.where, 300) ? shareableGitAddress(src.where) : isStr(src.where, 200) ? stripMachinePaths(src.where) : undefined;
    return [
      {
        name: p.name,
        ...(isStr(p.version, 50) ? { version: p.version } : {}),
        ...(isStr(p.description, 500) ? { description: p.description } : {}),
        ...(isStr(p.author, 200) ? { author: p.author } : {}),
        ...(isStr(p.homepage, 200) && /^https?:\/\//.test(p.homepage) ? { homepage: p.homepage } : {}),
        enabled: p.enabled === true,
        source: { kind, ...(where ? { where } : {}), ...(isStr(src.marketplace, 100) ? { marketplace: src.marketplace } : {}), ...(isStr(src.ref, 100) ? { ref: src.ref } : {}) },
        ...(isStr(p.commit, 40) && /^[0-9a-f]{7,40}$/i.test(p.commit) ? { commit: p.commit } : {}),
        commands: strList(p.commands, 200),
        skills: strList(p.skills, 200),
        agents: strList(p.agents, 200),
      },
    ];
  });
  const commands = r.commands.slice(0, 500).flatMap((x): SyncedCommand[] => {
    const c = x as Record<string, unknown>;
    if (!c || !isStr(c.command, 100) || !c.command || !isStr(c.text, MAX_TEXT) || (c.from !== "saved" && c.from !== "plugin")) return [];
    return [
      {
        command: c.command,
        title: isStr(c.title, 200) ? c.title : "",
        text: stripMachinePaths(c.text),
        from: c.from,
        ...(isStr(c.plugin, 100) ? { plugin: c.plugin } : {}),
        ...(isStr(c.hint, 100) ? { hint: c.hint } : {}),
      },
    ];
  });
  return { v: EXTENSION_SYNC_VERSION, at: r.at, extensions, plugins, commands };
}
