/**
 * ClaudeHookImporter: a read-only parser and static validator for the hooks in Claude Code's settings files
 * (`~/.claude/settings.json`, `<repo>/.claude/settings.json`, `<repo>/.claude/settings.local.json`).
 *
 * Nothing here runs a command or writes a file. Each hook is tagged with where it came from, checked for a missing
 * binary or script, and given a risk class. Secrets in commands are masked in `command`.
 */
import { access, lstat, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join, resolve } from "node:path";
import { maskSecrets } from "./claude-settings-hooks.js";

/** Where a hook came from: the user's global file, the committed repo file, or the repo's local (uncommitted) file. */
export type HookSource = "user-global" | "repo-committed" | "repo-local";

/** How dangerous a command looks: `high` (downloads and runs code, deletes, sudo), `medium` (network, writes outside), `low`. */
export type HookRisk = "low" | "medium" | "high";

/** One hook found in a settings file, with the result of the static checks. */
export interface ImportedHook {
  source: HookSource;
  /** The settings file it was read from. */
  file: string;
  event: string;
  matcher?: string;
  /** The command with secrets masked. */
  command: string;
  /** The command holds what looks like a secret. */
  secret: boolean;
  risk: HookRisk;
  /** Why the risk is not `low`. */
  riskReasons: string[];
  /** The binaries or scripts the command uses that were not found. */
  missing: string[];
}

/** What the importer needs; every part can be replaced in tests. */
export interface HookImporterOptions {
  /** The user's home folder (defaults to the OS home). */
  home?: string;
  /** The repo folder; without it only the user-global file is read. */
  repo?: string;
  /** The PATH to search for binaries (defaults to `process.env.PATH`). */
  pathEnv?: string;
  /** File extensions to try on a binary name (Windows: `.exe`, `.cmd`). Defaults from the platform. */
  exts?: string[];
}

const SCRIPT_EXT = /\.(?:[cm]?js|ts|sh|py|rb|pl)$/;

const HIGH: Array<[RegExp, string]> = [
  [/\b(?:curl|wget)\b[^|;&]*\|\s*(?:sudo\s+)?(?:ba|z|da)?sh\b/, "downloads and runs code"],
  [/\brm\s+-[a-z]*r[a-z]*\s+(?:\/|~|\$HOME)(?:\s|$)/i, "recursive delete of a root or home folder"],
  [/\bsudo\b/, "uses sudo"],
  [/\bchmod\s+-R\s+7{3}\b/, "opens permissions"],
  [/\bmkfs\b|\bdd\s+[^|;&]*\bof=\/dev\//, "writes to a disk device"],
  [/\beval\b/, "uses eval"],
];
const MEDIUM: Array<[RegExp, string]> = [
  [/\b(?:curl|wget|nc|ncat|scp|ssh)\b/, "uses the network"],
  [/\brm\s+-[a-z]*r/i, "recursive delete"],
  [/\bgit\s+push\b/, "pushes to a remote"],
  [/>\s*(?:\/|~|\$HOME)\S*/, "writes outside the project"],
  [/\b(?:npm|pnpm|yarn|pip3?)\s+(?:i|install|add)\b/, "installs packages"],
];

/**
 * Classifies how risky a hook command looks (static text only).
 *
 * @param command - The shell command.
 * @returns The risk and the reasons for it.
 */
export function classifyHookRisk(command: string): { risk: HookRisk; reasons: string[] } {
  const high = HIGH.filter(([re]) => re.test(command)).map(([, why]) => why);
  if (high.length) return { risk: "high", reasons: high };
  const med = MEDIUM.filter(([re]) => re.test(command)).map(([, why]) => why);
  return { risk: med.length ? "medium" : "low", reasons: med };
}

const SHELL_WORDS = new Set(["if", "then", "else", "fi", "for", "while", "do", "done", "case", "esac", "in", "!", "{", "}", "exec", "time", "export", "set", "cd", "echo", "printf", "test", "[", "[[", "true", "false", "exit", "read", "source", ".", "unset", "command"]);
const INTERPRETERS = /^(?:node|bash|sh|zsh|python3?|ruby|perl|deno|bun|tsx)$/;

/**
 * The program or script names in a shell command: the first word of each `|`, `;`, `&&`, `||` part, plus a script
 * path given to an interpreter (`node x.js`, `bash x.sh`).
 *
 * @param command - The shell command.
 * @returns Names or paths to look for (shell keywords and builtins left out; `$VAR` words skipped).
 */
export function commandTargets(command: string): string[] {
  const out = new Set<string>();
  for (const part of command.split(/\|\||&&|[|;&\n]/)) {
    const words = part.trim().match(/"[^"]*"|'[^']*'|\S+/g)?.map((w) => w.replace(/^["']|["']$/g, "")) ?? [];
    while (words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[0]!)) words.shift();
    const first = words[0];
    if (!first || first.includes("$") || first.includes("`") || first.startsWith("(")) continue;
    if (!SHELL_WORDS.has(first)) out.add(first);
    if (INTERPRETERS.test(first)) {
      const script = words.slice(1).find((w) => !w.startsWith("-"));
      if (script && !script.includes("$") && SCRIPT_EXT.test(script)) out.add(script);
    }
  }
  return [...out];
}

async function exists(p: string): Promise<boolean> {
  return access(p).then(() => true, () => false);
}

/**
 * Which of the command's programs and scripts cannot be found.
 *
 * @param command - The shell command.
 * @param cwd - The folder a relative script path is resolved from (the repo, or home for the global file).
 * @param opts - PATH and extensions.
 * @returns The names that are missing.
 */
export async function findMissing(command: string, cwd: string, opts: HookImporterOptions = {}): Promise<string[]> {
  const dirs = (opts.pathEnv ?? process.env.PATH ?? "").split(delimiter).filter(Boolean);
  const exts = opts.exts ?? (process.platform === "win32" ? ["", ".exe", ".cmd", ".bat"] : [""]);
  const missing: string[] = [];
  for (const t of commandTargets(command)) {
    if (t.startsWith("~") || t.includes("${")) continue;
    if (t.includes("/") || t.includes("\\") || SCRIPT_EXT.test(t)) {
      if (!(await exists(isAbsolute(t) ? t : resolve(cwd, t)))) missing.push(t);
      continue;
    }
    let found = false;
    for (const d of dirs) {
      for (const e of exts) {
        if (await exists(join(d, t + e))) {
          found = true;
          break;
        }
      }
      if (found) break;
    }
    if (!found) missing.push(t);
  }
  return missing;
}

/**
 * Parses one settings file's JSON text into command hooks (no checks yet).
 *
 * @param text - The file content.
 * @returns The command hooks; nothing when the text is not JSON or has no `hooks` object.
 */
export function parseClaudeHooks(text: string): Array<{ event: string; matcher?: string; command: string }> {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return [];
  }
  const hooks = (json as { hooks?: unknown } | null)?.hooks;
  if (!hooks || typeof hooks !== "object" || Array.isArray(hooks)) return [];
  const out: Array<{ event: string; matcher?: string; command: string }> = [];
  for (const [event, groups] of Object.entries(hooks as Record<string, unknown>)) {
    if (!Array.isArray(groups)) continue;
    for (const g of groups) {
      const group = g as { matcher?: unknown; hooks?: unknown } | null;
      const matcher = typeof group?.matcher === "string" && group.matcher ? group.matcher : undefined;
      for (const h of Array.isArray(group?.hooks) ? (group!.hooks as unknown[]) : []) {
        const hook = h as { type?: unknown; command?: unknown } | null;
        if (hook?.type === "command" && typeof hook.command === "string" && hook.command.trim()) {
          out.push({ event, ...(matcher ? { matcher } : {}), command: hook.command });
        }
      }
    }
  }
  return out;
}

/**
 * Reads the three Claude settings layers and validates each hook. Read-only; a missing or oversized file is skipped.
 *
 * @param opts - Home folder, repo folder and lookup settings.
 * @returns Every hook tagged with its source, in the order user-global, repo-committed, repo-local.
 */
export async function importClaudeHooks(opts: HookImporterOptions = {}): Promise<ImportedHook[]> {
  const home = opts.home ?? homedir();
  const layers: Array<{ source: HookSource; file: string; cwd: string }> = [{ source: "user-global", file: join(home, ".claude", "settings.json"), cwd: home }];
  if (opts.repo) {
    layers.push({ source: "repo-committed", file: join(opts.repo, ".claude", "settings.json"), cwd: opts.repo });
    layers.push({ source: "repo-local", file: join(opts.repo, ".claude", "settings.local.json"), cwd: opts.repo });
  }
  const out: ImportedHook[] = [];
  for (const l of layers) {
    const st = await lstat(l.file).catch(() => undefined);
    if (!st || !st.isFile() || st.size > 1024 * 1024) continue;
    for (const h of parseClaudeHooks(await readFile(l.file, "utf8"))) {
      const { risk, reasons } = classifyHookRisk(h.command);
      const { secret, masked } = maskSecrets(h.command);
      const missing = await findMissing(h.command.replaceAll("$CLAUDE_PROJECT_DIR", l.cwd), l.cwd, opts);
      out.push({ source: l.source, file: l.file, event: h.event, ...(h.matcher ? { matcher: h.matcher } : {}), command: masked.slice(0, 1000), secret, risk, riskReasons: reasons, missing });
    }
  }
  return out;
}
