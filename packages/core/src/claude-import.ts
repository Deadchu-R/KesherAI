/**
 * "Import from Claude": finds what the user already has in Claude Desktop and Claude Code on this computer and brings it
 * into KesherAI, item by item, with a result for each (works / partly / not, and why). Reading only until the user picks
 * items: nothing is copied or started by the scan. Paths are worked out at run time from the user's home folder and
 * environment, never fixed in the code; the page never receives a path, only item ids that are looked up again here.
 *
 * What is imported:
 * - online connectors and servers from Claude Desktop's config (mcp-import.ts: reused, secrets are not copied);
 * - Claude Desktop extensions (its `Claude Extensions` folder): the files and the settings that are not secret (a secret
 *   sits in the system keychain, so the extension stays off until it is entered again: "partly");
 * - Claude Code plugins (`~/.claude/plugins`) and their marketplaces;
 * - `~/.claude/skills` (copied as skills) and `~/.claude/commands` (saved as `/` prompts that take `$ARGUMENTS`);
 * - `~/.claude/agents` (Claude Code's user sub-agents): saved as personas with "when to use", so every chat's model can
 *   hand them work. A tools list or model choice is not kept (a persona agent uses the chat's model and read-only tools,
 *   or works in its own copy of the project when the file allows Edit / Write): "partly", with why.
 */
import { lstat, readdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { copyPlugin, gitAddress, PluginError, type ClaudePluginStore } from "./claude-plugin-store.js";
import { findMcpServers, importMcpServer, mcpSources, storeAppSources, type FoundMcpServer } from "./mcp-import.js";
import { ExtensionStore, McpbError, type McpbValue } from "./mcpb.js";
import { parseSkillMarkdown } from "@kesher/skills";
import { parseAgentFile, type AgentDef } from "./agents.js";
import type { McpManager } from "./mcp.js";
import type { Personas } from "./personas.js";
import type { Prompts } from "./prompts.js";

/** The kinds of thing the page lists. */
export type ImportKind = "connector" | "extension" | "marketplace" | "plugin" | "skill" | "command" | "agent";

/** What the page shows for one thing it found. */
export interface ImportItem {
  /** `kind:name`; the page sends it back to import. */
  id: string;
  kind: ImportKind;
  name: string;
  /** A short line (version, or what it points to); never a path or a secret. */
  detail?: string;
  /** Already in KesherAI. */
  have: boolean;
  /** What is likely to happen: `works` or `partly` (with `why`). */
  expect: "works" | "partly";
  why?: string;
}

/** How one item went. */
export interface ImportResult {
  id: string;
  status: "works" | "partly" | "not";
  /** The reason (English; the page shows it as given). */
  why?: string;
}

/** What the import needs. */
export interface ImportDeps {
  extensions: ExtensionStore;
  plugins: ClaudePluginStore;
  mcp: McpManager;
  prompts: Prompts;
  /** Where `~/.claude/agents` go (as personas with "when to use"); absent = agents are not listed. */
  personas?: Personas;
  /** KesherAI's skills folder. */
  skillsDir: string;
  home?: string;
  env?: NodeJS.ProcessEnv;
}

const MAX_FILE = 100 * 1024 * 1024;

/** The Claude Desktop data folders that exist on this computer (Windows, macOS, Linux and the Store package). */
async function desktopDirs(home: string, env: NodeJS.ProcessEnv): Promise<string[]> {
  const sources = [...mcpSources(home, env).filter((s) => s.app === "Claude Desktop"), ...(await storeAppSources(home, env).catch(() => []))].map((s) => dirname(s.file));
  const linux = join(env.XDG_CONFIG_HOME ?? join(home, ".config"), "Claude");
  const out: string[] = [];
  for (const d of [...sources, linux]) if (!out.includes(d) && (await lstat(d).catch(() => undefined))?.isDirectory()) out.push(d);
  return out;
}

const readJson = async (file: string): Promise<Record<string, unknown> | undefined> => {
  try {
    const j = JSON.parse(await readFile(file, "utf8")) as unknown;
    return j && typeof j === "object" && !Array.isArray(j) ? (j as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
};

/** The folders in a folder (not links). */
async function subdirs(dir: string): Promise<string[]> {
  return (await readdir(dir, { withFileTypes: true }).catch(() => [])).filter((e) => e.isDirectory() && !e.isSymbolicLink()).map((e) => e.name).sort();
}

/** One Claude Desktop extension on disk: its folder, manifest and saved settings. */
interface DesktopExtension {
  id: string;
  dir: string;
  manifest: Record<string, unknown>;
  settings: Record<string, unknown>;
  enabled: boolean;
}

async function desktopExtensions(home: string, env: NodeJS.ProcessEnv): Promise<DesktopExtension[]> {
  const out: DesktopExtension[] = [];
  for (const base of await desktopDirs(home, env)) {
    for (const id of await subdirs(join(base, "Claude Extensions"))) {
      const dir = join(base, "Claude Extensions", id);
      const manifest = await readJson(join(dir, "manifest.json"));
      if (!manifest) continue;
      const st = await readJson(join(base, "Claude Extensions Settings", `${id}.json`));
      const cfg = st?.userConfig;
      out.push({ id, dir, manifest, settings: cfg && typeof cfg === "object" ? (cfg as Record<string, unknown>) : {}, enabled: st?.isEnabled !== false });
    }
  }
  return out;
}

/** One Claude Code plugin the user installed. */
interface CodePlugin {
  name: string;
  market?: string;
  dir: string;
  version?: string;
}

/** The plugins and marketplaces of `~/.claude/plugins` (both the older and the newer file shapes). */
async function codePlugins(home: string): Promise<{ plugins: CodePlugin[]; markets: Array<{ name: string; source: string }> }> {
  const root = join(home, ".claude", "plugins");
  const plugins: CodePlugin[] = [];
  const installed = await readJson(join(root, "installed_plugins.json"));
  const map = (installed?.plugins && typeof installed.plugins === "object" ? installed.plugins : {}) as Record<string, unknown>;
  for (const [key, v] of Object.entries(map)) {
    const first = (Array.isArray(v) ? v[0] : v) as { installPath?: unknown; version?: unknown } | undefined;
    const [name, market] = key.split("@");
    if (!name || typeof first?.installPath !== "string") continue;
    plugins.push({ name, ...(market ? { market } : {}), dir: first.installPath, ...(typeof first.version === "string" ? { version: first.version } : {}) });
  }
  const markets: Array<{ name: string; source: string }> = [];
  const known = await readJson(join(root, "known_marketplaces.json"));
  for (const [name, v] of Object.entries(known ?? {})) {
    const s = (v as { source?: { source?: string; repo?: string; url?: string } } | undefined)?.source;
    const addr = s?.source === "github" && s.repo ? s.repo : typeof s?.url === "string" ? s.url : undefined;
    if (addr && gitAddress(addr)) markets.push({ name, source: addr });
  }
  return { plugins, markets };
}

/** The `.md` files of a folder, as `name` -> text (small files only). */
async function markdownFiles(dir: string): Promise<Array<{ name: string; text: string }>> {
  const out: Array<{ name: string; text: string }> = [];
  for (const e of (await readdir(dir, { withFileTypes: true }).catch(() => [])).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!e.isFile() || e.isSymbolicLink() || !e.name.endsWith(".md")) continue;
    const text = await readFile(join(dir, e.name), "utf8").catch(() => "");
    if (text && text.length < 256 * 1024) out.push({ name: basename(e.name, ".md"), text });
  }
  return out.slice(0, 200);
}

/** The command name KesherAI's saved prompts accept. */
const commandId = (n: string) => n.trim().toLowerCase().replace(/[^\p{L}\p{N}_-]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, 40);

/** Claude Code's user sub-agents (`~/.claude/agents/*.md`) that parse, by file name; broken files are listed as `not`. */
async function userAgents(home: string): Promise<Array<{ file: string; agent?: AgentDef }>> {
  return (await markdownFiles(join(home, ".claude", "agents"))).slice(0, 50).map((f) => {
    const agent = parseAgentFile(f.text, f.name);
    return agent ? { file: f.name, agent } : { file: f.name };
  });
}

/** Why an imported agent works only in part: what a persona does not keep (English, shown as given). */
function agentLoss(a: AgentDef): string | undefined {
  const lost = [a.tools?.length ? "its tool list" : "", a.model || a.tier ? "its model choice" : "", a.background ? "running in the background" : "", a.maxTurns || a.maxMinutes ? "its step and time limits" : ""].filter(Boolean);
  return lost.length ? `Saved as a persona agent; ${lost.length > 1 ? `${lost.slice(0, -1).join(", ")} and ${lost[lost.length - 1]}` : lost[0]} ${lost.length > 1 ? "are" : "is"} not kept (it uses the chat's model and ${a.write ? "works in its own copy of the project" : "read-only tools"}).` : undefined;
}

/**
 * Looks for what can be imported (reads only).
 *
 * @param d - KesherAI's stores, and (for tests) the home folder.
 * @returns The things found, each marked as already in KesherAI or not.
 */
export async function scanClaude(d: ImportDeps): Promise<ImportItem[]> {
  const home = d.home ?? homedir();
  const env = d.env ?? process.env;
  const items: ImportItem[] = [];
  await d.mcp.load();
  const mine = d.mcp.list();
  for (const f of (await findMcpServers(mcpSources(home, env))).filter((x: FoundMcpServer) => x.app === "Claude Desktop")) {
    const have = mine.some((m) => (f.url ? m.url === f.url : m.command === f.command && JSON.stringify(m.args ?? []) === JSON.stringify(f.args ?? [])));
    items.push({ id: `connector:${f.name}`, kind: "connector", name: f.name, detail: f.url ? new URL(f.url).host : f.command, have, expect: f.envNames.length || f.headerNames.length ? "partly" : "works", ...(f.envNames.length || f.headerNames.length ? { why: "Keys are not copied: add them in the connector's settings." } : {}) });
  }
  const haveExt = new Set((await d.extensions.list()).map((e) => e.id));
  for (const e of await desktopExtensions(home, env)) {
    const name = String(e.manifest.display_name ?? e.manifest.name ?? e.id).slice(0, 80);
    const secret = Object.values((e.manifest.user_config ?? {}) as Record<string, { sensitive?: boolean }>).some((f) => f?.sensitive);
    items.push({ id: `extension:${e.id}`, kind: "extension", name, ...(typeof e.manifest.version === "string" ? { detail: e.manifest.version } : {}), have: haveExt.has(ExtensionStore.idOf(String(e.manifest.name ?? e.id))), expect: secret ? "partly" : "works", ...(secret ? { why: "Its secret settings are in the system keychain: enter them again." } : {}) });
  }
  const code = await codePlugins(home);
  const havePlugins = new Set((await d.plugins.list()).map((p) => p.name));
  const haveMarkets = new Set((await d.plugins.marketplaces()).map((m) => m.name));
  for (const m of code.markets) items.push({ id: `marketplace:${m.name}`, kind: "marketplace", name: m.name, detail: m.source.replace(/^https:\/\//, ""), have: haveMarkets.has(m.name), expect: "works" });
  for (const p of code.plugins) items.push({ id: `plugin:${p.name}`, kind: "plugin", name: p.name, ...(p.version || p.market ? { detail: [p.version, p.market].filter(Boolean).join(" · ") } : {}), have: havePlugins.has(p.name.toLowerCase()), expect: "works" });
  const haveSkills = new Set(await subdirs(d.skillsDir));
  for (const s of await subdirs(join(home, ".claude", "skills"))) items.push({ id: `skill:${s}`, kind: "skill", name: s, have: haveSkills.has(s), expect: "works" });
  const haveCmd = new Set((await d.prompts.list()).map((p) => p.command));
  for (const c of await markdownFiles(join(home, ".claude", "commands"))) {
    const n = commandId(c.name);
    items.push({ id: `command:${c.name}`, kind: "command", name: `/${n}`, have: haveCmd.has(n), expect: "works" });
  }
  if (d.personas) {
    const havePersona = new Set((await d.personas.list()).map((p) => p.name.toLowerCase()));
    for (const { file, agent } of await userAgents(home)) {
      const why = agent ? agentLoss(agent) : "It has no frontmatter with a name and description, or no instructions.";
      items.push({ id: `agent:${file}`, kind: "agent", name: agent?.name ?? file, ...(agent ? { detail: agent.description.slice(0, 80) } : {}), have: !!agent && havePersona.has(agent.name.toLowerCase()), expect: why ? "partly" : "works", ...(why ? { why } : {}) });
    }
  }
  return items;
}

/** Reads a folder's files for {@link ExtensionStore.installFiles}: no links, size limits. */
async function readFolder(dir: string): Promise<Map<string, Uint8Array>> {
  const out = new Map<string, Uint8Array>();
  let total = 0;
  const walk = async (rel: string): Promise<void> => {
    for (const e of await readdir(join(dir, rel), { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) await walk(r);
      else if (e.isFile()) {
        const buf = await readFile(join(dir, r));
        total += buf.length;
        if (buf.length > MAX_FILE || total > 5 * MAX_FILE || out.size > 20_000) throw new McpbError("The extension is too big.");
        out.set(r, buf);
      }
    }
  };
  await walk("");
  return out;
}

/**
 * Imports the chosen items.
 *
 * @param d - KesherAI's stores.
 * @param ids - Item ids from {@link scanClaude} (anything not found now is reported as not imported).
 * @returns One result per id.
 */
export async function importFromClaude(d: ImportDeps, ids: string[]): Promise<ImportResult[]> {
  const home = d.home ?? homedir();
  const env = d.env ?? process.env;
  const want = new Set(ids.slice(0, 500));
  const results: ImportResult[] = [];
  const done = (id: string, status: ImportResult["status"], why?: string) => void results.push({ id, status, ...(why ? { why } : {}) });
  const found = new Set((await scanClaude(d)).map((i) => i.id));
  for (const id of want) if (!found.has(id)) done(id, "not", "Not found on this computer any more.");
  const has = (id: string) => want.has(id) && found.has(id);

  // Connectors.
  await d.mcp.load();
  for (const f of (await findMcpServers(mcpSources(home, env))).filter((x) => x.app === "Claude Desktop")) {
    const id = `connector:${f.name}`;
    if (!has(id)) continue;
    try {
      const cfg = await importMcpServer("Claude Desktop", f.name, false, new Set(d.mcp.list().map((m) => m.id)), mcpSources(home, env));
      if (!cfg) done(id, "not", "KesherAI could not read this server's settings.");
      else {
        await d.mcp.upsert(cfg);
        done(id, f.envNames.length || f.headerNames.length ? "partly" : "works", f.envNames.length || f.headerNames.length ? "Added turned off; add its keys, then turn it on." : undefined);
      }
    } catch (e) {
      done(id, "not", (e as Error).message);
    }
  }

  // Claude Desktop extensions.
  for (const e of await desktopExtensions(home, env)) {
    const id = `extension:${e.id}`;
    if (!has(id)) continue;
    try {
      const fields = (e.manifest.user_config ?? {}) as Record<string, { sensitive?: boolean }>;
      const plain = Object.fromEntries(Object.entries(e.settings).filter(([k]) => !fields[k]?.sensitive)) as Record<string, McpbValue>;
      const info = await d.extensions.installFiles(await readFolder(e.dir), plain);
      // Nothing runs before the user approves this bundle on the Extensions page (the import does not approve it).
      const why = [info.approved ? "" : "approve what it runs", info.ready ? "" : "fill in its settings (secret ones are not copied)"].filter(Boolean).join(" and ");
      done(id, why ? "partly" : "works", why ? `Installed, but it stays off until you ${why} on the Extensions page.` : undefined);
    } catch (err) {
      done(id, "not", err instanceof McpbError ? err.message : (err as Error).message);
    }
  }

  // Claude Code marketplaces, then plugins.
  const code = await codePlugins(home);
  for (const m of code.markets) {
    const id = `marketplace:${m.name}`;
    if (!has(id)) continue;
    try {
      await d.plugins.addMarketplace(m.source);
      done(id, "works");
    } catch (err) {
      done(id, "not", (err as Error).message);
    }
  }
  for (const p of code.plugins) {
    const id = `plugin:${p.name}`;
    if (!has(id)) continue;
    try {
      const info = await d.plugins.installFolder(p.dir);
      const waits = info.hooks === "needs-approval" || info.mcp === "needs-approval";
      done(id, waits ? "partly" : "works", waits ? "Installed. Its hooks and MCP servers do not run until you approve them." : undefined);
    } catch (err) {
      done(id, "not", err instanceof PluginError ? err.message : (err as Error).message);
    }
  }

  // Skills: the folders are copied as they are.
  for (const s of await subdirs(join(home, ".claude", "skills"))) {
    const id = `skill:${s}`;
    if (!has(id)) continue;
    try {
      const text = await readFile(join(home, ".claude", "skills", s, "SKILL.md"), "utf8").catch(() => undefined);
      if (!text || !parseSkillMarkdown(text).frontmatter.description) throw new PluginError("It has no SKILL.md with a description.");
      if ((await subdirs(d.skillsDir)).includes(s)) throw new PluginError("KesherAI already has a skill with this name.");
      await copyPlugin(join(home, ".claude", "skills", s), join(d.skillsDir, s));
      done(id, "works");
    } catch (err) {
      done(id, "not", (err as Error).message);
    }
  }

  // Commands: saved as prompts; `$ARGUMENTS` and `$1` keep working (the chat fills them).
  for (const c of await markdownFiles(join(home, ".claude", "commands"))) {
    const id = `command:${c.name}`;
    if (!has(id)) continue;
    try {
      const { frontmatter, body } = parseSkillMarkdown(c.text);
      await d.prompts.save({ command: c.name, title: frontmatter.description ?? c.name, text: body.trim() || c.text });
      done(id, "works");
    } catch (err) {
      done(id, "not", (err as Error).message);
    }
  }

  // Sub-agents: saved as personas with "when to use" (a persona of the same name is never overwritten).
  if (d.personas) {
    for (const { file, agent } of await userAgents(home)) {
      const id = `agent:${file}`;
      if (!has(id)) continue;
      try {
        if (!agent) throw new PluginError("It has no frontmatter with a name and description, or no instructions.");
        if ((await d.personas.list()).some((p) => p.name.toLowerCase() === agent.name.toLowerCase())) throw new PluginError("KesherAI already has a persona with this name.");
        await d.personas.save({ name: agent.name, icon: "🤖", instructions: agent.instructions, agentWhen: agent.description, ...(agent.write ? { agentWrite: true } : {}) });
        const why = agentLoss(agent);
        done(id, why ? "partly" : "works", why);
      } catch (err) {
        done(id, "not", (err as Error).message);
      }
    }
  }
  return results;
}
