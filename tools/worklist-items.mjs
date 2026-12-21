#!/usr/bin/env node
// Parses docs/WORK_LIST.md into a JSON list of items (read-only).
// Usage: node tools/worklist-items.mjs [--json] [--summary] [--check-unassigned N] [file]
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const STATUS = { "✅": "done", "⬜": "todo", "🟨": "partial" };
const ITEM_RE = /^- (✅|⬜|🟨)\s*(.*)$/u;
const DATE_RE = /(?:^|\s)(\d{1,2}\.\d{1,2}(?:\.\d{2,4})?)(?=\s|$)/u;
const CAT_RE = /\bcat\s+(\d+[a-z]?\d*)(?:\s+[–-]\s+([^\s:·,;]+))?/iu;
const BACKLOG_RE = /^#{1,4}\s+Backlog\s+(\d+[a-z]?)\s+[–-]\s+(.*)$/iu;
const HEAD_RE = /^(#{1,4})\s+(.*)$/u;

/** Lowercase slug that keeps Hebrew and other letters/digits. */
export function slugify(text, max = 40) {
  const s = String(text ?? "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "");
  return s.slice(0, max).replace(/-+$/g, "") || "item";
}

/** First sentence of the text, at most 120 characters. */
export function makeTitle(text) {
  const clean = String(text ?? "").replace(/\s+/g, " ").trim();
  const m = clean.match(/^(.+?[.!?؟])(?=\s|$)/u);
  let t = m && m[1].length >= 8 ? m[1] : clean;
  if (t.length > 120) t = t.slice(0, 119).trimEnd() + "…";
  return t;
}

/** Parses WORK_LIST markdown into items. Never throws. */
export function parseWorkListItems(markdown) {
  const items = [];
  try {
    const lines = String(markdown ?? "").split(/\r?\n/);
    let anchor = "top";
    let sectionCat = null;
    const seen = new Map();
    lines.forEach((line, idx) => {
      try {
        const h = HEAD_RE.exec(line);
        if (h) {
          anchor = slugify(h[2], 60);
          const b = BACKLOG_RE.exec(line);
          sectionCat = b ? b[1].toLowerCase() : null;
          return;
        }
        const m = ITEM_RE.exec(line);
        if (!m) return;
        const status = STATUS[m[1]];
        let rest = m[2];
        const cm = CAT_RE.exec(rest);
        let category = null;
        let categoryName = null;
        if (cm) {
          category = cm[1].toLowerCase();
          categoryName = cm[2] || null;
          rest = (rest.slice(0, cm.index) + " " + rest.slice(cm.index + cm[0].length)).replace(/\s+/g, " ").trim();
        } else if (sectionCat) {
          category = sectionCat;
        }
        const dm = DATE_RE.exec(rest);
        const date = dm ? dm[1] : null;
        if (dm) rest = (rest.slice(0, dm.index) + " " + rest.slice(dm.index + dm[0].length)).replace(/\s+/g, " ").trim();
        const title = makeTitle(rest);
        const cat = category ?? "unassigned";
        const base = `${cat}/${anchor}/${slugify(title)}`;
        const n = (seen.get(base) ?? 0) + 1;
        seen.set(base, n);
        items.push({
          id: n === 1 ? base : `${base}-${n}`,
          category: cat,
          categoryName,
          status,
          date,
          title,
          section: anchor,
          line: idx + 1,
        });
      } catch {
        /* odd line: skip */
      }
    });
  } catch {
    /* tolerate anything */
  }
  return items;
}

/** Counts per category and status plus the unassigned total. */
export function summarize(items) {
  const byCategory = {};
  for (const it of items) {
    const c = (byCategory[it.category] ??= { done: 0, todo: 0, partial: 0, total: 0 });
    c[it.status]++;
    c.total++;
  }
  return { total: items.length, unassigned: byCategory.unassigned?.total ?? 0, byCategory };
}

function main(argv) {
  const args = argv.slice(2);
  const file = args.find((a, i) => !a.startsWith("--") && args[i - 1] !== "--check-unassigned")
    ?? fileURLToPath(new URL("../docs/WORK_LIST.md", import.meta.url));
  const items = parseWorkListItems(readFileSync(file, "utf8"));
  const sum = summarize(items);
  if (args.includes("--json")) console.log(JSON.stringify(items, null, 2));
  if (args.includes("--summary")) {
    console.log(`items: ${sum.total}, unassigned: ${sum.unassigned}`);
    for (const [cat, c] of Object.entries(sum.byCategory).sort((a, b) => a[0].localeCompare(b[0], "en", { numeric: true }))) {
      console.log(`cat ${cat}: done ${c.done}, todo ${c.todo}, partial ${c.partial} (total ${c.total})`);
    }
  }
  const i = args.indexOf("--check-unassigned");
  if (i >= 0) {
    const limit = Number(args[i + 1]);
    if (!Number.isFinite(limit)) { console.error("--check-unassigned needs a number"); return 2; }
    if (sum.unassigned > limit) { console.error(`unassigned items: ${sum.unassigned} > ${limit}`); return 1; }
  }
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exitCode = main(process.argv);
