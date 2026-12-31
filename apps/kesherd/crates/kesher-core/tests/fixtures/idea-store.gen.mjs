// Writes idea-store.json by running the TypeScript `Ideas` on made-up sessions. Run from the root:
// node --conditions=source --import tsx apps/kesherd/crates/kesher-core/tests/fixtures/idea-store.gen.mjs
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Ideas } from "../../../../../../packages/core/src/ideas.ts";
import { IdeaAudio } from "../../../../../../packages/core/src/ideas-audio.ts";

const root = mkdtempSync(join(tmpdir(), "idea-store-"));
const NOW = 1_900_000_000_000;
Date.now = () => NOW;
const cases = [];
const session = (id, status, more = {}) => ({ id, t: 5, seconds: 3, status, ideas: [{ id: "i", title: "רעיון \u2028 \"x\"" }], ...more });
const run = async (name, { files = {}, audio = {}, policy, live = {}, op, id, value }) => {
  const dir = join(root, name, "ideas");
  const store = join(root, name, "audio");
  mkdirSync(dir, { recursive: true });
  mkdirSync(store, { recursive: true });
  for (const [n, text] of Object.entries(files)) writeFileSync(join(dir, n), text);
  for (const [n, [bytes, ms]] of Object.entries(audio)) {
    writeFileSync(join(store, n), "x".repeat(bytes));
    utimesSync(join(store, n), ms / 1000, ms / 1000);
  }
  const ideas = new Ideas(dir, { audio: new IdeaAudio(store, () => NOW), ...(policy ? { audioPolicy: () => policy } : {}) });
  for (const [k, v] of Object.entries(live)) ideas.live.set(k, v);
  let result, error;
  try {
    result = await (op === "save" ? ideas.save(value) : op === "cleanupAudio" ? ideas.cleanupAudio() : ideas[op](id));
  } catch (e) {
    // A file that is not JSON: the parser's own text is not part of the contract.
    error = { status: e.statusCode ?? null, message: e instanceof SyntaxError ? `Unreadable session file: ${id}` : e.message };
  }
  const left = (d) => Object.fromEntries(readdirSync(d).sort().map((n) => [n, readFileSync(join(d, n), "utf8")]));
  cases.push({ name, files, audio, policy, live, op, id, value, result: result === undefined ? null : JSON.stringify(result), error, after: left(dir), kept: readdirSync(store).sort() });
};

const json = (s) => JSON.stringify(s);
const days = { mode: "days", days: 7, capBytes: 1000 };
const one = { "a.json": json(session("a", "done")) };
const busy = { "a.json": json(session("a", "transcribing", { progress: { old: 1 } })) };
const progress = { a: { startedAt: 1, stage: "transcribing", stageAt: 2 } };
await run("get-plain", { files: one, op: "get", id: "a" });
await run("get-recording", { files: one, audio: { "a.m4a": [4, NOW - 1000] }, policy: days, op: "get", id: "a" });
await run("get-forever", { files: one, audio: { "a.wav": [2, NOW] }, policy: { ...days, mode: "forever" }, op: "get", id: "a" });
await run("get-live", { files: busy, live: progress, op: "get", id: "a" });
await run("get-live-done", { files: one, live: progress, op: "get", id: "a" });
await run("get-missing", { op: "get", id: "nope" });
await run("get-bad-id", { files: one, op: "get", id: "../a" });
await run("get-hebrew-id", { op: "get", id: "א" });
await run("get-long-id", { op: "get", id: "a".repeat(65) });
await run("get-damaged", { files: { "a.json": "{" }, op: "get", id: "a" });
await run("save-new", { op: "save", value: session("b", "done", { transcript: "שלום 🎈", progress: { stage: "sorting" }, recording: { bytes: 1 }, empty: {}, none: [], n: 1.5 }) });
await run("save-over-damaged-is-not-compared", { op: "save", value: session("c", "sorting") });
await run("save-bad-id", { op: "save", value: session("a b", "done") });
await run("remove", { files: one, audio: { "a.ogg": [1, NOW], "b.ogg": [1, NOW] }, op: "remove", id: "a" });
await run("remove-missing", { audio: { "z.ogg": [1, NOW] }, op: "remove", id: "z" });
await run("remove-bad-id", { files: one, op: "remove", id: "a/b" });
await run("remove-recording", { files: one, audio: { "a.webm": [3, NOW] }, policy: days, op: "removeRecording", id: "a" });
await run("remove-recording-busy", { files: busy, audio: { "a.webm": [3, NOW] }, op: "removeRecording", id: "a" });
await run("remove-recording-missing", { audio: { "q.webm": [3, NOW] }, op: "removeRecording", id: "q" });
const many = { "a.json": "{}", "b.json": "{}", "note.txt": "" };
const recs = { "a.m4a": [5, NOW - 8 * 86_400_000], "b.m4a": [5, NOW - 1000], "live.m4a": [5, NOW], "gone.m4a": [5, NOW] };
await run("cleanup-days", { files: many, audio: recs, policy: days, live: { live: { stage: "transcribing" } }, op: "cleanupAudio" });
await run("cleanup-cap", { files: many, audio: recs, policy: { ...days, mode: "forever", capBytes: 6 }, op: "cleanupAudio" });
await run("cleanup-off", { files: many, audio: recs, policy: { ...days, mode: "off" }, op: "cleanupAudio" });
await run("cleanup-no-policy", { files: many, audio: recs, op: "cleanupAudio" });

rmSync(root, { recursive: true, force: true });
const out = "apps/kesherd/crates/kesher-core/tests/fixtures/idea-store.json";
if (existsSync(out) && !process.argv.includes("--write")) throw new Error(`${out} exists; pass --write to record again`);
writeFileSync(out, `${JSON.stringify({ now: NOW, cases }, null, 1)}\n`);
