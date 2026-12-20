/**
 * Writes docs/REPO_MAP.md: one short, deterministic map of the repo (folder, purpose, key files and their first
 * documented sentence), so a run needs fewer searches and opened files. No timestamps, sorted by code point, paths
 * with forward slashes, so two runs give the same file.
 *
 *   node tools/gen-repo-map.mjs           (writes docs/REPO_MAP.md)
 *   node tools/gen-repo-map.mjs --check   (exit 1 when the file on disk is stale)
 */
/* global process, console */
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SKIP_DIRS = new Set(["node_modules", "dist", "build", ".git", ".claude", "out", "coverage"]);
/** Folders whose files are listed one per line (small, high-value). The rest are grouped by name prefix. */
const LISTED = ["packages/agent/src", "packages/providers/src", "packages/core/src/routes", "packages/plugin-sdk/src", "apps/hub/src", "apps/desktop/src"];
const MAX_PURPOSE = 100;

const byCodePoint = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const isSource = (n) => /\.(ts|tsx|mjs|js)$/.test(n) && !/\.(test|d)\.[a-z]+$/.test(n);

/** The files (not tests) directly in a folder, sorted. */
function filesIn(root, rel) {
  const dir = join(root, rel);
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile() && isSource(e.name)).map((e) => e.name).sort(byCodePoint);
}

/** The subfolders of a folder, sorted, without build output. */
function dirsIn(root, rel) {
  const dir = join(root, rel);
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory() && !SKIP_DIRS.has(e.name)).map((e) => e.name).sort(byCodePoint);
}

/** Total source files under a folder (recursive). */
function countFiles(root, rel) {
  let n = filesIn(root, rel).length;
  for (const d of dirsIn(root, rel)) n += countFiles(root, `${rel}/${d}`);
  return n;
}

/**
 * The first sentence of a file's leading comment (TSDoc block or `//` line), or "" when it has none.
 *
 * @param source - The file's source.
 */
export function firstSentence(source) {
  const text = source.replace(/\r\n/g, "\n");
  const m = /^\s*(?:(?:import|export)[^\n]*\n\s*)*?\/\*\*?([\s\S]*?)\*\//.exec(text) || /^\s*\/\/\s?([^\n]*)/.exec(text);
  if (!m) return "";
  const body = m[1].split("\n").map((l) => l.replace(/^\s*\*?\s?/, "")).filter((l) => l && !l.startsWith("@")).join(" ").trim();
  return clip(sentenceOf(body));
}

/** The text of a body up to its first full stop that is followed by a space and is not inside a quote, backtick or bracket. */
function sentenceOf(body) {
  for (const m of body.matchAll(/\.(?=\s|$)/g)) {
    const head = body.slice(0, m.index + 1);
    if (openerAt(head) < 0) return head;
  }
  return body;
}

/** The index of the first quote, backtick or bracket in `text` that is still open, or -1 when all are closed. */
function openerAt(text) {
  const stack = [];
  const pairs = { "(": ")", "[": "]", "{": "}", "\u201c": "\u201d", "\u00ab": "\u00bb" };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    const top = stack.length ? stack[stack.length - 1] : null;
    if (top && top.close === c) stack.pop();
    else if (top && (top.close === "`" || top.close === '"')) continue;
    else if (c === "`" || c === '"') stack.push({ close: c, at: i });
    else if (pairs[c]) stack.push({ close: pairs[c], at: i });
  }
  return stack.length ? stack[0].at : -1;
}

/** Shortens a sentence at a word end to at most MAX_PURPOSE characters, never inside a quote, backtick or bracket. */
function clip(sentence) {
  if (sentence.length <= MAX_PURPOSE) return sentence;
  let cut = sentence.slice(0, MAX_PURPOSE - 1);
  if (!/\s/.test(sentence[MAX_PURPOSE - 1])) cut = cut.slice(0, Math.max(cut.lastIndexOf(" "), 0));
  const open = openerAt(cut);
  if (open > 0) cut = cut.slice(0, open);
  cut = cut.replace(/[\s:;,(\-\u2014\u2013]+$/, "");
  return cut ? `${cut}\u2026` : `${sentence.slice(0, MAX_PURPOSE - 1)}\u2026`;
}

/** Up to `limit` exported names of a file, in source order. */
function exportsOf(text, limit) {
  const names = [];
  for (const m of text.matchAll(/^export\s+(?:async\s+)?(?:function\*?|const|class|interface|type|enum)\s+([A-Za-z_$][\w$]*)/gm)) {
    if (!names.includes(m[1])) names.push(m[1]);
  }
  return names.slice(0, limit);
}

/** One line per file: `name: purpose (exports)`. */
function listLine(root, rel, name) {
  const text = readFileSync(join(root, rel, name), "utf8").replace(/\r\n/g, "\n");
  const purpose = firstSentence(text);
  const ex = exportsOf(text, 3);
  return `- \`${name}\`${purpose ? `: ${purpose}` : ""}${ex.length && !/routes$/.test(rel) ? ` [${ex.join(", ")}]` : ""}`;
}

/** Groups the files of a big folder by the first word of their name: `prefix-* (n)`. */
function groupLines(files) {
  const groups = new Map();
  for (const f of files) {
    const word = f.replace(/\.[a-z]+$/, "").split(/[-.]/)[0].replace(/^([A-Z][a-z0-9]+).*/, "$1").toLowerCase();
    groups.set(word, (groups.get(word) ?? 0) + 1);
  }
  const top = [...groups].filter(([, n]) => n >= 3).sort((a, b) => b[1] - a[1] || byCodePoint(a[0], b[0])).slice(0, 25);
  return top.length ? [`- name groups: ${top.map(([w, n]) => `${w}* (${n})`).join(", ")}`] : [];
}

/**
 * Builds the map text for a repo root.
 *
 * @param root - The repository root.
 * @returns The Markdown, with `\n` line ends and no timestamps.
 */
export function buildRepoMap(root) {
  const out = [
    "# Repo map (generated, do not edit)",
    "",
    "Made by `node tools/gen-repo-map.mjs` (`pnpm repo-map`). Folder, purpose, key files. Search for the exact function after you pick the file.",
    "",
  ];
  const units = [];
  for (const group of ["packages", "apps"]) for (const d of dirsIn(root, group)) units.push(`${group}/${d}`);
  for (const unit of units) {
    let purpose = "";
    const pkgPath = join(root, unit, "package.json");
    if (existsSync(pkgPath)) {
      try { purpose = JSON.parse(readFileSync(pkgPath, "utf8")).description ?? ""; } catch { /* no description */ }
    }
    const src = `${unit}/src`;
    out.push(`## ${unit}`, "", `${purpose || "(no description in package.json)"}`.slice(0, 220), "");
    if (!existsSync(join(root, src))) continue;
    const files = filesIn(root, src);
    const subs = dirsIn(root, src).map((d) => `${d}/ (${countFiles(root, `${src}/${d}`)})`);
    out.push(`- \`src/\`: ${countFiles(root, src)} source files${subs.length ? `; folders: ${subs.join(", ")}` : ""}`);
    if (LISTED.includes(src)) for (const f of files) out.push(listLine(root, src, f));
    else {
      if (files.includes("index.ts")) out.push(listLine(root, src, "index.ts"));
      out.push(...groupLines(files));
    }
    if (src === "packages/core/src") for (const f of ["routes", "server"]) if (dirsIn(root, src).includes(f)) out.push(`- \`${f}/\`: ${f === "routes" ? "HTTP routes, one file per area (listed below)" : "server start-up and wiring"}`);
    if (src === "packages/core/src") {
      out.push("", "### packages/core/src/routes", "");
      for (const f of filesIn(root, `${src}/routes`)) out.push(listLine(root, `${src}/routes`, f));
    }
    out.push("");
  }
  out.push("## Other", "", "- `docs/`: VISION.md (plans), RESEARCH_LOG.md (research), SECURITY_REVIEW.md, rules/*.md (path rules), skills/ (how-tos).", "- `tools/`, `scripts/`: node helper scripts (test-changed.js, gen-repo-map.mjs, check-*.mjs).", "");
  return out.join("\n");
}

/** Runs the CLI: writes (or with --check, compares) docs/REPO_MAP.md. */
function main() {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const file = join(root, "docs", "REPO_MAP.md");
  const text = buildRepoMap(root);
  if (process.argv.includes("--check")) {
    // A CRLF checkout (Windows) must not look stale: compare the text with `\n` line ends.
    const same = existsSync(file) && readFileSync(file, "utf8").replace(/\r\n/g, "\n") === text;
    if (!same) console.error("docs/REPO_MAP.md is stale: run pnpm repo-map");
    process.exit(same ? 0 : 1);
  }
  writeFileSync(file, text);
  console.log(`docs/REPO_MAP.md: ${text.split("\n").length} lines`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
