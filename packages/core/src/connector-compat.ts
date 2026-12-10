/**
 * "Does it work here?" for everything that came from Claude (WORK_LIST category 8): online connectors, Claude Desktop
 * extensions (`.mcpb`) and Claude Code plugins. Each gets one verdict (works / partly / not) and the reasons, plus what
 * the owner still has to do (`todo`). Pure: it only reads the states the stores already report, so it is tested on its
 * own and the same answer feeds the page, the chat card and the `connector_compat` tool.
 *
 * Reasons are codes with a short English `detail`; the interface words them in Hebrew and English
 * (apps/web/src/connector-compat-view.ts). Nothing here runs a program or touches the network.
 */
import type { PluginInfo } from "./claude-plugin-store.js";
import type { McpServerConfig, McpServerStatus } from "./mcp.js";
import type { ExtensionInfo } from "./mcpb.js";

/** The verdict: it does what it does on Claude, only part of it, or nothing. */
export type CompatVerdict = "works" | "partly" | "not";

/** Why an item is not a clear "works" (`limit`: something is missing here for good) or what it is only worth knowing (`info`). */
export type CompatReasonCode =
  | "unused-parts"
  | "skipped-files"
  | "hook-events"
  | "prompt-hooks"
  | "empty"
  | "dependency-version"
  | "runtime"
  | "signature-invalid"
  | "signature-untrusted"
  | "no-sandbox"
  | "no-tools"
  | "connect-error"
  | "off";

/** One reason. */
export interface CompatReason {
  code: CompatReasonCode;
  /** `limit` lowers the verdict to "partly"; `info` only informs. */
  level: "limit" | "info";
  /** A short English detail (a name, a count, an error), never a secret. */
  detail?: string;
}

/** What the owner still has to do before it works (each is a button or a line on the page). */
export type CompatTodo = "turn-on" | "approve-hooks" | "approve-servers" | "approve-extension" | "fill-settings" | "install-dependency" | "sign-in" | "more-access";

/** One checked item. */
export interface CompatItem {
  kind: "connector" | "extension" | "plugin";
  /** The server id, extension id or plugin name. */
  id: string;
  name: string;
  verdict: CompatVerdict;
  reasons: CompatReason[];
  todo: CompatTodo[];
  /** A short count of what it brings (`3 skills, 2 commands`), English; the page builds its own from `counts`. */
  counts?: Record<string, number>;
}

/** What {@link checkCompat} reads. */
export interface CompatInput {
  plugins: readonly PluginInfo[];
  extensions: readonly ExtensionInfo[];
  /** The MCP list (servers that belong to an extension or a plugin are checked with their owner, not here). */
  connectors: ReadonlyArray<Pick<McpServerConfig, "id" | "name" | "transport" | "enabled" | "managed"> & { status: McpServerStatus }>;
}

/** The whole answer. */
export interface CompatReport {
  items: CompatItem[];
  summary: Record<CompatVerdict, number>;
}

/** The most items of one kind in a report. */
const MAX_ITEMS = 200;

/** Cuts an error to one safe line: no newlines, no long tokens that could be a key. */
function oneLine(text: string | undefined): string | undefined {
  if (!text) return undefined;
  return text.replace(/\s+/g, " ").replace(/[A-Za-z0-9_-]{32,}/g, "…").slice(0, 160);
}

/** `limit` reasons make it "partly"; none left over (and not already "not") means "works". */
function verdictOf(reasons: readonly CompatReason[], hasNothing: boolean): CompatVerdict {
  if (hasNothing) return "not";
  return reasons.some((r) => r.level === "limit") ? "partly" : "works";
}

/**
 * Checks one Claude Code plugin.
 *
 * @param p - The plugin as the store lists it.
 */
export function checkPlugin(p: PluginInfo): CompatItem {
  const reasons: CompatReason[] = [];
  const todo: CompatTodo[] = [];
  const add = p.adds;
  const total = add.skills.length + add.commands.length + add.agents.length + add.mcp.length + add.hooks.length;
  const unusedHooks = add.hooks.filter((h) => !h.used);
  // The loader drops hooks of events KesherAI does not run and says so in `warnings`; both count.
  const droppedEvents = p.warnings.flatMap((w) => /^The (\w+) hook is not used by KesherAI/.exec(w)?.[1] ?? []);
  const unusedEvents = [...new Set([...unusedHooks.map((h) => h.event), ...droppedEvents])];
  if (unusedEvents.length) reasons.push({ code: "hook-events", level: "limit", detail: unusedEvents.slice(0, 6).join(", ") });
  const promptHooks = add.hooks.filter((h) => h.type === "prompt" && h.used).length;
  if (promptHooks) reasons.push({ code: "prompt-hooks", level: "info", detail: String(promptHooks) });
  const unused = p.warnings.filter((w) => /not used by KesherAI\.?$/.test(w) && !/hook is not used/.test(w));
  if (unused.length) reasons.push({ code: "unused-parts", level: "limit", detail: unused.map((w) => w.replace(/ are not used by KesherAI\.?$/, "")).join("; ").slice(0, 200) });
  const skipped = p.warnings.filter((w) => /skipped/.test(w) && !/hook is not used|prompt hook/.test(w));
  if (skipped.length) reasons.push({ code: "skipped-files", level: "limit", detail: String(skipped.length) });
  const wrongVersion = p.dependencies.filter((d) => d.state === "version");
  if (wrongVersion.length) reasons.push({ code: "dependency-version", level: "limit", detail: wrongVersion.map((d) => `${d.name} ${d.range}`).join(", ").slice(0, 160) });
  if (p.sandbox.state !== "none" && p.sandbox.state !== "on") reasons.push({ code: "no-sandbox", level: "info", detail: p.sandbox.state });
  if (!p.enabled) todo.push("turn-on");
  if (p.hooks === "needs-approval") todo.push("approve-hooks");
  if (p.mcp === "needs-approval") todo.push("approve-servers");
  if (!p.ready) todo.push("fill-settings");
  if (p.dependencies.some((d) => d.state === "missing" || d.state === "disabled")) todo.push("install-dependency");
  if (total === 0) reasons.push({ code: "empty", level: "limit" });
  return { kind: "plugin", id: p.name, name: p.name, verdict: verdictOf(reasons, total === 0), reasons, todo, counts: { skills: add.skills.length, commands: add.commands.length, agents: add.agents.length, servers: add.mcp.length, hooks: add.hooks.length } };
}

/**
 * Checks one `.mcpb` extension.
 *
 * @param x - The extension as the store lists it.
 */
export function checkExtension(x: ExtensionInfo): CompatItem {
  const reasons: CompatReason[] = [];
  const todo: CompatTodo[] = [];
  // Node bundles run on the app's own Node; python and binary ones need their program on this computer, which is not checked here.
  if (x.type !== "node") reasons.push({ code: "runtime", level: "limit", detail: x.type === "python" ? `python${x.runtimes.python ? ` ${x.runtimes.python}` : ""}` : x.type });
  if (x.signature?.status === "invalid") reasons.push({ code: "signature-invalid", level: "limit", ...(oneLine(x.signature.reason) ? { detail: oneLine(x.signature.reason)! } : {}) });
  else if (x.signature?.status === "untrusted" || x.signature?.status === "self-signed") reasons.push({ code: "signature-untrusted", level: "info", detail: x.signature.status });
  if (x.sandbox.state !== "on") reasons.push({ code: "no-sandbox", level: x.sandbox.state === "off" ? "limit" : "info", detail: x.sandbox.state });
  if (!x.approved) todo.push("approve-extension");
  if (!x.ready) todo.push("fill-settings");
  return { kind: "extension", id: x.id, name: x.displayName, verdict: verdictOf(reasons, false), reasons, todo, counts: { tools: x.tools?.length ?? 0 } };
}

/**
 * Checks one connector from the MCP list (online or a program added by hand).
 *
 * @param c - The server with its live status.
 */
export function checkConnector(c: CompatInput["connectors"][number]): CompatItem {
  const reasons: CompatReason[] = [];
  const todo: CompatTodo[] = [];
  const st = c.status;
  // Off, waiting for a sign-in and failing all mean "does nothing now"; only the reason differs.
  const down = !c.enabled || st.state === "off" || st.state === "needs-sign-in" || st.state === "error";
  if (!c.enabled || st.state === "off") {
    reasons.push({ code: "off", level: "info" });
    todo.push("turn-on");
  } else if (st.state === "needs-sign-in") todo.push(st.needsScope ? "more-access" : "sign-in");
  else if (st.state === "error") reasons.push({ code: "connect-error", level: "limit", ...(oneLine(st.error) ? { detail: oneLine(st.error)! } : {}) });
  else if (st.state === "ready" && st.tools.length === 0 && !st.asleep) reasons.push({ code: "no-tools", level: "limit" });
  if (st.needsScope && !todo.includes("more-access")) todo.push("more-access");
  return { kind: "connector", id: c.id, name: c.name, verdict: verdictOf(reasons, down), reasons, todo, counts: { tools: st.tools.length } };
}

/**
 * The whole report: every plugin, extension and connector, worst first within each kind order (plugins, extensions,
 * connectors) so what needs attention is at the top of its group.
 *
 * @param input - The states the stores report.
 */
export function checkCompat(input: CompatInput): CompatReport {
  const rank: Record<CompatVerdict, number> = { not: 0, partly: 1, works: 2 };
  const sort = (a: CompatItem, b: CompatItem) => rank[a.verdict] - rank[b.verdict] || a.name.localeCompare(b.name);
  const items = [
    ...input.plugins.slice(0, MAX_ITEMS).map(checkPlugin).sort(sort),
    ...input.extensions.slice(0, MAX_ITEMS).map(checkExtension).sort(sort),
    // A server of an extension or plugin is judged with its owner.
    ...input.connectors.filter((c) => !c.managed).slice(0, MAX_ITEMS).map(checkConnector).sort(sort),
  ];
  const summary: Record<CompatVerdict, number> = { works: 0, partly: 0, not: 0 };
  for (const i of items) summary[i.verdict]++;
  return { items, summary };
}

/**
 * The report as short English text for the model (the card shows the owner's language).
 *
 * @param r - The report.
 */
export function compatText(r: CompatReport): string {
  if (!r.items.length) return "Nothing from Claude is installed: no online connector, extension or plugin.";
  const head = `${r.summary.works} work, ${r.summary.partly} partly, ${r.summary.not} do not.`;
  const lines = r.items.map((i) => `- ${i.kind} ${i.name}: ${i.verdict}${i.reasons.length ? ` (${i.reasons.map((x) => (x.detail ? `${x.code}: ${x.detail}` : x.code)).join("; ")})` : ""}${i.todo.length ? `; to do: ${i.todo.join(", ")}` : ""}`);
  return [head, ...lines].join("\n").slice(0, 8000);
}
