// Writes journal-summarize.json by running the TypeScript `Journal` with a fake model. Run from the root:
// node --conditions=source --import tsx apps/kesherd/crates/kesher-core/tests/fixtures/journal-summarize.gen.mjs
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import crypto from "node:crypto";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.TZ = "Etc/GMT-2"; // two hours ahead of UTC, no summer time
let ids = 0;
crypto.randomUUID = () => `id-${++ids}`;
syncBuiltinESMExports();
const { Journal } = await import("../../../../../../packages/core/src/journal.ts");

const root = mkdtempSync(join(tmpdir(), "journal-summarize-"));
const NOW = Date.UTC(2030, 2, 17, 12, 0);
Date.now = () => NOW;
const day = "2030-03-17";
const ID = "a".repeat(36);
const T = Date.UTC(2030, 2, 17, 6, 30);
const cases = [];
const cap = (i, more) => ({ t: T + i * 60_000, app: "code", title: "main.ts", ...more });
const run = async (name, { op = "summarize", force = false, caps = [], insights = null, meeting = null, model = { id: "m1", local: true }, allowCloud = false, answer = "", fail = null }) => {
  const dir = join(root, name);
  mkdirSync(join(dir, day, "meetings"), { recursive: true });
  writeFileSync(join(dir, day, "captures.jsonl"), caps.map((c) => JSON.stringify(c)).join("\n"));
  if (insights !== null) writeFileSync(join(dir, day, "insights.json"), insights);
  if (meeting) writeFileSync(join(dir, day, "meetings", `${ID}.json`), JSON.stringify(meeting));
  ids = 0;
  const calls = [];
  const turn = async ({ messages }) => {
    calls.push([messages[0].content, messages[1].content]);
    if (fail) throw new Error(fail);
    return { text: answer };
  };
  const journal = new Journal(dir, () => (model ? { ...model, turn } : undefined));
  journal.settings.allowCloud = allowCloud;
  let entities = null;
  journal.addEntities = async (_day, found, t) => {
    entities = { found, t };
  };
  let result = null, error = null;
  try {
    result = JSON.stringify(await (op === "summarize" ? journal.summarize(day, force) : journal.finishMeeting(day, ID)));
  } catch (e) {
    error = e.message;
  }
  const read = (f) => (existsSync(f) ? readFileSync(f, "utf8") : null);
  cases.push({ name, op, force, caps, insights, meeting, model, allowCloud, answer, fail, result, error, calls, entities, after: read(join(dir, day, "insights.json")), meetingAfter: read(join(dir, day, "meetings", `${ID}.json`)) });
};

const long = "שורה ארוכה 🎈".repeat(60);
const caps = [
  cap(0, { text: "  first line here \nabc\n\nfirst line here\nשלום לכולם" }),
  cap(1, { text: "first line here" }),
  cap(2, { idle: true, text: "never" }),
  cap(3, { skipped: "rule" }),
  cap(4, { app: "mail", title: "Inbox", text: long }),
  cap(5, { app: "mail", title: "Inbox" }),
  cap(6, {}),
];
const old = JSON.stringify({ observations: [{ id: "o", t0: 1, t1: 2, text: "old" }], actions: [{ id: "a", t: 1, text: "Send Report", state: "done" }], summarizedTo: T + 60_000, error: "before" });
const answer = `Here: {"observations":[{"from":"08:30","to":"9:05x","kind":"focus","text":"${"w".repeat(700)}"},{"from":"nope","to":"123:00","kind":"","text":"b"},{"text":7}],"actions":[{"text":"send report","who":"x"},{"text":"Call Dana","who":"${"n".repeat(90)}"},{"text":"no one","who":""}],"entities":[{"name":"Dana","kind":"person"},{"name":"x"}]} done`;
await run("summarize", { caps, answer });
await run("summarize-after", { caps, insights: old, answer });
await run("summarize-force", { caps, insights: old, answer, force: true });
await run("summarize-few", { caps: caps.slice(0, 3), insights: old });
await run("summarize-no-model", { caps, model: null });
await run("summarize-cloud", { caps, model: { id: "big", local: false } });
await run("summarize-cloud-allowed", { caps, model: { id: "big", local: false }, allowCloud: true, answer: "no json" });
await run("summarize-fails", { caps, insights: old, fail: "The model stopped." });
await run("summarize-long-log", { caps: Array.from({ length: 80 }, (_, i) => cap(i * 30, { title: `w${i}`, text: `${i} ${"z".repeat(600)}` })), answer: "{}" });

const said = [{ t: T, who: "me", text: "we should ship on Sunday" }, { t: T + 60_000, who: "others", speaker: 2, text: "agreed, I will write the notes" }];
const meeting = (more) => ({ id: ID, title: "Sync", t0: T, segments: said, ...more });
const written = `{"summary":"${"s".repeat(700)}","decisions":["ship",5],"actions":[{"text":"Write notes","who":"Dana"},{"text":"Test","who":3}]}`;
await run("meeting", { op: "finish", meeting: meeting({ error: "old" }), insights: old, answer: written });
await run("meeting-ended", { op: "finish", meeting: meeting({ t1: T + 5 }), answer: '{"summary":"short","decisions":[]}' });
await run("meeting-short", { op: "finish", meeting: meeting({ segments: said.slice(0, 1).map((x) => ({ ...x, text: "hi" })), t1: null }) });
await run("meeting-no-model", { op: "finish", meeting: meeting({}), model: null });
await run("meeting-cloud", { op: "finish", meeting: meeting({}), model: { id: "big", local: false } });
await run("meeting-fails", { op: "finish", meeting: meeting({}), fail: "Timed out." });
await run("meeting-missing", { op: "finish" });

rmSync(root, { recursive: true, force: true });
const out = "apps/kesherd/crates/kesher-core/tests/fixtures/journal-summarize.json";
if (existsSync(out) && !process.argv.includes("--write")) throw new Error(`${out} exists; pass --write to record again`);
writeFileSync(out, `${JSON.stringify({ now: NOW, cases }, null, 1)}\n`);
