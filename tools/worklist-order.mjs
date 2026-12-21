// The category order lives in docs/WORK_LIST.md ("Order of work by whole categories") and in TASK_CATEGORIES
// (packages/shared/src/task-category.ts). One list: WORK_LIST decides. `--check` fails when they differ,
// `--write` rewrites TASK_CATEGORIES to match WORK_LIST. Plain node, no dependencies.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const repo = join(fileURLToPath(import.meta.url), "..", "..");
const WORK_LIST = join(repo, "docs", "WORK_LIST.md");
const CATEGORY_TS = join(repo, "packages", "shared", "src", "task-category.ts");
const HEADING = /^##\s+Order of work by whole categories/;
const ENTRY_START = /^\s*\d+[a-z]?\s*[–—-]\s/;

/**
 * Parse the category order paragraph of WORK_LIST.md: entries "id – name [bracket-id]" separated by " · ".
 * A bracket id (e.g. [redesign]) wins over the number; a number alone is its own id (0a, 3, 10).
 *
 * @param {string} text - The whole WORK_LIST.md.
 * @returns {string[]} The category ids, most important first.
 */
export function parseWorkListOrder(text) {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const at = lines.findIndex((l) => HEADING.test(l));
  if (at < 0) throw new Error('WORK_LIST.md has no "Order of work by whole categories" section');
  const para = [];
  for (const line of lines.slice(at + 1)) {
    if (ENTRY_START.test(line)) para.push(line.trim());
    else if (para.length) break;
  }
  if (!para.length) throw new Error("the category paragraph (entries 'id – name' separated by ' · ') was not found");
  const ids = [];
  for (const raw of para.join(" ").split(" · ")) {
    const entry = raw.trim();
    const m = /^(\d+[a-z]?)\s*[–—-]\s/.exec(entry);
    if (!m) throw new Error(`cannot read the category entry: "${entry.slice(0, 40)}"`);
    const bracket = /\[([a-z][a-z0-9-]*)\]/i.exec(entry);
    const id = bracket ? bracket[1] : m[1];
    if (ids.includes(id)) throw new Error(`category "${id}" is listed twice in WORK_LIST.md`);
    ids.push(id);
  }
  return ids;
}

const ARRAY = /(export const TASK_CATEGORIES = )\[([^\]]*)\]( as const;)/;

/**
 * Read TASK_CATEGORIES from the source of task-category.ts.
 *
 * @param {string} src - The file's text.
 * @returns {string[]} The ids in the array's order.
 */
export function parseCategoryArray(src) {
  const m = ARRAY.exec(src);
  if (!m) throw new Error("TASK_CATEGORIES array not found in task-category.ts");
  return [...m[2].matchAll(/"([^"]+)"/g)].map((x) => x[1]);
}

/**
 * Replace the TASK_CATEGORIES array in the source of task-category.ts.
 *
 * @param {string} src - The file's text.
 * @param {string[]} ids - The new order.
 * @returns {string} The new text.
 */
export function writeCategoryArray(src, ids) {
  if (!ARRAY.test(src)) throw new Error("TASK_CATEGORIES array not found in task-category.ts");
  return src.replace(ARRAY, (_all, a, _body, c) => `${a}[${ids.map((i) => `"${i}"`).join(", ")}]${c}`);
}

/**
 * Compare the two orders.
 *
 * @param {string[]} workList - The order in WORK_LIST.md.
 * @param {string[]} code - The order in TASK_CATEGORIES.
 * @returns {string | undefined} A message that says what differs, or undefined when they match.
 */
export function describeDifference(workList, code) {
  if (workList.length === code.length && workList.every((id, i) => id === code[i])) return undefined;
  const missing = workList.filter((id) => !code.includes(id));
  const extra = code.filter((id) => !workList.includes(id));
  const parts = [];
  if (missing.length) parts.push(`missing from TASK_CATEGORIES: ${missing.join(", ")}`);
  if (extra.length) parts.push(`not in WORK_LIST: ${extra.join(", ")}`);
  if (!parts.length) parts.push("same ids, different order");
  return `WORK_LIST order:       ${workList.join(" ")}\nTASK_CATEGORIES order: ${code.join(" ")}\n${parts.join("; ")}`;
}

function main(argv) {
  const mode = argv.includes("--write") ? "write" : argv.includes("--check") ? "check" : "";
  if (!mode) {
    console.error("usage: node tools/worklist-order.mjs --check | --write");
    return 2;
  }
  const order = parseWorkListOrder(readFileSync(WORK_LIST, "utf8"));
  const src = readFileSync(CATEGORY_TS, "utf8");
  const diff = describeDifference(order, parseCategoryArray(src));
  if (mode === "check") {
    if (!diff) return 0;
    console.error(`The category order in docs/WORK_LIST.md and TASK_CATEGORIES differ. Fix with: node tools/worklist-order.mjs --write\n${diff}`);
    return 1;
  }
  if (diff) writeFileSync(CATEGORY_TS, writeCategoryArray(src, order));
  console.log(diff ? "TASK_CATEGORIES rewritten to match WORK_LIST.md" : "already in sync");
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    process.exitCode = 1;
  }
}
