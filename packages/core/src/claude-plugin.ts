/**
 * Reads a Claude Code plugin folder: `.claude-plugin/plugin.json` (optional) and the parts it brings, in Claude Code's
 * layout or at the paths the manifest names:
 * - `skills/<name>/SKILL.md`: KesherAI's skills (the same open format, so the folder is used as it is);
 * - `commands/*.md`: slash commands (`/plugin:command`), with `$ARGUMENTS` and `$1`..`$9`;
 * - `agents/*.md`: sub-agents (frontmatter `name`, `description`, `tools`, `model`);
 * - `hooks/hooks.json`: hooks (hook-runner in plugin-hooks.ts runs them, after the user approves them);
 * - `.mcp.json` or `mcpServers`: MCP servers, started with `CLAUDE_PLUGIN_ROOT` set.
 * Reading only: nothing runs here. A path that leaves the plugin folder, a symbolic link, or a file that is too big is
 * skipped with a warning, so one bad part never hides the others.
 */
import { parseUserConfig, type McpbField } from "./mcpb.js";
import { lstat, readdir, readFile } from "node:fs/promises";
import { basename, join, resolve, sep } from "node:path";
import { discoverSkills, parseSkillMarkdown, type SkillSummary } from "@kesher/skills";
import type { RiskVerdict } from "@kesher/agent";
import { parseAgentFile, type AgentDef } from "./agents.js";
import { classifyApproval } from "./approval-broker.js";
import { parseDependencies, type PluginDependency } from "./plugin-deps.js";
import { HOOK_DEFAULT_MS, HOOK_EVENTS, PROMPT_HOOK_DEFAULT_MS, PROMPT_HOOK_EVENTS, type HookCommand, type HookEvent } from "./plugin-hooks.js";

/** The biggest file read from a plugin (Markdown, JSON). */
const MAX_FILE = 256 * 1024;

/** Claude Code plugin parts with no KesherAI equivalent yet: manifest key, default path, what they are. */
const UNUSED_PARTS: ReadonlyArray<readonly [string, string, string]> = [
  ["outputStyles", "output-styles", "Output styles"],
  ["lspServers", ".lsp.json", "Language servers (LSP)"],
];

/** The manifest fields a marketplace entry may carry itself (Claude's `strict: false` entries, or ones that add to plugin.json). */
const ENTRY_COMPONENT_KEYS = ["skills", "commands", "agents", "hooks", "mcpServers", "userConfig"] as const;
const ENTRY_INFO_KEYS = ["version", "description", "author", "homepage"] as const;
/** The biggest inline definition kept from one marketplace entry (as JSON text). */
const MAX_INLINE = 200 * 1024;

/**
 * Picks the parts a marketplace entry defines itself: components (skills, commands, agents, hooks, MCP servers,
 * settings) and plain information. Nothing else of the entry is taken, and an inline definition over 200 KB is dropped.
 *
 * @param entry - One entry of `marketplace.json`.
 * @returns The parts to lay over the plugin's own `plugin.json`, or undefined when the entry has none.
 */
export function inlineParts(entry: Record<string, unknown>): Record<string, unknown> | undefined {
  const out: Record<string, unknown> = {};
  for (const k of [...ENTRY_COMPONENT_KEYS, ...ENTRY_INFO_KEYS]) if (entry[k] !== undefined) out[k] = entry[k];
  if (!Object.keys(out).length) return undefined;
  return JSON.stringify(out).length <= MAX_INLINE ? out : undefined;
}

/** One kind of part a marketplace entry defines itself, as the marketplace list shows it before install. */
export interface InlinePart {
  kind: (typeof ENTRY_COMPONENT_KEYS)[number];
  /** How many: items of a list or an object, hook handlers, or paths when the entry points at files. */
  count: number;
  /** Hook events or MCP server names (cleaned, at most 8), when the entry names them. */
  names?: string[];
}

/**
 * Says what a marketplace entry adds by itself (Claude's `strict: false` entries), so the marketplace list can show
 * it before the plugin is installed. Pure: reads only the entry's own definition, runs and fetches nothing. Hooks and
 * MCP servers named here still wait for the user's approval after install, as every plugin's do.
 *
 * @param inline - What `inlineParts` took from the entry (or undefined).
 * @returns One line per kind that has something, in a fixed order; empty when the entry defines nothing itself.
 */
export function summarizeInline(inline: Record<string, unknown> | undefined): InlinePart[] {
  if (!inline) return [];
  const clean = (keys: string[]) => keys.map((k) => k.replace(/[^\w.:@-]+/g, "").slice(0, 40)).filter(Boolean).slice(0, 8);
  const sized = (v: unknown): number => (Array.isArray(v) ? v.length : obj(v) ? Object.keys(obj(v)!).length : typeof v === "string" && v.trim() ? 1 : 0);
  const out: InlinePart[] = [];
  for (const kind of ENTRY_COMPONENT_KEYS) {
    const v = inline[kind];
    if (kind === "hooks" && obj(v)) {
      // `{ hooks: { Event: [groups] } }` or `{ Event: [groups] }`, the same two shapes parseHooks reads.
      const events = obj(obj(v)!.hooks) ?? obj(v)!;
      const used = Object.entries(events).filter(([, g]) => Array.isArray(g));
      const handlers = used.reduce((n, [, g]) => n + (g as unknown[]).reduce<number>((m, x) => m + (Array.isArray(obj(x)?.hooks) ? (obj(x)!.hooks as unknown[]).length : 0), 0), 0);
      if (handlers) out.push({ kind, count: handlers, names: clean(used.map(([e]) => e)) });
      continue;
    }
    if (kind === "mcpServers" && obj(v)) {
      const servers = obj(obj(v)!.mcpServers) ?? obj(v)!;
      const names = Object.keys(servers).filter((k) => obj(servers[k]));
      if (names.length) out.push({ kind, count: names.length, names: clean(names) });
      continue;
    }
    const count = Math.min(sized(v), 500);
    if (count) out.push({ kind, count });
  }
  return out;
}

/**
 * Lays a marketplace entry's parts over a plugin manifest. What `plugin.json` already says stays the authority for the
 * information fields; components add up: two lists (or paths) join, two objects merge (the entry wins on the same
 * name), and a part only one side has is taken as it is. A path list on one side and an object on the other cannot
 * be joined: plugin.json's stays and the entry's is reported.
 *
 * @param man - The manifest (`plugin.json`, or empty).
 * @param inline - What `inlineParts` took from the entry.
 * @param warn - Told about a part that could not be added.
 */
export function overlayManifest(man: Record<string, unknown>, inline: Record<string, unknown> | undefined, warn: (w: string) => void = () => undefined): Record<string, unknown> {
  if (!inline) return man;
  const out = { ...man };
  for (const k of ENTRY_INFO_KEYS) if (out[k] === undefined && inline[k] !== undefined) out[k] = inline[k];
  for (const k of ENTRY_COMPONENT_KEYS) {
    const a = man[k];
    const b = inline[k];
    if (b === undefined) continue;
    if (a === undefined) out[k] = b;
    else if (obj(a) && obj(b)) out[k] = { ...a, ...b };
    else if (!!obj(a) !== !!obj(b)) warn(`The marketplace entry's ${k} were not added: plugin.json already names ${k} in another form (a path or a list instead of an object).`);
    else {
      const list = (v: unknown) => (Array.isArray(v) ? v : typeof v === "string" ? [v] : []);
      out[k] = [...list(a), ...list(b)].slice(0, 50);
    }
  }
  return out;
}

/** A slash command from `commands/*.md`. */
export interface PluginCommand {
  /** `plugin:name`. */
  command: string;
  title: string;
  /** The Markdown body, with `$ARGUMENTS` / `$1` still in it. */
  text: string;
  hint?: string;
}

/** An MCP server a plugin declares, with `${CLAUDE_PLUGIN_ROOT}` not yet filled. */
export interface PluginMcp {
  transport: "stdio" | "http";
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
}

/** Everything a plugin adds. */
export interface LoadedPlugin {
  name: string;
  version?: string;
  description?: string;
  author?: string;
  homepage?: string;
  /** Folders whose sub-folders are skills. */
  skillRoots: string[];
  skills: SkillSummary[];
  commands: PluginCommand[];
  agents: AgentDef[];
  /** The hook commands (all events; only {@link HOOK_EVENTS} run). */
  hooks: HookCommand[];
  mcpServers: Record<string, PluginMcp>;
  /** The settings the plugin asks the user for (`userConfig`), filled in on its card; `${user_config.KEY}` in its MCP servers uses them. */
  userConfig: Record<string, McpbField>;
  /** The other plugins this one needs (`dependencies`); the store shows which are installed. */
  dependencies: PluginDependency[];
  /** Things skipped or not supported, each a short English sentence. */
  warnings: string[];
}

const obj = (v: unknown): Record<string, unknown> | undefined => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined);
const str = (v: unknown, max = 500): string | undefined => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : undefined);
const strMap = (v: unknown): Record<string, string> => Object.fromEntries(Object.entries(obj(v) ?? {}).filter((e): e is [string, string] => typeof e[1] === "string").slice(0, 100));

/**
 * A path from a manifest, checked to stay inside the plugin.
 *
 * @param root - The plugin's folder.
 * @param rel - The path as written (`./commands`, `agents/a.md`).
 * @returns The absolute path, or undefined when it leaves the folder.
 */
export function insidePlugin(root: string, rel: string): string | undefined {
  if (!rel || rel.includes("\0") || /^([a-zA-Z]:|[\\/])/.test(rel)) return undefined;
  const abs = resolve(root, rel);
  return abs === resolve(root) || abs.startsWith(resolve(root) + sep) ? abs : undefined;
}

/** Reads one text file of the plugin; undefined when missing, a link or too big. */
async function readText(abs: string, warn: (w: string) => void, rel: string): Promise<string | undefined> {
  const st = await lstat(abs).catch(() => undefined);
  if (!st) return undefined;
  if (st.isSymbolicLink() || !st.isFile()) return void warn(`${rel} is not a regular file, so it was skipped.`);
  if (st.size > MAX_FILE) return void warn(`${rel} is bigger than 256 KB, so it was skipped.`);
  return readFile(abs, "utf8");
}

/** The paths a manifest field names: one, a list, or none (then the default). */
function pathsOf(v: unknown, fallback: string): string[] {
  if (typeof v === "string") return [v];
  if (Array.isArray(v)) return v.filter((x): x is string => typeof x === "string").slice(0, 50);
  return v === undefined ? [fallback] : [];
}

/** The `.md` files a path names: the file itself, or the files of a folder (one level of folders down, `dir:name`). */
async function markdownIn(root: string, rel: string, warn: (w: string) => void): Promise<Array<{ name: string; abs: string; rel: string }>> {
  const abs = insidePlugin(root, rel);
  if (!abs) {
    warn(`The path ${rel.slice(0, 80)} leaves the plugin folder, so it was skipped.`);
    return [];
  }
  const st = await lstat(abs).catch(() => undefined);
  if (!st || st.isSymbolicLink()) return [];
  if (st.isFile()) return abs.endsWith(".md") ? [{ name: basename(abs, ".md"), abs, rel }] : [];
  const out: Array<{ name: string; abs: string; rel: string }> = [];
  for (const e of (await readdir(abs, { withFileTypes: true }).catch(() => [])).sort((a, b) => a.name.localeCompare(b.name))) {
    if (e.isFile() && e.name.endsWith(".md")) out.push({ name: basename(e.name, ".md"), abs: join(abs, e.name), rel: `${rel}/${e.name}` });
    else if (e.isDirectory() && !e.isSymbolicLink()) {
      for (const f of (await readdir(join(abs, e.name), { withFileTypes: true }).catch(() => [])).filter((x) => x.isFile() && x.name.endsWith(".md"))) out.push({ name: `${e.name}:${basename(f.name, ".md")}`, abs: join(abs, e.name, f.name), rel: `${rel}/${e.name}/${f.name}` });
    }
  }
  return out.slice(0, 200);
}

/**
 * Turns the `hooks` of a `hooks.json` (or a manifest) into commands.
 *
 * @param json - `{ hooks: { Event: [{ matcher, hooks: [{ type, command, timeout }] }] } }` (the outer `hooks` is optional).
 * @param plugin - The plugin's name.
 * @param root - The plugin's folder.
 * @param warn - Told about what is skipped.
 */
export function parseHooks(json: unknown, plugin: string, root: string, warn: (w: string) => void): HookCommand[] {
  const top = obj(json);
  const events = obj(top?.hooks) ?? top ?? {};
  const out: HookCommand[] = [];
  for (const [event, groups] of Object.entries(events)) {
    if (!Array.isArray(groups)) continue;
    if (!(HOOK_EVENTS as readonly string[]).includes(event)) {
      warn(`The ${event} hook is not used by KesherAI.`);
      continue;
    }
    for (const g of groups.slice(0, 50)) {
      const group = obj(g);
      for (const h of Array.isArray(group?.hooks) ? group!.hooks.slice(0, 50) : []) {
        const hook = obj(h);
        // A prompt hook asks the local model (plugin-hooks.ts); only on the events where KesherAI acts on its answer.
        // An agent hook also lets the model look in the chat's folder, read only (plugin-agent-hook.ts).
        const asks = (hook?.type === "prompt" || hook?.type === "agent") && !!str(hook.prompt, 8000) && PROMPT_HOOK_EVENTS.includes(event as HookEvent);
        if (asks && hook?.type === "agent") warn(`A ${event} agent hook asks the local model, which may only list, search and read files in the chat's folder.`);
        const isPrompt = asks;
        const command = isPrompt ? str(hook!.prompt, 8000) : str(hook?.command, 4000);
        if ((hook?.type !== "command" && !isPrompt) || !command) {
          warn(hook?.type === "prompt" || hook?.type === "agent" ? `A ${event} ${hook.type} hook was skipped (prompt hooks are used on ${PROMPT_HOOK_EVENTS.join(", ")}).` : `A ${event} hook that is not a command was skipped.`);
          continue;
        }
        // `timeout` is in seconds (Claude Code); `timeoutMs` is accepted too.
        const ms = typeof hook!.timeoutMs === "number" ? hook!.timeoutMs : typeof hook!.timeout === "number" ? hook!.timeout * 1000 : isPrompt && hook!.type === "prompt" ? PROMPT_HOOK_DEFAULT_MS : HOOK_DEFAULT_MS;
        out.push({ plugin, root, event, ...(str(group?.matcher, 200) ? { matcher: str(group?.matcher, 200)! } : {}), command, ...(isPrompt ? { type: "prompt" as const } : {}), ...(isPrompt && hook!.type === "agent" ? { agent: true as const } : {}), timeoutMs: Math.round(ms), ...(hook!.onFailure === "block" && !isPrompt ? { onFailure: "block" as const } : {}) });
      }
    }
  }
  return out.slice(0, 100);
}

/**
 * Turns a `.mcp.json` / `mcpServers` object into servers.
 *
 * @param json - `{ mcpServers: { name: { command, args, env } | { type: "http", url, headers } } }` (the outer key is optional).
 * @param warn - Told about what is skipped.
 */
export function parseMcpServers(json: unknown, warn: (w: string) => void): Record<string, PluginMcp> {
  const top = obj(json);
  const servers = obj(top?.mcpServers) ?? top ?? {};
  const out: Record<string, PluginMcp> = {};
  for (const [name, raw] of Object.entries(servers).slice(0, 30)) {
    const s = obj(raw);
    if (!/^[\w.-]{1,40}$/.test(name) || !s) continue;
    if (str(s.command)) out[name] = { transport: "stdio", command: str(s.command)!, args: Array.isArray(s.args) ? s.args.filter((a): a is string => typeof a === "string").slice(0, 100) : [], env: strMap(s.env) };
    else if (str(s.url) && /^https?:\/\//.test(str(s.url)!)) out[name] = { transport: "http", url: str(s.url)!, headers: strMap(s.headers) };
    else warn(`The MCP server "${name}" has no command or address, so it was skipped.`);
  }
  return out;
}

/** Fills `${CLAUDE_PLUGIN_ROOT}` (and `$CLAUDE_PLUGIN_ROOT`) in a text. */
export function withPluginRoot(text: string, root: string): string {
  return text.replaceAll("${CLAUDE_PLUGIN_ROOT}", root).replaceAll("$CLAUDE_PLUGIN_ROOT", root);
}

/**
 * Reads a plugin folder.
 *
 * @param root - The plugin's folder.
 * @param fallbackName - The name when the manifest has none (the folder's or the marketplace's name).
 * @param inline - Parts the marketplace entry defines itself (`inlineParts`), laid over the manifest. They go through the
 *   same path checks, caps and approvals as the plugin's own files.
 * @returns Everything the plugin adds, and what was skipped.
 */
export async function loadPlugin(root: string, fallbackName = basename(root), inline?: Record<string, unknown>): Promise<LoadedPlugin> {
  const warnings: string[] = [];
  const warn = (w: string) => void (warnings.length < 40 && warnings.push(w));
  let man: Record<string, unknown> = {};
  const text = await readText(join(root, ".claude-plugin", "plugin.json"), warn, ".claude-plugin/plugin.json");
  if (text !== undefined) {
    try {
      man = obj(JSON.parse(text)) ?? {};
    } catch {
      warn("plugin.json is not valid JSON, so the standard folders were used.");
    }
  }
  // A part that only the marketplace entry gave as an object does not switch off the plugin's standard folder.
  const own = new Set(Object.keys(man));
  man = overlayManifest(man, inline, warn);
  const alsoDefault = (k: string) => !own.has(k) && !!obj(man[k]);
  const name = (str(man.name, 60) ?? fallbackName).toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "plugin";
  const author = str(man.author, 100) ?? str(obj(man.author)?.name, 100);

  // Skills.
  const skillRoots: string[] = [];
  for (const rel of pathsOf(man.skills, "skills")) {
    const abs = insidePlugin(root, rel);
    if (!abs) warn(`The path ${rel.slice(0, 80)} leaves the plugin folder, so it was skipped.`);
    else skillRoots.push(abs);
  }
  const skills = await discoverSkills(skillRoots);

  // Commands: files or folders, or a map `{ name: { source | content, description } }`.
  const commands: PluginCommand[] = [];
  const addCommand = (cname: string, body: string, desc?: string) => {
    const { frontmatter, body: md } = parseSkillMarkdown(body);
    const title = (frontmatter.description ?? desc ?? md.split("\n").find((l) => l.trim())?.replace(/^#+\s*/, "") ?? cname).slice(0, 120);
    if (md.trim() && commands.length < 200) commands.push({ command: `${name}:${cname}`.toLowerCase(), title, text: md.trim().slice(0, 20_000), ...(frontmatter["argument-hint"] ? { hint: frontmatter["argument-hint"].slice(0, 100) } : {}) });
  };
  const cmds = man.commands;
  if (obj(cmds)) {
    for (const [cname, v] of Object.entries(obj(cmds)!).slice(0, 100)) {
      const c = obj(v);
      const inline = str(c?.content, 20_000);
      const src = str(c?.source);
      const abs = src ? insidePlugin(root, src) : undefined;
      const body = inline ?? (abs ? await readText(abs, warn, src!) : undefined);
      if (body) addCommand(cname, body, str(c?.description, 120));
      else warn(`The command ${cname.slice(0, 40)} has no readable text, so it was skipped.`);
    }
  }
  if (!obj(cmds) || alsoDefault("commands")) {
    for (const rel of pathsOf(obj(cmds) ? undefined : cmds, "commands")) {
      for (const f of await markdownIn(root, rel, warn)) {
        const body = await readText(f.abs, warn, f.rel);
        if (body) addCommand(f.name, body);
      }
    }
  }

  // Agents.
  const agents: AgentDef[] = [];
  for (const rel of pathsOf(man.agents, "agents")) {
    for (const f of await markdownIn(root, rel, warn)) {
      const body = await readText(f.abs, warn, f.rel);
      const a = body ? parseAgentFile(body, f.name) : undefined;
      if (a && agents.length < 50) agents.push({ ...a, name: `${name}:${a.name}`.slice(0, 60) });
      else if (body) warn(`${f.rel} is not a valid agent file (it needs name, description and instructions).`);
    }
  }

  // Hooks: inline object, a path, or hooks/hooks.json.
  let hooks: HookCommand[] = [];
  const hk = man.hooks;
  if (obj(hk)) hooks = parseHooks(hk, name, root, warn);
  if (!obj(hk) || alsoDefault("hooks")) {
    for (const rel of pathsOf(obj(hk) ? undefined : hk, "hooks/hooks.json")) {
      const abs = insidePlugin(root, rel);
      const t = abs ? await readText(abs, warn, rel) : undefined;
      if (t === undefined) continue;
      try {
        hooks.push(...parseHooks(JSON.parse(t), name, root, warn));
      } catch {
        warn(`${rel} is not valid JSON, so its hooks were skipped.`);
      }
    }
  }

  // MCP servers: inline, a path, or .mcp.json.
  let mcpServers: Record<string, PluginMcp> = {};
  const ms = man.mcpServers;
  if (obj(ms)) mcpServers = parseMcpServers(ms, warn);
  if (!obj(ms) || alsoDefault("mcpServers")) {
    for (const rel of pathsOf(obj(ms) ? undefined : ms, ".mcp.json")) {
      const abs = insidePlugin(root, rel);
      const t = abs ? await readText(abs, warn, rel) : undefined;
      if (t === undefined) continue;
      try {
        mcpServers = { ...mcpServers, ...parseMcpServers(JSON.parse(t), warn) };
      } catch {
        warn(`${rel} is not valid JSON, so its MCP servers were skipped.`);
      }
    }
  }
  let userConfig: Record<string, McpbField> = {};
  if (man.userConfig !== undefined) {
    try {
      userConfig = parseUserConfig(man.userConfig);
    } catch (e) {
      warn(`The plugin's settings (userConfig) were skipped: ${(e as Error).message}`);
    }
  }
  // Parts KesherAI has no equivalent for: listed, so the user sees what of the plugin does not work here.
  for (const [key, path, what] of UNUSED_PARTS) {
    if (man[key] !== undefined || (await lstat(join(root, path)).then(() => true, () => false))) warn(`${what} (${path}) are not used by KesherAI.`);
  }
  return { name, ...(str(man.version, 50) ? { version: str(man.version, 50)! } : {}), ...(str(man.description, 500) ? { description: str(man.description, 500)! } : {}), ...(author ? { author } : {}), ...(str(man.homepage, 200) ? { homepage: str(man.homepage, 200)! } : {}), skillRoots, skills, commands, agents, hooks, mcpServers, userConfig, dependencies: parseDependencies(man.dependencies), warnings };
}

/** One tool call an agent hook makes, with how the chat's approval card would show it. */
export interface HookToolCall {
  plugin: string;
  event: string;
  tool: string;
  input?: Record<string, unknown>;
  folder?: string;
}

/** What the approval card shows for a hook's tool call, and the risk the chat's own rules give it. */
export interface HookApprovalRequest {
  call: HookToolCall;
  verdict: RiskVerdict;
  reason: string;
}

/**
 * Gates a tool call made by a plugin's agent hook: it goes through the same approval as a chat tool call. There is
 * no bypass (every call asks, a LOW one too), a dangerous call is HIGH or blocked and so is approved at the computer
 * only (the card says so), and a refusal, an error or no answer refuses the call for the hook too.
 *
 * @param call - The tool call the hook wants to make.
 * @param ask - Raises the approval card; resolves true only when the user approved.
 * @returns `{ allowed: true }` only when approved, else `{ allowed: false, reason }` (the call is not run).
 */
export async function gateHookToolCall(call: HookToolCall, ask: (r: HookApprovalRequest) => Promise<boolean>): Promise<{ allowed: boolean; reason?: string }> {
  const reason = `The ${call.event} hook of the plugin ${call.plugin} wants to use ${call.tool}.`;
  const verdict = classifyApproval({ name: call.tool, ...(call.input ? { input: call.input } : {}), ...(call.folder ? { folder: call.folder } : {}), reason });
  const approved = await ask({ call, verdict, reason }).then((v) => v === true, () => false);
  return approved ? { allowed: true } : { allowed: false, reason: `${call.tool} was refused for the ${call.plugin} hook.` };
}
