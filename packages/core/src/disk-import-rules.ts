/**
 * PC Health's disk manager: rules imported from the community's cleaner lists.
 *
 * Reads two declarative formats, so the built-in table in disk-rules.ts is not the only source of "this place is a
 * cache": `winapp2.ini` (the CCleaner/BleachBit-compatible list, Windows) and CleanerML (BleachBit's XML, Linux and
 * Windows). A file is text, never code, and every line is treated as untrusted:
 * - The file is limited in size ({@link MAX_RULES_BYTES}) and in how many rules are kept ({@link MAX_RULES}).
 * - Only `delete`-style whole-folder, exact-file and plain file-name mask targets are used (a mask is a file name with
 *   `*` and `?` only, such as `*.log`, never a path or a regular expression; it matches the big files the index keeps,
 *   in the folder or, with RECURSE, below it); registry keys, shell commands and anything else are skipped and
 *   counted, never run.
 * - Every target is sandboxed to the known roots of this computer (home, AppData, ProgramData, temp), strictly
 *   below a root and with no `..`; a target outside them is refused with the reason.
 * - An imported rule is never `safe`: it is `check` with the quarantine (7-day undo), and the never-delete guard
 *   ({@link guardPath}) still has the last word because every recommendation goes through `toRec`.
 *
 * The parts here are pure (text in, rules out); the matcher {@link importedSource} plugs into `matchRule`.
 */
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join, posix, win32 } from "node:path";
import { guardPath, normPath, type DiskEnv, type DiskRule, type RuleSource } from "./disk-rules.js";

/** The biggest rules file accepted (the real winapp2.ini is about 1 MB). */
export const MAX_RULES_BYTES = 2 * 1024 ** 2;
/** The most rules kept from one file. */
export const MAX_RULES = 3000;
/** The most targets kept per rule. */
export const MAX_TARGETS = 8;

/** One place a rule points at, written with variables (`%LocalAppData%`, `~`) so the list works on any computer. */
export interface ImportedTarget {
  /** The path template: Windows `%Var%\\...` or `~/...`; may hold `*` in a folder name. */
  tpl: string;
  kind: "dir" | "file";
  /** A file-name mask target (`...\\*.log`): the match also covers the folders below (winapp2 RECURSE). */
  recurse?: boolean;
}

/** One imported rule. */
export interface ImportedRule {
  /** Stable id from the source and name. */
  id: string;
  name: string;
  source: "winapp2" | "cleanerml";
  targets: ImportedTarget[];
}

/** Why one entry of the file was not used. */
export interface ImportSkip {
  name: string;
  reason: string;
}

/** The result of reading a rules file. */
export interface ImportResult {
  rules: ImportedRule[];
  skipped: ImportSkip[];
  /** Entries in the file, used or not. */
  total: number;
}

/** The longest mask kept, and the most masks taken from one `*.a;*.b` list. */
const MASK_MAX = 40;
const MASKS_PER_KEY = 4;

/**
 * The file-name masks of a winapp2 mask field (`*.log;*.tmp`): each is a plain file name with `*` and `?` and at least
 * one fixed character, so `*`, `*.*` and anything with a path or odd character is dropped (a whole folder has its own
 * target kind).
 *
 * @param field - The text between the pipes.
 * @returns The masks kept (at most {@link MASKS_PER_KEY}); empty when the field is not a mask list.
 */
export function fileMasks(field: string): string[] {
  const out: string[] = [];
  for (const m of field.split(";").map((x) => x.trim()).filter(Boolean)) {
    if (m.length > MASK_MAX || !/^[\w .()~*?-]+$/.test(m) || !/[*?]/.test(m) || !/[A-Za-z0-9]/.test(m)) return [];
    out.push(m);
  }
  return out.length <= MASKS_PER_KEY ? out : [];
}

const short = (s: string) => createHash("sha1").update(s).digest("hex").slice(0, 8);
const clean = (s: string) => [...s].filter((c) => c.charCodeAt(0) > 31).join("").trim().slice(0, 120);

/** The environment variables a template may use, resolved from the computer's own places. */
function vars(e: DiskEnv): Record<string, string> {
  const home = e.home;
  return {
    localappdata: e.local,
    appdata: e.roaming,
    programdata: e.programData,
    userprofile: home,
    temp: e.temp,
    tmp: e.temp,
    home,
    xdg_cache_home: posix.join(home, ".cache"),
    xdg_config_home: posix.join(home, ".config"),
    xdg_data_home: posix.join(home, ".local", "share"),
  };
}

/** The roots a target must be strictly below. */
function sandboxRoots(e: DiskEnv): string[] {
  return [e.home, e.local, e.roaming, ...(e.plat === "win32" ? [e.programData] : []), e.temp].map((r) => normPath(r, e));
}

/** The result of putting a template into this computer's terms. */
type Expanded = { ok: true; abs: string } | { ok: false; reason: string };

/**
 * Fills a template's variables and checks it against the sandbox: known variables only, no `..`, absolute, and
 * strictly below one of the roots (the fixed part before the first `*` must already be below it).
 */
export function expandTemplate(tpl: string, e: DiskEnv): Expanded {
  if (tpl.includes("\0") || tpl.split(/[\\/]/).includes("..")) return { ok: false, reason: "Path goes up with .." };
  const v = vars(e);
  let bad = "";
  let p = tpl.replace(/%([A-Za-z_]+)%|\$\{?([A-Za-z_]+)\}?/g, (m, a?: string, b?: string) => {
    const val = v[(a ?? b ?? "").toLowerCase()];
    if (val === undefined) bad = m;
    return val ?? "";
  });
  if (bad) return { ok: false, reason: `Unknown variable ${bad}` };
  if (p === "~" || p.startsWith("~/") || p.startsWith("~\\")) p = e.home + p.slice(1);
  const m = e.plat === "win32" ? win32 : posix;
  p = p.replace(e.plat === "win32" ? /[\\/]+/g : /\/+/g, m.sep);
  if (!m.isAbsolute(p)) return { ok: false, reason: "Path is not absolute" };
  const parts = p.split(m.sep);
  const w = parts.findIndex((s) => /[*?]/.test(s));
  const base = normPath((w < 0 ? parts : parts.slice(0, w)).join(m.sep) || m.sep, e);
  const roots = sandboxRoots(e);
  const below = roots.some((r) => base !== r && base.startsWith(r.endsWith(m.sep) ? r : r + m.sep));
  if (!below) return { ok: false, reason: "Outside the known folders (home, AppData, ProgramData, temp)" };
  // Never a protected place, and never a wildcard that would reach every folder of one (`%LocalAppData%\\*`).
  const g = guardPath(w < 0 ? p : parts.slice(0, w).join(m.sep), e);
  if (!g.ok) return { ok: false, reason: `Protected place (${g.reason})` };
  return { ok: true, abs: p };
}

/**
 * A template turned into a regular expression over the normalized "/" path (a `*` is one folder name, or part of the
 * file name in the last segment). With `recurse` a file mask also matches in any folder below the one it names.
 */
function patternOf(abs: string, e: DiskEnv, recurse = false): RegExp {
  const s = normPath(abs, e).replace(/\\/g, "/").toLowerCase();
  const segs = s.split("/").map((seg) => seg.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]+").replace(/\?/g, "[^/]"));
  const last = segs.pop() ?? "";
  return new RegExp(`^${segs.join("/")}/${recurse ? "(?:.+/)?" : ""}${last}$`);
}

/** The attribute pairs of one XML tag's text. */
function attrs(tag: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of tag.matchAll(/([A-Za-z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) out[m[1]!.toLowerCase()] = unxml(m[2] ?? m[3] ?? "");
  return out;
}
const unxml = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");

/**
 * Reads a `winapp2.ini` text. Keeps `FileKeyN=dir|mask|flags` lines whose mask is "everything" (`*.*`, `*`, none) as
 * a whole-folder target, or a plain file name as an exact-file target; everything else is skipped and counted.
 */
export function parseWinapp2(text: string, e: DiskEnv): ImportResult {
  const rules: ImportedRule[] = [];
  const skipped: ImportSkip[] = [];
  let total = 0;
  let name = "";
  let keys: string[] = [];
  let excluded = false;
  const flush = () => {
    if (!name) return;
    total++;
    const targets: ImportedTarget[] = [];
    let masked = 0;
    for (const k of keys) {
      const [dirRaw = "", maskRaw = "", flags = ""] = k.split("|");
      const dir = dirRaw.trim().replace(/[\\/]+$/, "");
      const mask = maskRaw.trim();
      const exact = !!mask && !/[*?]/.test(mask) && !mask.includes(";");
      const whole = !mask || mask === "*.*" || mask === "*";
      if (!dir) continue;
      if (flags.toUpperCase().includes("REMOVESELF") && !whole) continue;
      if (!whole && !exact) {
        const masks = fileMasks(mask);
        if (!masks.length) {
          masked++;
          continue;
        }
        const recurse = flags.toUpperCase().includes("RECURSE");
        for (const m of masks) targets.push({ tpl: `${dir}\\${m}`, kind: "file", ...(recurse ? { recurse: true } : {}) });
        continue;
      }
      targets.push(exact ? { tpl: `${dir}\\${mask}`, kind: "file" } : { tpl: dir, kind: "dir" });
    }
    const nm = clean(name);
    const why = excluded ? "Has ExcludeKey lines (not supported)" : !targets.length ? (masked ? "Only file masks that are not plain names (not supported)" : "No file targets (registry or detection only)") : "";
    if (why) skipped.push({ name: nm, reason: why });
    else if (rules.length < MAX_RULES) {
      const safeTargets: ImportedTarget[] = [];
      for (const t of targets.slice(0, MAX_TARGETS)) {
        const x = expandTemplate(t.tpl, e);
        if (x.ok) safeTargets.push(t);
        else skipped.push({ name: nm, reason: x.reason });
      }
      if (safeTargets.length) rules.push({ id: `winapp2-${short(nm)}`, name: nm, source: "winapp2", targets: safeTargets });
    }
    name = "";
    keys = [];
    excluded = false;
  };
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith(";")) continue;
    const sec = /^\[(.+)\]$/.exec(line);
    if (sec) {
      flush();
      name = sec[1]!;
      continue;
    }
    const kv = /^([A-Za-z]+?)(\d*)=(.*)$/.exec(line);
    if (!kv || !name) continue;
    const key = kv[1]!.toLowerCase();
    if (key === "filekey") keys.push(kv[3]!);
    else if (key === "excludekey") excluded = true;
  }
  flush();
  return { rules, skipped: skipped.slice(0, 200), total };
}

/** The platform names CleanerML's `os` attribute uses. */
const osName = (e: DiskEnv) => (e.plat === "win32" ? "windows" : e.plat === "darwin" ? "darwin" : "linux");

/**
 * Reads a CleanerML text. Each `<option>` becomes one rule (named from the cleaner and option labels) from its
 * `<action command="delete">` lines: `search="file"` (exact path), `glob` with a trailing `/*`, and `walk.all` /
 * `walk.files` without a filter (the whole folder). Actions for another operating system, other commands (shred,
 * truncate, sqlite, json, winreg, ini, process) and filters are skipped.
 */
export function parseCleanerMl(text: string, e: DiskEnv): ImportResult {
  const rules: ImportedRule[] = [];
  const skipped: ImportSkip[] = [];
  let total = 0;
  for (const cm of text.matchAll(/<cleaner\b([^>]*)>([\s\S]*?)<\/cleaner>/g)) {
    const cleaner = attrs(cm[1]!).id ?? "cleaner";
    const clabel = /<label[^>]*>([\s\S]*?)<\/label>/.exec(cm[2]!)?.[1] ?? cleaner;
    for (const om of cm[2]!.matchAll(/<option\b([^>]*)>([\s\S]*?)<\/option>/g)) {
      total++;
      const oid = attrs(om[1]!).id ?? "option";
      const olabel = /<label[^>]*>([\s\S]*?)<\/label>/.exec(om[2]!)?.[1] ?? oid;
      const nm = clean(unxml(`${clabel} · ${olabel}`));
      const targets: ImportedTarget[] = [];
      let unsupported = 0;
      for (const am of om[2]!.matchAll(/<action\b([^>]*?)\/?>/g)) {
        const a = attrs(am[1]!);
        if (a.os && a.os.toLowerCase() !== osName(e)) continue;
        const path = a.path;
        if (a.command !== "delete" || !path || a.regex || a.nregex || a.type) {
          unsupported++;
          continue;
        }
        const search = a.search ?? "file";
        if (search === "walk.all" || search === "walk.files") targets.push({ tpl: path, kind: "dir" });
        else if (search === "glob" && /[\\/]\*$/.test(path) && !/[*?]/.test(path.slice(0, -2))) targets.push({ tpl: path.slice(0, -2), kind: "dir" });
        else if (search === "glob" && !/[*?]/.test(path.replace(/[\\/][^\\/]*$/, "")) && fileMasks(path.replace(/^.*[\\/]/, "")).length === 1) targets.push({ tpl: path, kind: "file" });
        else if (search === "file" && !/[*?]/.test(path)) targets.push({ tpl: path, kind: "file" });
        else unsupported++;
      }
      if (!targets.length) {
        skipped.push({ name: nm, reason: unsupported ? "Only actions that are not supported (filters, shred, sqlite…)" : "Nothing for this operating system" });
        continue;
      }
      const ok: ImportedTarget[] = [];
      for (const t of targets.slice(0, MAX_TARGETS)) {
        const x = expandTemplate(t.tpl, e);
        if (x.ok) ok.push(t);
        else skipped.push({ name: nm, reason: x.reason });
      }
      if (ok.length && rules.length < MAX_RULES) rules.push({ id: `cleanerml-${short(`${cleaner}/${oid}`)}`, name: nm, source: "cleanerml", targets: ok });
    }
  }
  return { rules, skipped: skipped.slice(0, 200), total };
}

/**
 * Reads a rules file of either format.
 *
 * @param text - The file's text.
 * @param e - The places of this computer (the sandbox).
 * @throws When the file is too big or is neither format.
 */
export function parseRulesFile(text: string, e: DiskEnv): ImportResult {
  if (Buffer.byteLength(text, "utf8") > MAX_RULES_BYTES) throw new Error(`The rules file is bigger than ${MAX_RULES_BYTES / 1024 ** 2} MB.`);
  const t = text.replace(/^\uFEFF/, "").trimStart();
  if (t.startsWith("<")) {
    if (!/<cleaner\b/.test(t)) throw new Error("Not a CleanerML file (no <cleaner>).");
    return parseCleanerMl(t, e);
  }
  if (!/^\s*\[.+\]/m.test(t)) throw new Error("Not a winapp2.ini or CleanerML file.");
  return parseWinapp2(t, e);
}

/**
 * Turns imported rules into a matcher for `matchRule` / `recommend`. Exact folders and files are a hash lookup; only
 * the targets with a `*` are tested as patterns (after a cheap prefix check), so thousands of rules stay fast.
 * Every rule is `check` + quarantine, with the source's name as the reason.
 */
export function importedSource(imported: ImportedRule[], e: DiskEnv): RuleSource {
  const exact = new Map<string, DiskRule>();
  const wild: Array<{ prefix: string; re: RegExp; rule: DiskRule }> = [];
  for (const r of imported) {
    const label = r.source === "winapp2" ? "winapp2" : "CleanerML";
    for (const t of r.targets) {
      const x = expandTemplate(t.tpl, e);
      if (!x.ok) continue;
      const rule: DiskRule = {
        id: `imp-${r.id}`,
        risk: "check",
        action: "quarantine",
        kind: t.kind,
        he: `מרשימת ${label}: ${r.name}. נשמר 7 ימים להחזרה`,
        en: `From the ${label} list: ${r.name}. Kept 7 days to undo`,
      };
      if (/[*?]/.test(x.abs)) {
        const re = patternOf(x.abs, e, t.recurse);
        wild.push({ prefix: normPath(x.abs, e).replace(/\\/g, "/").toLowerCase().split(/[*?]/)[0]!, re, rule });
      } else exact.set(`${t.kind}:${normPath(x.abs, e)}`, rule);
    }
  }
  return {
    match(path, kind, env) {
      const p = normPath(path, env);
      const hit = exact.get(`${kind}:${p}`);
      if (hit) return hit;
      if (!wild.length) return undefined;
      const s = p.replace(/\\/g, "/").toLowerCase();
      for (const w of wild) if (w.rule.kind === kind && s.startsWith(w.prefix) && w.re.test(s)) return w.rule;
      return undefined;
    },
    size: exact.size + wild.length,
  };
}


/** Where the imported list is kept (inside the data folder). */
export const rulesFileOf = (dataRoot: string) => join(dataRoot, "disk-imported-rules.json");

/** The imported list as it is kept in {@link rulesFileOf}. */
export interface ImportedFile {
  at: string;
  name: string;
  total: number;
  rules: ImportedRule[];
  skipped: ImportSkip[];
}

/**
 * What the page lists of the imported rules. kesherd makes the same from the file (`port/disk_rules.rs`); change both.
 *
 * @param f - The kept list, or `null` when none is imported.
 * @returns The answer of `GET /api/pc-health/disk/rules`.
 */
export function importedRulesView(f: ImportedFile | null) {
  return f ? { imported: true, at: f.at, name: f.name, total: f.total, count: f.rules.length, skipped: f.skipped.length, skippedList: f.skipped.slice(0, 50), rules: f.rules.slice(0, 100).map((r) => ({ id: r.id, name: r.name, source: r.source, targets: r.targets.length })), maxBytes: MAX_RULES_BYTES } : { imported: false, maxBytes: MAX_RULES_BYTES };
}

/** Reads the saved list as a matcher, for callers outside the routes (the chat tools); `undefined` when none is imported. */
export async function loadImportedSource(dataRoot: string, e: DiskEnv): Promise<RuleSource | undefined> {
  try {
    const f = JSON.parse(await readFile(rulesFileOf(dataRoot), "utf8")) as { rules?: ImportedRule[] } | null;
    return f?.rules?.length ? importedSource(f.rules, e) : undefined;
  } catch {
    return undefined;
  }
}
