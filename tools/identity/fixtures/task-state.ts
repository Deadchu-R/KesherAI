/**
 * Golden fixtures of the task engine's state changes (TR3): the queue file today's TaskInbox writes after each user
 * action (its SHA-256, and the whole file after the last one), and what its id, ledger, slug and path functions answer,
 * for apps/kesherd/crates/kesher-core/tests/task_state.rs to replay. It also writes the slug table of
 * apps/kesherd/crates/kesher-core/src/tasks/slug_table.rs from JavaScript's NFKD. Made-up data only.
 */
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { alreadyBuilt, capTasks, rememberClosed } from "../../../packages/core/src/inbox-closed.js";
import { nextTaskId } from "../../../packages/core/src/inbox-ids.js";
import { TaskInbox, type TaskInboxDeps } from "../../../packages/core/src/inbox-runner.js";
import { branchFor, slugOf } from "../../../packages/core/src/task-inbox.js";
import { cleanBuiltNote } from "../../../packages/shared/src/built-note.js";
import { validCodePath } from "../../../packages/shared/src/hub-connector.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });

// ---- the slug table ----

const rows: Array<[number, number, string]> = [];
for (let c = 128; c <= 0x10ffff; c++) {
  if (c >= 0xd800 && c <= 0xdfff) continue;
  const word = String.fromCodePoint(c).toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-");
  // Only what differs from "one dash" needs a row; a title is lowercased before it is looked up.
  if (!/[a-z0-9]/.test(word)) continue;
  const last = rows.at(-1);
  if (last && c === last[0] + last[1] && word.length === 1 && last[2].length === 1 && word.charCodeAt(0) === last[2].charCodeAt(0) + last[1]) last[1]++;
  else rows.push([c, 1, word]);
}
const hex = (n: number) => `0x${n.toString(16)}`;
const lines: string[] = [];
for (let i = 0; i < rows.length; i += 6) lines.push(`    ${rows.slice(i, i + 6).map(([c, n, w]) => `(${hex(c)}, ${n}, "${w}"),`).join(" ")}`);
const table = fileURLToPath(new URL("../../../apps/kesherd/crates/kesher-core/src/tasks/slug_table.rs", import.meta.url));
writeFileSync(table, `//! What \`slugOf\` makes of the characters that JavaScript's NFKD turns into ASCII letters or digits: the first code
//! point of a run, its length and the first one's word (every other character is a dash). Written by
//! tools/identity/fixtures/task-state.ts; do not edit.

pub(super) const SLUG_TABLE: &[(u32, u32, &str)] = &[
${lines.join("\n")}
];
`);

// ---- the pure functions ----

const titles = ["Add a clear button", "Réduire la liste № 2 – ｆｕｌｌ ½", "שלום Kesher 3", "--- ...", "Ünïcödé ǅ ﬁx 𝐀𝐁 ① ²", "a".repeat(40), "abcdefghij klmnopqrst uvwxyzabc def", "İstanbul K Å"];
for (const title of titles) add("slugOf", { title }, slugOf(title));
for (const runBy of ["antigravity", "opencode", "ghostcli", "gemini-code", "claude", "codex", "local", "gemini", "opus"] as const) add("branchFor", { id: "r-20261226-01", title: "Sort the list", runBy }, branchFor({ id: "r-20261226-01", title: "Sort the list" }, runBy));
for (const p of ["apps/**", "a.ts", "/a", "c:/x", "../a", "a/./b", "a//b", ".git/x", "a/.GIT", "a b", "", "x".repeat(121), "@a+b*", "ü"]) add("validCodePath", { p }, validCodePath(p));
for (const note of ["", "  in\napps/a.ts  ", "a\u0000b\u007fc  d", "x".repeat(199) + " yz", "😀".repeat(101)]) add("cleanBuiltNote", { note }, cleanBuiltNote(note));
const at = Date.UTC(2026, 11, 26, 10);
const known = ["r-20261226-07", "o-20261226-100", "r-20261225-90", "c-20261226-x", "rr-20261226-500"];
for (const seq of [undefined, { day: "20261226", n: 3 }, { day: "20261226", n: 200 }, { day: "20261225", n: 50 }]) add("nextTaskId", { seq: seq ?? null, now: at, known }, nextTaskId(seq, at, known));
add("rememberClosed", { ledger: ["a", "b"], ids: ["b", "c", "c", "d"] }, rememberClosed(["a", "b"], ["b", "c", "c", "d"]));
const work = "- ✅ built r-20261226-01\n- ✅ Add a clear button to the list\n- [ ] r-20261226-02 Another long title here";
for (const [id, title] of [["r-20261226-01", "x"], ["r-20261226-02", "Another long title here"], ["r-20261226-03", " add a clear button TO the list "], ["r-20261226-04", "Add a"]]) add("alreadyBuilt", { id, title, work }, alreadyBuilt({ id: id!, title: title! }, work, ["r-20261226-09"]));
const statuses = ["done", "failed", "partial", "waiting", "skipped", "deferred-quota", "running", "declined"];
const day = 86_400_000;
const many = Array.from({ length: 320 }, (_, i) => ({ id: `t${i}`, status: statuses[i % statuses.length]!, ...(i % 7 ? { endedAt: at - (i % 50) * day } : { addedAt: at - (i % 13) * day }) }));
const capped = capTasks(many as never, 300, at);
add("capTasks", { tasks: many, now: at }, capped.dropped.map((t) => t.id));

// ---- the changes ----
// The seed's members are in the order TaskInbox's load puts them, as in any file it saved.

const root = mkdtempSync(join(tmpdir(), "kesher-state-"));
const file = join(root, "task-inbox.json");
let now = at;
const base = { from: "claude", risk: "medium", base: "origin/main", allowedPaths: ["apps/**"], forbiddenPaths: [], check: "", maxMinutes: 60, maxFiles: 5 };
const seeded = (id: string, runBy: string, status: string, extra: object = {}) => ({ id, title: `Task ${id}`, executor: runBy, ...base, goal: "Add a button.", sensitivity: { level: "clean", reasons: [] }, category: "future", addedAt: at, runBy, branch: `x/${id}`, status, updatedAt: at, ...extra });
const failure = { side: "unknown", code: "unknown", hint: { he: "x", en: "y" }, at };
const seed = {
  tasks: [
    seeded("c-1", "antigravity", "waiting", { runAsk: { requestId: "ask1", at, until: at + day, left: 3 } }),
    seeded("c-2", "codex", "failed", { endedAt: at, note: "The checks failed.", checks: [{ name: "pnpm test", ok: false }], failure: undefined }),
    seeded("c-3", "claude", "deferred-quota", { retryAt: at + day, endedAt: at, failure }),
    seeded("c-4", "ghostcli", "deferred-quota", { headSha: "abc", branch: "gcli/c-4-task-c-4-partial", endedAt: at, failure, lastFail: { at, note: "looks sensitive" }, model: "m1", moves: 2, boardState: "open" }),
    seeded("c-5", "opencode", "waiting", { allowedPaths: ["apps/**", "docs/**"], unqueued: true }),
    seeded("c-6", "claude", "waiting", { runAsk: { requestId: "ask6", at, until: at + day, left: 3 } }),
    seeded("c-7", "gemini", "waiting", { kind: "research", unqueued: true, note: "Taken out of the queue; add it again when you want it." }),
    seeded("c-8", "opus", "queued", { title: "Fix the login token", goal: "Change the auth secret check.", sensitivity: { level: "sensitive", reasons: ["word: login token", "word: secret", "word: login", "word: auth"] } }),
  ],
  today: { date: "2026-12-25", used: 4 },
  stepRules: [{ key: "cmd:pnpm test", tier: "always", at }],
  opencode: { date: "2026-12-25", used: 2, modelUntil: { m: at + day } },
  claude: { date: "2026-12-25", used: 2, until: at + day },
  free: { groq: { date: "2026-12-25", used: 3, until: at + day }, other: { date: "2026-12-26", used: 1, until: at - 1 } },
  closedIds: ["r-20261226-02"],
};
const seedText = JSON.stringify(seed);
writeFileSync(file, seedText);

const settings = { enabled: true, paused: true, repo: "", dispatch: { on: false }, allowedPaths: ["apps/**", "docs/**"], forbiddenPaths: [".env*"], dailyCap: 6 };
const deps: TaskInboxDeps = {
  file,
  settings: () => settings,
  git: async () => ({ code: 1, out: "" }),
  run: async () => ({ code: 1, out: "" }),
  startAgent: async () => {
    throw new Error("no agent");
  },
  codex: { check: async () => ({ installed: false }), run: async () => Promise.reject(new Error("no codex")) },
  notify: () => undefined,
  now: () => now,
};
const inbox = new TaskInbox(deps);
/* eslint-disable @typescript-eslint/no-explicit-any */
const inner = inbox as any;

const steps: unknown[] = [];
const sha = () => createHash("sha256").update(readFileSync(file)).digest("hex");
type Args = Record<string, unknown>;
const later = () => (now += 60_000);
const settle = async () => {
  await inner.saving;
  await new Promise((r) => setTimeout(r, 20));
  await inner.saving;
};

/** One action: what it wrote, or why it was refused. */
async function step(op: string, args: Args, act: () => Promise<unknown>, more: (result: any) => Args = () => ({})): Promise<void> {
  later();
  try {
    const result = await act();
    await settle();
    steps.push({ op, now, ...args, ...more(result), sha: sha() });
  } catch (e) {
    await settle();
    steps.push({ op, now, ...args, error: { code: (e as { code?: number; statusCode?: number }).code ?? (e as { statusCode?: number }).statusCode ?? 500, message: (e as Error).message }, sha: sha() });
  }
}

const added = new Set(["sensitivity", "addedAt", "runBy", "branch", "status", "note", "held", "updatedAt", "boardId"]);
const newTask = (input: Args) =>
  step("add", {}, () => inbox.add(input as never), (t) => ({ spec: Object.fromEntries(Object.entries(t).filter(([k]) => !added.has(k))), sensitivity: t.sensitivity, runBy: t.runBy, held: t.held === true, ...(t.runBy === "opencode" ? { note: t.note } : {}) }));

await inner.current();
await step("backfill", {}, () => inner.save());
await newTask({ title: "Réduire la liste № 2", goal: "Sort it by name.", executor: "antigravity" });
await newTask({ title: "Count the list", goal: "Show how many there are.", executor: "codex", priority: "high" });
await newTask({ title: "Held back", goal: "Not yet.", held: true });
await newTask({ title: "Ask Claude", goal: "Add a test.", executor: "claude" });
await newTask({ title: "Ask Opus", goal: "Add a test.", executor: "opus" });
await newTask({ title: "Local one", goal: "Add a test.", executor: "local" });
await newTask({ title: "Relay one", goal: "Add a test.", executor: "ghostcli", size: "S" });
await newTask({ title: "Read about lists", goal: "Research only: what lists do.", executor: "gemini", kind: "research" });
await newTask({ title: "Free code", goal: "Add a test.", executor: "gemini-code", size: "S", risk: "low", acceptance: "It passes." });
await newTask({ title: "Go code", goal: "Add a test.", executor: "opencode" });

const on = (op: string, id: string, args: Args, act: () => Promise<unknown>) => step(op, { id, ...args }, act);
for (const priority of ["high", "normal", "low"] as const) await on("priority", "c-1", { priority }, () => inbox.setPriority("c-1", priority));
await on("priority", "nope", { priority: "low" }, () => inbox.setPriority("nope", "low"));
await on("category", "c-1", { category: "platform" }, () => inbox.setCategory("c-1", "platform"));
const stored = () => JSON.parse(readFileSync(file, "utf8")).tasks.find((t: any) => t.id === "c-1");
await step("category", { id: "c-1", category: "" }, () => inbox.setCategory("c-1", ""), () => ({ guess: stored().category }));
await on("onlyThis", "c-1", { on: true }, () => inbox.setOnlyThis("c-1", true));
await on("onlyThis", "c-1", { on: false }, () => inbox.setOnlyThis("c-1", false));
for (const paths of [["apps/web/**", " apps/web/** ", "docs/a.md"], ["tools/x"], [], ["../x"]]) {
  await step("paths", { id: "c-5", paths }, () => inbox.setAllowedPaths("c-5", paths), (t) => ({ sensitivity: t.sensitivity }));
}
await on("paths", "c-7", { paths: ["apps/x"] }, () => inbox.setAllowedPaths("c-7", ["apps/x"]));
await on("model", "c-2", { model: "gpt-6.3-astra@high" }, () => inbox.setModel("c-2", "gpt-6.3-astra@high"));
await on("model", "c-2", { model: "" }, () => inbox.setModel("c-2", ""));
await on("release", "r-20261226-05", {}, () => inbox.release("r-20261226-05"));
await on("release", "c-1", {}, () => inbox.release("c-1"));
await on("queueAdd", "c-2", {}, () => inbox.queueAdd("c-2", "pc"));
await on("queueAdd", "c-3", {}, () => inbox.queueAdd("c-3", "pc"));
await on("queueAdd", "c-5", {}, () => inbox.queueAdd("c-5", "pc"));
await on("queueAdd", "c-7", {}, () => inbox.queueAdd("c-7", "pc"));
await on("queueAdd", "c-8", {}, () => inbox.queueAdd("c-8", "pc"));
await on("queueRemove", "c-2", {}, () => inbox.queueRemove("c-2"));
await on("queueRemove", "c-4", {}, () => inbox.queueRemove("c-4"));
await on("answerRun", "c-1", { request: "ask1", decision: "deny" }, () => inbox.answerRun("ask1", "deny", "pc"));
await on("answerRun", "c-6", { request: "ask6", decision: "clear" }, () => inbox.answerRun("ask6", "clear", "pc"));
await on("skip", "c-3", {}, () => inbox.skip("c-3"));
await on("skip", "c-3", {}, () => inbox.skip("c-3"));
await on("unskip", "c-3", {}, () => inbox.unskip("c-3"));
await on("unskip", "c-3", {}, () => inbox.unskip("c-3"));
await on("skip", "r-20261226-04", {}, () => inbox.skip("r-20261226-04"));
await on("markBuilt", "r-20261226-06", { note: "  It is in\napps/a.ts. " }, () => inbox.markBuilt("r-20261226-06", "  It is in\napps/a.ts. "));
await on("markBuilt", "r-20261226-07", {}, () => inbox.markBuilt("r-20261226-07"));
await on("markBuilt", "r-20261226-07", {}, () => inbox.markBuilt("r-20261226-07"));
for (const [id, to] of [["c-4", "claude"], ["c-4", "ghostcli"], ["c-8", "ghostcli"], ["c-8", "gemini-code"], ["c-8", "codex"], ["c-8", "local"], ["c-7", "claude"], ["c-7", "opencode"], ["c-5", "gemini"], ["c-5", "codex"], ["c-5", "gemini-code"], ["c-5", "opencode"], ["c-5", "antigravity"], ["c-3", "gemini-code"], ["r-20261226-07", "local"]] as const) {
  await step("reassign", { id, to }, () => inbox.reassign(id, to), (t) => ({ keepsModel: t.model !== undefined, ...(to === "opencode" ? { note: t.note } : {}) }));
}
await on("removeRule", "c-1", { key: "cmd:pnpm test" }, () => inbox.removeStepRule("cmd:pnpm test"));
for (const which of ["today", "claudeToday", "codexToday", "geminiCodeToday", "gcToday", "ocToday", "geminiChatToday"]) {
  await step("count", { which }, async () => {
    inner[which]().used++;
    await inner.save();
  });
}
for (const service of ["groq", "other", "new"]) {
  await step("countFree", { service }, async () => {
    inner.freeDay(service).used++;
    await inner.save();
  });
}
now += day;
await step("count", { which: "claudeToday" }, async () => {
  inner.claudeToday().used++;
  await inner.save();
});

add("changes", { seed: seedText, steps }, readFileSync(file, "utf8"));
rmSync(root, { recursive: true, force: true });
writeGolden("task_state", cases);
console.log(`${dirname(table)}: ${rows.length} slug rows; ${steps.length} steps`);
process.exit(0);
