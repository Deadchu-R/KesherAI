// Writes journal-search.json by running the TypeScript `Journal.search` on a made-up journal. Run from the root:
// node --conditions=source --import tsx apps/kesherd/crates/kesher-core/tests/fixtures/journal-search.gen.mjs
import { existsSync, writeFileSync } from "node:fs";
import { Journal } from "../../../../../../packages/core/src/journal.ts";

const entities = [
  { name: "Dana Levi", aliases: ["דנה"], summary: "owns the Budget", days: ["2030-03-16", "2030-03-17"], lastSeen: 50 },
  { name: "Hidden budget", aliases: [], days: [], lastSeen: 60, hidden: true },
  { name: "budget2", aliases: [], days: [], lastSeen: 5 },
];
const days = ["2030-03-17", "2030-03-16"];
const data = {
  "2030-03-17": {
    insights: { observations: [{ t0: 10, text: `${"🎈x ".repeat(40)}the   budget\n\twas\u00a0\u2003cut ${"y".repeat(300)}`, kind: "focus" }, { t0: 11, text: "nothing" }], actions: [{ t: 12, text: "send Budget", who: "Dana" }, { t: 13, text: "budget again" }] },
    meetings: [
      { title: "Sync", t0: 20, segments: [{ t: 21, text: "hello" }, { t: 22, text: "the budget is fine" }] },
      { title: "Budget talk", t0: 23, segments: [] },
      { title: "Other", t0: 24, summary: "about the budget\nplan", segments: [{ t: 25, text: "x" }] },
    ],
    captures: [
      { t: 30, app: "mail", title: "Inbox", text: "budget mail", frame: "1.jpg" },
      { t: 31, app: "mail", title: "Inbox", text: "budget more" },
      { t: 32, app: "code", title: "budget.ts", text: "no match here" },
      { t: 33, app: "code", title: "budget.ts", skipped: "rule" },
      { t: 34, app: "mail", title: "Inbox", text: "budget back", frame: "" },
    ],
  },
  "2030-03-16": { insights: { observations: [{ t0: 1, text: "İİİİ budget and תקציב" }], actions: [] }, meetings: [], captures: [{ t: 2, app: "a", title: "תקציב budget" }] },
};

const cases = [];
const run = async (name, q, limit, elsewhere) => {
  const journal = new Journal("/nonexistent", () => undefined);
  journal.entities = entities;
  journal.days = async () => days;
  journal.insights = async (d) => data[d].insights;
  journal.meetings = async (d) => data[d].meetings;
  journal.captures = async (d) => data[d].captures;
  let asked = null;
  const read = elsewhere && (async (ask) => ((asked = ask), elsewhere));
  const out = await journal.search(q, limit, read);
  cases.push({ name, q, limit: limit ?? 60, elsewhere: elsewhere ?? null, asked, out: JSON.stringify(out) });
};
await run("word", "  BUDGET ");
await run("two-words", "budget the");
await run("hebrew", "תקציב\u00a0budget");
await run("alias", "דנה");
await run("empty", " \t ");
await run("limit", "budget", 2);
await run("small-limit-stops-after-a-day", "budget", 1);
await run("elsewhere", "budget", 3, [{ kind: "screen", day: "d", t: 40, title: "k", snippet: "s" }, { kind: "screen", day: "d", t: 1, title: "k", snippet: "s" }]);

const out = "apps/kesherd/crates/kesher-core/tests/fixtures/journal-search.json";
if (existsSync(out) && !process.argv.includes("--write")) throw new Error(`${out} exists; pass --write to record again`);
writeFileSync(out, `${JSON.stringify({ entities, days, data, cases }, null, 1)}\n`);
