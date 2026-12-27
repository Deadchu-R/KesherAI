import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { realpathSync } from "node:fs";
import { applyPatch, formatPatch, reversePatch } from "diff";
import { createHash } from "node:crypto";
import type { McpAppRef, ToolRisk, ToolSpec } from "@kesher/shared";
import { countPlaceholders } from "@kesher/shared";
import { changedLines, linePatch } from "./line-patch.js";
import { IGNORED_DIRS, displayPath, globToRegExp, resolveForTool } from "./workspace.js";
import { buildExecutableTool } from "./build.js";
import { SYSTEM_TOOLS } from "./system-tools.js";
import { TODO_PROMPT } from "./prompt.js";
import { MAX_OUTPUT, runShell } from "./shell.js";
import { OUTPUT_FILTER_LEVELS, filterTerminalOutput, isOutputFilterLevel } from "./output-filter.js";
import { checkCodeTool, codeMapTool, findAssetsTool, findSymbolTool } from "./code-intel.js";
import { readDocumentTool } from "./documents.js";
import { MIN_READ_LINES, OUTLINE_MIN_LINES, fileOutline } from "./read-memo.js";

/** What a tool returns. */
export interface ToolOutput {
  /** Text the model sees. Keep it short; long outputs are cut. */
  output: string;
  /** A unified diff, shown to the user for file changes. */
  diff?: string;
  /** Assets the tool produced, shown in the conversation. */
  assetIds?: string[];
  /** Video assets the tool produced, shown as players. */
  videoIds?: string[];
  /** The English prompt actually sent to an image, video or sound model (shown under the result). */
  promptUsed?: string;
  /** Sound assets the tool produced (music, speech), shown as players. */
  audioIds?: string[];
  /** Files the tool made for the user (paths relative to the workspace), shown as cards with Download. */
  files?: string[];
  /** Cards `send_file` posts into the chat (name, size, kind, caption, how to show it). */
  cards?: import("@kesher/shared").FileCardInfo[];
  /** Pictures for the model to look at (vision models), e.g. a screenshot. Only the latest ones are kept in the conversation. */
  images?: Array<{ mimeType: string; data: string }>;
  /** An MCP App: the tool's own view, shown under the result (the model does not see it). */
  app?: McpAppRef;
  /** Data for one of KesherAI's own chat surfaces (e.g. `flight-prices`, the price calendar); the model does not see it. */
  surface?: { kind: string; data: unknown };
}

/**
 * Searches `root` like the `search` tool: the lines that match `pattern` (JavaScript syntax, any case) in files whose
 * path, with `prefix` before it, matches `glob`; at most `limit`, file by file in name order, with paths inside `root`.
 * Undefined when it cannot answer the same way: the tool then searches by itself.
 */
export type FastSearch = (
  query: { root: string; pattern: string; glob?: string; prefix: string; limit: number },
  signal: AbortSignal,
) => Promise<Array<{ path: string; line: number; text: string }> | undefined>;

/**
 * Answers `code_map` (`under`: the folder to map, checked), `find_symbol` (`query`: the name) or `find_assets` for
 * the project at `root`, in the tool's own words. Undefined when it cannot answer the same way: the tool then reads the project.
 */
export type FastCodeIntel = (
  query: { tool: "code_map" | "find_symbol" | "find_assets"; root: string; under?: string; query: string },
  signal: AbortSignal,
) => Promise<string | undefined>;

/**
 * An OS sandbox for run_command (the core's `RunCommandSandbox`). `wrap` returns the argv to start instead of the plain
 * shell, or a reason to refuse the command. Absent (or setting off, returning the argv unchanged): commands run as before.
 */
export interface RunSandbox {
  wrap(argv: string[], cwd: string): Promise<{ argv: string[] } | { refused: string }>;
}

/** Quotes one word for sh. */
function shQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

/**
 * The command line run_command should run under its sandbox.
 *
 * @param sandbox - The chat's sandbox, if any.
 * @param command - The model's command line.
 * @param cwd - The workspace.
 * @returns The line to run (unchanged when there is no sandbox or it is off).
 * @throws {Error} With the reason when the sandbox is on but cannot run the command.
 */
export async function sandboxedCommandLine(sandbox: RunSandbox | undefined, command: string, cwd: string): Promise<string> {
  if (!sandbox) return command;
  const plain = ["sh", "-c", command];
  const r = await sandbox.wrap(plain, cwd);
  if ("refused" in r) throw new Error(r.refused);
  return r.argv === plain || (r.argv.length === plain.length && r.argv.every((a, i) => a === plain[i])) ? command : r.argv.map(shQuote).join(" ");
}

/** What a tool can use while running. */
export interface ToolContext {
  /** The `search` tool's faster engine, when there is one (the core's kesherd). */
  fastSearch?: FastSearch;
  /** The same for `code_map`, `find_symbol` and `find_assets`. */
  fastCodeIntel?: FastCodeIntel;
  /** Absolute workspace folder; absent in plain chats. */
  workspace?: string;
  /** Folders or files the user gave access to in this conversation, outside the workspace. */
  extraRoots?: readonly string[];
  /** Aborted when the user presses Stop. */
  signal: AbortSignal;
  /**
   * Records a file's content before a change, so Undo can restore it.
   * Pass `null` for a file that did not exist.
   */
  recordChange(absolutePath: string, before: string | null): void;
  /** Shows live output of a long tool while it runs (builds, commands). Optional. */
  progress?(text: string): void;
  /** Reports a media job's step, phase and preview frame (shown in the chat bubble, not saved). Optional. */
  jobProgress?(p: import("@kesher/shared").JobProgress): void;
  /** The model's id for this call (a helper's card in the thread belongs to its `delegate` call). */
  callId?: string;
  /** The user's latest message as typed (without attached files or KesherAI's routing notes), for tools that check what was asked. */
  lastUser?: string;
  /** Environment variables for commands (the project's environment). */
  env?: Record<string, string>;
  /** Lets a foreground command move to the background at its timeout or on the user's button (see ShellDetach). Optional. */
  detach?: import("./shell.js").ShellDetach;
  /** Which computer carries this chat's heavy work (`Conversation.runOn`): "here" or a `device-…` id; absent = auto. */
  runOn?: string;
  /** The chat's web search settings (sites, depth). */
  web?: import("@kesher/shared").WebPrefs;
  /** How much run_command's output is filtered before the model sees it (output-filter.ts); absent = "light". */
  outputFilter?: import("./output-filter.js").OutputFilterLevel;
  /** The opt-in OS sandbox of run_command (Linux and macOS); absent = commands run as today. */
  runSandbox?: RunSandbox;
  /** Opens a page through Tor, for a page that does not open directly (when Tor is installed and the chat allows it). */
  viaTor?(url: string, signal: AbortSignal): Promise<{ url: string; status: number; type: string; body: string }>;
  /**
   * Hands a sign-in, code or robot check to the user: shows the chat's "Sign in needed" card (on the PC and the
   * phone) and waits. Absent when no one can answer (an unattended run).
   *
   * @param question - The card's line for the model's log and notifications.
   * @param info - The check, the site and the browser.
   * @param watch - Resolves `true` when the page moved on by itself (the card then closes as `continue:auto`);
   *   aborted when the card is answered.
   * @returns `continue`, `continue:auto`, `cancel`, or a note in brackets (Stop, timed out, no one to answer).
   */
  handOver?(question: string, info: import("@kesher/shared").SignInInfo, watch?: (signal: AbortSignal) => Promise<boolean>): Promise<string>;
}

/** What the session tells a tool's gate about the call. */
export interface GateInfo {
  /** Whether a saved "Always" covers it (the call's scope: a site or an app). */
  always: boolean;
  /** The scope "Always" would cover ("site:example.com"), when the tool has one. */
  scope?: string;
  /** The helper's name when a helper's session asks; undefined in the chat itself. */
  helper?: string;
  /** The user's last messages, oldest first. */
  asked: string[];
  /** The chat is in plan mode. */
  plan: boolean;
  /** The chat's id, for the action log. */
  sessionId: string;
}

/** A gate's answer. */
export interface GateResult {
  action: "allow" | "ask" | "deny";
  /** One sentence: shown on the card (ask) or told to the model (deny). */
  reason: string;
  /** The card must not offer "Always", and an "always" answer counts as once. */
  noAlways?: boolean;
  /** Approval card v2's facts. */
  control?: import("@kesher/shared").ControlCard;
  /** An unanswered card counts as denied after this long. */
  timeoutMs?: number;
  /** A line for the thread (e.g. "approved by the local reviewer"). */
  note?: string;
  /** Called with the final decision, for the action log. */
  decided?(decision: "allow" | "always" | "deny" | "expired", by: "user" | "timeout"): void;
  /**
   * The card's "Edit" answer: checks the owner's edited input with the same policy and logs the answer. "deny" keeps
   * the card waiting (the edit is refused and the owner can answer again); "allow" runs the edited input once.
   *
   * @param by - Who edited: the owner, or an app connected to KesherAI (held to stricter rules).
   */
  recheck?(input: Record<string, unknown>, summary: string, by?: "user" | "app"): Promise<{ action: "allow" | "deny"; reason: string }>;
}

/**
 * A tool the agent can call. Plugins and the core server add their own
 * (for example the media tools of the active models) next to the built-ins.
 */
export interface AgentTool {
  /** Name, description and JSON Schema, as sent to the model. */
  spec: ToolSpec;
  /** Decides when the tool needs approval; see `decide` in permissions.ts. */
  risk: ToolRisk;
  /** For `exec` tools: the command line, checked against the dangerous list. */
  commandOf?(input: Record<string, unknown>): string | undefined;
  /**
   * What "Always allow" covers for this call, when it is narrower than the whole tool: for the browser tools,
   * the web site ("site:example.com"), shared by every tool with the same scope (like "Always allow on this site").
   */
  scopeOf?(input: Record<string, unknown>, ctx: ToolContext): Promise<string | undefined>;
  /**
   * For a call the person must agree to whatever the mode and "Always allow" (a download of several GB): the
   * reason shown on the approval card. Undefined for calls that need no extra yes.
   */
  askFirst?(input: Record<string, unknown>): string | undefined;
  /**
   * Decides the call itself instead of the chat's mode (browser and computer tools, safety v2): run, ask the user
   * (with approval card v2) or refuse. When set, `askFirst` and the command reviewer are the gate's business.
   */
  gate?(input: Record<string, unknown>, ctx: ToolContext, info: GateInfo): Promise<GateResult>;
  /** What the user sees in an approval request: a diff, a command. */
  preview?(input: Record<string, unknown>, ctx: ToolContext): Promise<string>;
  /** Runs the tool. Throw an Error to report a failure to the model. */
  run(input: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutput>;
}

const MAX_READ_LINES = 2000;
/** A file longer than this (lines) read with no offset and no limit returns only its first {@link LARGE_FILE_HEAD} lines. */
export const LARGE_FILE_LINES = 600;
/** How many lines a large file shows when read whole (with the total and how to read on). */
export const LARGE_FILE_HEAD = 200;

/**
 * Shortens long tool output, keeping the start and the end, which is where
 * errors and summaries usually are.
 *
 * @param text - Output.
 * @param max - Character budget.
 * @returns The text, or its head and tail with a note in between.
 */
export function truncate(text: string, max = MAX_OUTPUT): string {
  if (text.length <= max) return text;
  const half = Math.floor(max / 2);
  return `${text.slice(0, half)}\n\n… [${text.length - max} characters cut] …\n\n${text.slice(-half)}`;
}

function str(input: Record<string, unknown>, key: string, required = true): string {
  const v = input[key];
  if (typeof v === "string") return v;
  if (v === undefined && !required) return "";
  throw new Error(`Missing or invalid "${key}" (expected a string).`);
}

function workspaceOf(ctx: ToolContext): string {
  if (!ctx.workspace) throw new Error("This conversation has no project folder. Start a code conversation to work with files.");
  return ctx.workspace;
}

async function readText(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}

/**
 * Builds a unified diff between two versions of a file.
 *
 * @param path - Display path.
 * @param before - Old content (`null` = new file).
 * @param after - New content.
 * @returns The diff text.
 */
export function makeDiff(path: string, before: string | null, after: string): string {
  return formatPatch(linePatch(before === null ? "/dev/null" : `a/${path}`, `b/${path}`, before ?? "", after))
    .split("\n")
    .slice(1) // drop the "====" separator line createTwoFilesPatch adds
    .join("\n");
}

/**
 * The text with one change put back (per-hunk undo, as Zed's and Cursor's ↶ on a hunk): hunk `index` of the diff
 * from `before` to `now`, counted as in {@link makeDiff}. Undefined when there is no such hunk or it no longer fits.
 */
export function undoHunk(before: string, now: string, index: number): string | undefined {
  const patch = linePatch("a", "b", before, now);
  const hunk = patch.hunks[index];
  if (!hunk) return undefined;
  const out = applyPatch(now, reversePatch({ ...patch, hunks: [hunk] }));
  return out === false ? undefined : out;
}

async function* walk(root: string, dir: string): AsyncGenerator<string> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const e of entries) {
    if (e.isDirectory()) {
      if (!IGNORED_DIRS.has(e.name)) yield* walk(root, join(dir, e.name));
    } else if (e.isFile()) {
      yield join(dir, e.name);
    }
  }
}

/** A file this big is marked in list_files so the model does not ask for all of it (about 600+ lines of a log). */
export const BIG_FILE_BYTES = 64 * 1024;

/** A size for people and models: 12 KB, 1.4 MB. */
function humanBytes(n: number): string {
  return n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.round(n / 1024)} KB`;
}

const listFiles: AgentTool = {
  risk: "read",
  spec: {
    name: "list_files",
    description:
      "List files in the project folder, recursively. Use a glob to narrow it (e.g. \"src/**/*.ts\"). Skips .git, node_modules and build folders. Big files are marked with their size: do not read those whole.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Folder to list, relative to the project. Default: the project root." },
        glob: { type: "string", description: "Only files whose path (relative to the project) matches this glob." },
      },
    },
  },
  async run(input, ctx) {
    const root = workspaceOf(ctx);
    const dir = await resolveForTool(ctx.workspace, ctx.extraRoots ?? [], str(input, "path", false) || ".");
    const re = str(input, "glob", false) ? globToRegExp(str(input, "glob")) : undefined;
    const files: string[] = [];
    /** The same files, absolute, to size the big ones. */
    const full: string[] = [];
    // A granted folder outside the project (request_access, a project added to a plain chat): its files are
    // matched relative to that folder and shown in full, so the glob works and read_file can take them
    // (found on the PC: relative to the project they all began with "..", nothing matched, "No files found").
    // Compared by real path: Windows may spell one folder two ways (a short name like RUNNER~1, found in CI).
    const real = (f: string) => { try { return realpathSync.native(f); } catch { return f; } };
    const rd = relative(real(root), real(dir));
    const inside = !rd.startsWith("..") && !isAbsolute(rd);
    for await (const f of walk(root, dir)) {
      const rel = inside ? displayPath(root, f) : relative(dir, f).split(sep).join("/");
      if (!re || re.test(rel)) { files.push(inside ? rel : f); full.push(f); }
      if (files.length >= 1000) break;
    }
    // A plain chat's own folder is often empty while its project was granted (+ → Tasks from the board): say
    // where to look instead of "No files found" (found on the PC: the model listed "." again and again).
    const grants = (ctx.extraRoots ?? []).filter((g) => g !== dir);
    if (files.length === 0 && inside && grants.length) return { output: `No files in your own folder. You can also use: ${grants.join(", ")}. Pass one of them as path (in full), and use full paths inside it with the other tools.` };
    if (files.length === 0) return { output: "No files found." };
    // A big file says so (like `ls -l`): the model then searches or reads it in parts instead of asking for all of it.
    const sizes = await Promise.all(full.map((f) => stat(f).then((st) => st.size, () => 0)));
    const lines = files.map((f, i) => (sizes[i]! >= BIG_FILE_BYTES ? `${f}  (${humanBytes(sizes[i]!)}: big, search it or read it with offset and limit)` : f));
    return { output: lines.join("\n") + (files.length >= 1000 ? "\n… (stopped at 1000 files; use a glob to narrow)" : "") };
  },
};

const readFileTool: AgentTool = {
  risk: "read",
  spec: {
    name: "read_file",
    description: `Read a text file from the project. Returns numbered lines. A file of more than ${LARGE_FILE_LINES} lines is not returned whole: you get its first ${LARGE_FILE_HEAD} lines and the total line count. For a file that may be big (a log, a data file, a bundle; list_files marks big ones) do NOT ask for all of it: search for the word first, then read about 100 lines around the hit with offset and limit.`,
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "File path, relative to the project." },
        offset: { type: "integer", description: "First line to read, starting at 1." },
        limit: { type: "integer", description: `How many lines (default ${MAX_READ_LINES}).` },
      },
      required: ["path"],
    },
  },
  async run(input, ctx) {
    const path = await resolveForTool(ctx.workspace, ctx.extraRoots ?? [], str(input, "path"));
    const info = await stat(path).catch(() => undefined);
    if (!info) throw new Error(`${str(input, "path")} does not exist.`);
    if (info.isDirectory()) throw new Error(`${str(input, "path")} is a folder. Use list_files.`);
    if (info.size > 5 * 1024 * 1024) throw new Error("File is larger than 5 MB; read it in parts with a command instead.");
    const text = await readFile(path, "utf8");
    if (text.includes("\u0000")) throw new Error("This looks like a binary file, not text.");
    const lines = text.split(/\r?\n/);
    const start = Math.max(1, Number(input.offset ?? 1));
    // A tiny window makes a model page through a big file in dozens of steps and lose its place: at least MIN_READ_LINES.
    // A big file asked for whole (no offset, no limit) is capped like Claude's Read: the head, the total, and how to go on.
    const capped = input.offset === undefined && input.limit === undefined && lines.length > LARGE_FILE_LINES;
    const count = capped ? LARGE_FILE_HEAD : Math.max(MIN_READ_LINES, Number(input.limit ?? MAX_READ_LINES) || MAX_READ_LINES);
    const slice = lines.slice(start - 1, start - 1 + count);
    // Whole lines up to the output budget, then where to read on. (Cutting the middle out, as other tools' output is,
    // hid exactly the part asked for in files with long lines, and local models read the same lines again and again.)
    const out: string[] = [];
    let used = 0;
    for (const [i, l] of slice.entries()) {
      const line = `${String(start + i).padStart(5)}  ${l.length > 4000 ? `${l.slice(0, 4000)} … [${l.length - 4000} more characters on this line]` : l}`;
      if (out.length && used + line.length + 1 > MAX_OUTPUT - 200) break;
      out.push(line);
      used += line.length + 1;
    }
    const next = start + out.length;
    const more = next - 1 < lines.length && (out.length < slice.length || start - 1 + count < lines.length) ? `\n… ${lines.length - (next - 1)} more lines: read on with offset ${next}` : "";
    // A big file read from its start gets its outline first (symbols with lines), so the next read can go straight to a part.
    const outline = input.offset === undefined && lines.length >= OUTLINE_MIN_LINES ? fileOutline(text, str(input, "path")) : "";
    const capNote = capped ? `\n[This file has ${lines.length} lines; only the first ${out.length} are shown. Read a part with offset and limit, or use search to find what you need.]` : "";
    return { output: (outline ? `${outline}\n\n` : "") + out.join("\n") + more + capNote };
  },
};

/** The most lines the search tool returns. */
const SEARCH_HITS = 300;
/** Files the search tool reads at once. */
const SEARCH_PARALLEL = 32;

const searchTool: AgentTool = {
  risk: "read",
  spec: {
    name: "search",
    description: "Search file contents in the project with a regular expression. Returns file:line: text for each match.",
    inputSchema: {
      type: "object",
      properties: {
        pattern: { type: "string", description: "JavaScript regular expression, case-insensitive." },
        glob: { type: "string", description: "Only search files matching this glob, e.g. \"**/*.cs\"." },
        path: { type: "string", description: "Folder to search (a granted folder in full). Default: the project root." },
      },
      required: ["pattern"],
    },
  },
  async run(input, ctx) {
    const root = workspaceOf(ctx);
    let re: RegExp;
    try {
      re = new RegExp(str(input, "pattern"), "i");
    } catch (err) {
      throw new Error(`Invalid regular expression: ${(err as Error).message}`);
    }
    // One test over a whole file tells which files have no match at all, so only the few that do are split into
    // lines (50,000 files took 11 s when every file was split; scripts/bench-search.mjs). The `m` flag keeps ^ and $
    // meaning a line's ends, so a line that matches always makes the whole text match.
    const quick = new RegExp(re.source, "im");
    const globRe = str(input, "glob", false) ? globToRegExp(str(input, "glob")) : undefined;
    // Like list_files: a granted folder is searched by its own paths (a plain chat with the board's project).
    const dir = await resolveForTool(ctx.workspace, ctx.extraRoots ?? [], str(input, "path", false) || ".");
    const real = (f: string) => { try { return realpathSync.native(f); } catch { return f; } };
    const rd = relative(real(root), real(dir));
    const inside = !rd.startsWith("..") && !isAbsolute(rd);
    const grants = (ctx.extraRoots ?? []).filter((g) => g !== dir);
    const hits: string[] = [];
    // One file's matching lines: its size, its text, then a whole-file test before any line is split.
    const scan = async (f: string, rel: string): Promise<string[]> => {
      const info = await stat(f).catch(() => undefined);
      if (!info || info.size > 1024 * 1024) return [];
      const text = await readFile(f, "utf8").catch(() => "");
      if (text.includes("\u0000") || !quick.test(text)) return [];
      const found: string[] = [];
      text.split(/\r?\n/).forEach((line, i) => {
        if (found.length < SEARCH_HITS && re.test(line)) found.push(`${rel}:${i + 1}: ${line.trim().slice(0, 240)}`);
      });
      return found;
    };
    // Files are read a few at a time (disk reads wait; the batch's hits still come in file order), stopping at the limit.
    let batch: Array<Promise<string[]>> = [];
    const flush = async () => {
      for (const found of await Promise.all(batch)) for (const h of found) if (hits.length < SEARCH_HITS) hits.push(h);
      batch = [];
    };
    const at = inside ? displayPath(root, dir) : ".";
    const prefix = at === "." ? "" : `${at}/`;
    const glob = str(input, "glob", false);
    const fast = await ctx.fastSearch?.({ root: dir, pattern: re.source, ...(glob ? { glob } : {}), prefix, limit: SEARCH_HITS }, ctx.signal);
    if (fast) {
      for (const h of fast.slice(0, SEARCH_HITS)) hits.push(`${inside ? prefix + h.path : join(dir, ...h.path.split("/"))}:${h.line}: ${h.text}`);
    } else {
      for await (const f of walk(root, dir)) {
        ctx.signal.throwIfAborted();
        const own = inside ? displayPath(root, f) : relative(dir, f).split(sep).join("/");
        if (globRe && !globRe.test(own)) continue;
        batch.push(scan(f, inside ? own : f));
        if (batch.length >= SEARCH_PARALLEL) await flush();
        if (hits.length >= SEARCH_HITS) break;
      }
      await flush();
    }
    ctx.signal.throwIfAborted();
    if (!hits.length && inside && grants.length) return { output: `No matches in your own folder. You can also search: ${grants.join(", ")} (pass it as path).` };
    return { output: hits.length ? hits.join("\n") : "No matches." };
  },
};

/**
 * Stops write_file from replacing a big existing file with much less (seen on the PC: a local model that could not
 * read a 2,000-line file whole "rewrote" it from the parts it had read).
 *
 * @param path - As the model gave it.
 * @param before - The file now (null when new).
 * @param content - What the model wants to write.
 */
export function guardRewrite(path: string, before: string | null, content: string): void {
  if (before === null) return;
  const was = before.split("\n").length;
  const now = content.split("\n").length;
  if (was > 300 && now < was * 0.8) {
    throw new Error(`write_file would replace ${path} (${was} lines) with ${now} lines, removing ${was - now}. Change the part you need with edit_file instead (read that part with read_file offset/limit first). If removing them is really intended, delete them with edit_file.`);
  }
}

/**
 * Refuses a write that adds the privacy guard's placeholders (`[key hidden]`, ...): the model saw a value hidden and
 * would replace the real one in the file with the placeholder (core privacy-guard.ts).
 *
 * @param path - The path as the model gave it (for the message).
 * @param before - The file's content now (null: a new file).
 * @param after - The content to write.
 */
export function guardPlaceholders(path: string, before: string | null, after: string): void {
  if (countPlaceholders(after) > countPlaceholders(before ?? "")) {
    throw new Error(`The new content of ${path} holds a placeholder such as [key hidden]: a value the privacy guard hid from you. Do not write placeholders into files; change only the lines you need with edit_file and leave the lines with hidden values as they are.`);
  }
}

const writeFileTool: AgentTool = {
  risk: "write",
  spec: {
    name: "write_file",
    description: "Create a file or replace its whole content. For small changes to an existing file, prefer edit_file.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "File path, relative to the project." },
        content: { type: "string", description: "The complete new content." },
      },
      required: ["path", "content"],
    },
  },
  async preview(input, ctx) {
    const root = workspaceOf(ctx);
    const path = await resolveForTool(ctx.workspace, ctx.extraRoots ?? [], str(input, "path"));
    const before = await readText(path);
    guardRewrite(str(input, "path"), before, str(input, "content"));
    guardPlaceholders(str(input, "path"), before, str(input, "content"));
    return makeDiff(displayPath(root, path), before, str(input, "content"));
  },
  async run(input, ctx) {
    const root = workspaceOf(ctx);
    const path = await resolveForTool(ctx.workspace, ctx.extraRoots ?? [], str(input, "path"));
    const before = await readText(path);
    const content = str(input, "content");
    guardRewrite(str(input, "path"), before, content);
    guardPlaceholders(str(input, "path"), before, content);
    await mkdir(dirname(path), { recursive: true });
    ctx.recordChange(path, before);
    await writeFile(path, content, "utf8");
    const rel = displayPath(root, path);
    return { output: `${before === null ? "Created" : "Wrote"} ${rel} (${content.split("\n").length} lines).\nNow ${changeSummary(before, content)}.`, diff: makeDiff(rel, before, content) };
  },
};

/**
 * What a file write says about its result, so a claim of success can be checked: the new size and a short content
 * hash, and "+N −M lines" against the old content when the file existed.
 *
 * @param before - The old content (null when the file was new).
 * @param after - The new content.
 * @returns For example "12.3 KB, sha256 1a2b3c4d, +5 −2 lines".
 */
export function changeSummary(before: string | null, after: string): string {
  const bytes = Buffer.byteLength(after, "utf8");
  const size = bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KB`;
  const hash = createHash("sha256").update(after).digest("hex").slice(0, 8);
  const head = `${size}, sha256 ${hash}`;
  if (before === null) return head;
  const { added, removed } = changedLines(before, after);
  return `${head}, +${added} −${removed} lines`;
}

/** read_file's line prefix (`  123  `). */
const LINE_NO = /^\s*\d+ {2}/;

/**
 * Finds `oldText` in `before` line by line, ignoring each line's leading and trailing spaces (and read_file's line
 * numbers when every line has one), and replaces it with `newText` moved to the file's indentation.
 *
 * @param before - The file.
 * @param oldText - What the model asked to replace.
 * @param newText - Its replacement.
 * @param eol - The file's line ending.
 * @returns The new file, or undefined when there is no single match.
 */
export function looseEdit(before: string, oldText: string, newText: string, eol: string): string | undefined {
  let olds = oldText.split(/\r?\n/);
  let news = newText.split(/\r?\n/);
  const numbered = (ls: string[]) => ls.filter((l) => l.trim()).length > 0 && ls.filter((l) => l.trim()).every((l) => LINE_NO.test(l));
  if (numbered(olds)) {
    olds = olds.map((l) => l.replace(LINE_NO, ""));
    if (numbered(news)) news = news.map((l) => l.replace(LINE_NO, ""));
  }
  while (olds.length && !olds[0]!.trim()) olds.shift();
  while (olds.length && !olds[olds.length - 1]!.trim()) olds.pop();
  if (!olds.length) return undefined;
  const lines = before.split(/\r?\n/);
  const hits: number[] = [];
  for (let i = 0; i + olds.length <= lines.length && hits.length < 2; i++) {
    if (olds.every((o, j) => o.trim() === lines[i + j]!.trim())) hits.push(i);
  }
  if (hits.length !== 1) return undefined;
  const at = hits[0]!;
  const indent = (s: string) => s.match(/^\s*/)![0];
  const fileIndent = indent(lines[at]!);
  const modelIndent = indent(olds[0]!);
  const moved = news.map((l) => (!l.trim() ? l : l.startsWith(modelIndent) ? fileIndent + l.slice(modelIndent.length) : fileIndent + l.trimStart()));
  return [...lines.slice(0, at), ...moved, ...lines.slice(at + olds.length)].join(eol);
}

async function applyEdit(ctx: ToolContext, input: Record<string, unknown>) {
  const root = workspaceOf(ctx);
  const path = await resolveForTool(ctx.workspace, ctx.extraRoots ?? [], str(input, "path"));
  const before = await readText(path);
  if (before === null) throw new Error(`${str(input, "path")} does not exist. Use write_file to create it.`);
  const oldText = str(input, "old_text");
  const newText = str(input, "new_text");
  if (!oldText) throw new Error("old_text is empty.");
  // Files on Windows often use CRLF while models write LF: match either.
  const eol = before.includes("\r\n") ? "\r\n" : "\n";
  const needle = before.includes(oldText) ? oldText : oldText.replace(/\r?\n/g, eol);
  const replacement = needle === oldText ? newText : newText.replace(/\r?\n/g, eol);
  const count = before.split(needle).length - 1;
  if (count === 0) {
    // Local models often get the indentation or trailing spaces wrong, or copy read_file's line numbers (seen on the
    // PC: three failed tries, then the model rewrote a whole 2,000-line file). Like Aider, match line by line ignoring
    // that, when the match is unique, and keep the file's own indentation.
    const loose = looseEdit(before, oldText, newText, eol);
    if (loose) {
      guardPlaceholders(str(input, "path"), before, loose);
      return { path, before, after: loose, rel: displayPath(root, path) };
    }
    throw new Error("old_text was not found in the file. Read the file again and copy the exact text, including spaces.");
  }
  if (count > 1 && input.replace_all !== true) {
    throw new Error(`old_text appears ${count} times. Add more surrounding lines so it is unique, or set replace_all.`);
  }
  const after = input.replace_all === true ? before.split(needle).join(replacement) : before.replace(needle, () => replacement);
  guardPlaceholders(str(input, "path"), before, after);
  return { path, before, after, rel: displayPath(root, path) };
}

const editFileTool: AgentTool = {
  risk: "write",
  spec: {
    name: "edit_file",
    description:
      "Replace exact text in a file. old_text must match the file exactly (copy it from read_file without the line numbers) and appear once, unless replace_all is true.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "File path, relative to the project." },
        old_text: { type: "string", description: "Exact text to replace." },
        new_text: { type: "string", description: "Replacement text." },
        replace_all: { type: "boolean", description: "Replace every occurrence." },
      },
      required: ["path", "old_text", "new_text"],
    },
  },
  async preview(input, ctx) {
    const e = await applyEdit(ctx, input);
    return makeDiff(e.rel, e.before, e.after);
  },
  async run(input, ctx) {
    const e = await applyEdit(ctx, input);
    ctx.recordChange(e.path, e.before);
    await writeFile(e.path, e.after, "utf8");
    return { output: `Edited ${e.rel}.\nNow ${changeSummary(e.before, e.after)}.`, diff: makeDiff(e.rel, e.before, e.after) };
  },
};

const runCommandTool: AgentTool = {
  risk: "exec",
  spec: {
    name: "run_command",
    description:
      "Run a shell command in the project folder (cmd on Windows, sh elsewhere) and return its output and exit code. Use it to build, test, run git status, install packages. Use background:true for builds, installs, servers and anything over about 30 seconds: it returns at once with an id, you keep working, and the chat gets a new turn when it ends (read its output with command_output, tail or grep, never whole).",
    inputSchema: {
      type: "object",
      properties: {
        command: { type: "string", description: "The command line." },
        purpose: { type: "string", description: "One short sentence for the user, in their language: what this command does and why it is needed now. Shown when they approve it." },
        timeout_seconds: { type: "integer", description: "Stop after this many seconds (default 120, max 600). Not used with background. A command still running at the timeout is not stopped: it moves to the background (you get its id)." },
        background: { type: "boolean", description: "Start it and return at once (see above); the output goes to a file." },
        output_filter: { type: "string", enum: [...OUTPUT_FILTER_LEVELS], description: "Noise removed from the output: light (default: colours, progress rewrites, repeated lines), normal (also progress bars, download/compile chatter, passing tests when some fail), strict (long output: only errors, warnings and the end), off (everything)." },
      },
      required: ["command"],
    },
  },
  commandOf: (input) => (typeof input.command === "string" ? input.command : undefined),
  async preview(input) {
    return str(input, "command");
  },
  async run(input, ctx) {
    const cwd = workspaceOf(ctx);
    const command = str(input, "command");
    if (input.background === true) throw new Error("Background commands are not available in this conversation; run it without background.");
    const timeoutMs = Math.min(600, Math.max(1, Number(input.timeout_seconds ?? 120))) * 1000;
    const line = await sandboxedCommandLine(ctx.runSandbox, command, cwd);
    const r = await runShell(line, cwd,timeoutMs, ctx.signal, ctx.progress, ctx.env ?? {}, ctx.detach);
    const level = isOutputFilterLevel(input.output_filter) ? input.output_filter : ctx.outputFilter ?? "light";
    const f = filterTerminalOutput(r.output, level);
    // Deterministic, so the same output always gives the same text and the prompt cache holds (output-filter.ts).
    const note = f.linesOut < f.linesIn && level !== "light" ? `\n[${level} filter: ${f.linesOut} of ${f.linesIn} lines kept; output_filter "off" shows all]` : "";
    return { output: truncate(`${f.text.trim() || "(no output)"}${note}\n\n${r.status}`) };
  },
};

/** Name of the special tool through which the agent asks the user a question. */
export const ASK_USER_TOOL = "ask_user";

/** Spec of the ask_user tool; the session handles it itself. */
export const askUserSpec: ToolSpec = {
  name: ASK_USER_TOOL,
  description:
    "Ask the user and wait for the answer. Use it when the request is ambiguous, when a choice is really theirs (e.g. which library, which style), or before something large or costly to redo. Ask up to 4 questions at once with `questions`: each a short header, the question, 2–4 options (the recommended one first, its label ending with \"(recommended)\"), a one-line description of what each option leads to, and multiSelect when several can be picked. The user can always type their own answer. Never ask what you can find out yourself.",
  inputSchema: {
    type: "object",
    properties: {
      question: { type: "string", description: "One question, one or two sentences (or use questions)." },
      options: { type: "array", items: { type: "string" }, description: "2–4 suggested answers to question. The user can still type their own." },
      questions: {
        type: "array",
        description: "1–4 questions shown together in one card.",
        items: {
          type: "object",
          properties: {
            header: { type: "string", description: "A label of a few words, e.g. Style." },
            question: { type: "string" },
            options: { type: "array", items: { type: "object", properties: { label: { type: "string" }, description: { type: "string", description: "One line: what choosing it leads to." } }, required: ["label"] } },
            multiSelect: { type: "boolean" },
          },
          required: ["question", "options"],
        },
      },
    },
  },
};

/** Name of the special tool through which the agent shows its plan in plan mode. */
export const PRESENT_PLAN_TOOL = "present_plan";

/** Spec of present_plan; the session handles it itself (offered only in plan mode). */
export const presentPlanSpec: ToolSpec = {
  name: PRESENT_PLAN_TOOL,
  description:
    "Plan mode: show the user your plan and stop. Write it in Markdown, in the user's language: the goal in one line, then numbered steps naming the files you will change or create and how, the commands you will run, and how you will check that it works. Mention risks or choices the user should know about.",
  inputSchema: { type: "object", properties: { plan: { type: "string" } }, required: ["plan"] },
};

/** Name of the special tool through which the agent keeps the chat's live task list. */
export const TODO_TOOL = "todo";

/** Spec of the todo tool; the session handles it itself (todo-list.ts in @kesher/shared has the rules). */
export const todoSpec: ToolSpec = {
  name: TODO_TOOL,
  description: TODO_PROMPT,
  inputSchema: {
    type: "object",
    properties: {
      items: {
        type: "array",
        description: "The whole list (replaces the old one; [] clears it).",
        items: {
          type: "object",
          properties: {
            id: { type: "string", description: "Short id, e.g. 1." },
            title: { type: "string", description: "The step, e.g. Write the tests." },
            state: { type: "string", enum: ["pending", "in_progress", "done"] },
            activeForm: { type: "string", description: "The step while it runs, e.g. Writing the tests." },
          },
          required: ["title"],
        },
      },
      set: {
        type: "array",
        description: "State changes of steps already in the list.",
        items: { type: "object", properties: { id: { type: "string" }, state: { type: "string", enum: ["pending", "in_progress", "done"] } }, required: ["id", "state"] },
      },
    },
  },
};

/** Tools that do work in steps (files, commands, the browser, the screen, documents, game engines, helpers). */
const STEP_TOOLS = /^(write_file|edit_file|run_command|build_executable|browser_|computer_|document$|sheet$|slides$|unity_|unreal_|godot_|delegate$)/;

/**
 * Whether a turn is offered `todo`: when it has tools that do work in steps (a chat that only answers does not pay
 * for the tool's description), or when the chat's list still has steps left to mark.
 *
 * @param toolNames - The tools offered this turn (after the router hid the rest).
 * @param listOpen - The chat has a list with steps not done.
 * @returns True to offer it.
 */
export function offersTodo(toolNames: readonly string[], listOpen: boolean): boolean {
  return listOpen || toolNames.some((n) => STEP_TOOLS.test(n));
}

/** Name of the special tool through which the agent asks for a folder or file outside its own. */
export const REQUEST_ACCESS_TOOL = "request_access";

/** Spec of request_access; the session handles it itself. */
export const requestAccessSpec: ToolSpec = {
  name: REQUEST_ACCESS_TOOL,
  description:
    "Ask the user for access to a folder or file outside your project folder (for example their Documents, a game project, or a file they mentioned). The user approves, picks another place, or refuses. After approval, the file tools accept absolute paths inside it. Do not use it for the project folder itself.",
  inputSchema: {
    type: "object",
    properties: {
      path: { type: "string", description: "The absolute folder or file you need, if you know it. Leave empty to let the user choose." },
      reason: { type: "string", description: "One sentence: what you will do there." },
    },
    required: ["reason"],
  },
};

/** The file and terminal tools of a code conversation. */
/** Pictures the model can look at (formats the vision APIs take). */
const PICTURE_TYPES: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif" };

/**
 * Looks at a picture: one the user attached (a photo, or a screenshot they
 * marked up with arrows, circles and numbered notes) or one in the project.
 * The model sees the picture itself (models without vision get only its size).
 */
export const viewImageTool: AgentTool = {
  risk: "read",
  spec: {
    name: "view_image",
    description: "Look at a picture file (PNG, JPG, WebP, GIF): one the user attached (\"[Attached: …]\", e.g. a screenshot they marked up with arrows, boxes and numbered notes) or one in the project. Use it whenever the user attached a picture.",
    inputSchema: { type: "object", properties: { path: { type: "string", description: "The picture's path (as attached, or relative to the project)." } }, required: ["path"] },
  },
  async run(input, ctx) {
    const given = str(input, "path").replace(/^\[?\s*(Attached|מצורף)\s*:\s*/i, "").replace(/\]\s*$/, "").trim();
    const path = await resolveForTool(ctx.workspace, ctx.extraRoots ?? [], given);
    const type = PICTURE_TYPES[path.split(".").pop()?.toLowerCase() ?? ""];
    if (!type) throw new Error("Not a picture (PNG, JPG, WebP or GIF).");
    const info = await stat(path).catch(() => undefined);
    if (!info?.isFile()) throw new Error(`${given} does not exist.`);
    if (info.size > 8 * 1024 * 1024) throw new Error("The picture is larger than 8 MB.");
    const data = await readFile(path);
    return { output: `Looking at ${ctx.workspace ? displayPath(ctx.workspace, path) : path} (${Math.round(info.size / 1024)} KB).`, images: [{ mimeType: type, data: data.toString("base64") }] };
  },
};

export const CODE_TOOLS: readonly AgentTool[] = [listFiles, codeMapTool, findSymbolTool, findAssetsTool, readFileTool, viewImageTool, readDocumentTool, searchTool, writeFileTool, editFileTool, checkCodeTool, runCommandTool, buildExecutableTool, ...SYSTEM_TOOLS];
