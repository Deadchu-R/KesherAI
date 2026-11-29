import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { PageRead } from "./travel/site-read.js";
import type { AskJson } from "./tool-router.js";
import { GeminiReader, GEMINI_HOME, addToWorkList, buildPrompt, outputRuleFrom, chatKind, cleanSettings, hasPrefix, parseChats, pickAsk, planFileText, scrub, signedOut, topLinks, type ReaderDeps } from "./gemini-reader.js";

const chatLink = (n: number, id: string, title: string) => `${n}: link "${title}" → https://gemini.google.com/app/${id}`;
const home = (...chats: Array<[string, string]>): PageRead => ({ url: GEMINI_HOME, title: "Gemini", text: "", elements: chats.map(([id, t], i) => chatLink(i + 1, id, t)) });
const page = (text: string): PageRead => ({ url: `${GEMINI_HOME}/x`, title: "Gemini", text, elements: [] });
const LONG = "Findings about local-first sync. ".repeat(12) + "See https://example.org/a and https://example.org/b.";

/** A fake model: answers by the schema's top key. */
const fakeAsk = (calls: string[] = []): AskJson => async (system, _user, schema) => {
  calls.push(String(Object.keys((schema as { properties: object }).properties)[0]));
  return "tasks" in (schema as { properties: object }).properties
    ? JSON.stringify({ tasks: [{ title: "Add CRDT sync", size: "M", category: "sync" }, { title: "Add CRDT sync", size: "S", category: "dup" }, { title: "# Write the test", size: "S", category: "tests" }] })
    : JSON.stringify({ items: [{ title: "Sync first", category: "sync", size: "M", why: "Unblocks the phone" }, { title: "Then boards", category: "design", size: "S", why: "Cheap" }] });
};

async function setup(reads: Record<string, PageRead | undefined>, over: Partial<ReaderDeps> = {}) {
  const root = await mkdtemp(join(tmpdir(), "kesher-greader-"));
  const proj = join(root, "proj");
  await mkdir(join(proj, "docs"), { recursive: true });
  await writeFile(join(proj, "docs", "WORK_LIST.md"), "# Work list\n\n## A\n\n- one\n\n## B\n\n- two\n");
  const notes: string[] = [];
  const recorded: Array<{ title: string; summary: string; source?: string }> = [];
  const urls: string[] = [];
  let now = Date.parse("2026-11-29T12:00:00Z");
  const reader = new GeminiReader({
    file: join(root, "gemini-reader.json"), dataDir: root, defaultTarget: () => proj, pane: () => true,
    read: async (u) => (urls.push(u), reads[u]),
    cpuAsk: () => fakeAsk(), gpuAsk: () => undefined,
    notify: (t, b) => void notes.push(`${t}|${b}`), record: async (i) => void recorded.push(i), now: () => now, ...over,
  });
  await reader.configure({ on: true });
  return { root, proj, reader, notes, recorded, urls, tick: (ms: number) => (now += ms) };
}

test("gemini reader: only chats whose title starts with the prefix count (case, spaces and direction marks ignored)", () => {
  assert.ok(hasPrefix("  kesherai   research: Sync", "KesherAI research:"));
  assert.ok(hasPrefix("\u200fKesherAI research: סנכרון", "KesherAI research:"));
  assert.ok(!hasPrefix("My KesherAI research: x", "KesherAI research:"));
  assert.ok(!hasPrefix("anything", ""));
  const chats = parseChats(home(["abc123", "KesherAI research: A"], ["def456", "Dinner ideas"], ["abc123", "KesherAI research: A"]));
  assert.deepEqual(chats.map((c) => c.id), ["abc123", "def456"]);
  assert.equal(chats[0]!.url, `${GEMINI_HOME}/abc123`);
  // A link to another site, or to a non-chat page, is no chat.
  assert.deepEqual(parseChats({ ...home(), elements: ['1: link "x" → https://evil.example/app/abcdef', '2: link "Settings" → https://gemini.google.com/settings'] }), []);
});

test("gemini reader: signed-out detection by address or by a sign-in control with no chats", () => {
  assert.ok(signedOut({ ...home(), url: "https://accounts.google.com/v3/signin" }, []));
  assert.ok(signedOut({ ...home(), elements: ['3: button "Sign in"'] }, []));
  assert.ok(signedOut({ ...home(), elements: ['3: link "התחברות" → https://accounts.google.com/x'] }, []));
  assert.ok(!signedOut({ ...home(["abc123", "t"]), elements: ['1: button "Sign in"', chatLink(2, "abc123", "t")] }, parseChats(home(["abc123", "t"]))));
  assert.ok(!signedOut(home(), []));
});

test("gemini reader: a run saves the file, the log entry, the tasks, the inbox item and the notice; last-read bookkeeping skips unchanged chats", async () => {
  const s = await setup({ [GEMINI_HOME]: home(["abc123", "KesherAI research: Local sync"], ["zzz999", "Other chat"]), [`${GEMINI_HOME}/abc123`]: page(LONG) });
  try {
    const v = await s.reader.runNow();
    assert.equal(v.status, "signed-in");
    const file = join(s.proj, "docs", "research", "gemini-2026-11-29-local-sync.md");
    assert.match(await readFile(file, "utf8"), /^# Local sync\n\nSource: Gemini scheduled action/);
    assert.match(await readFile(join(s.proj, "docs", "RESEARCH_LOG.md"), "utf8"), /Gemini scheduled research: Local sync[\s\S]*https:\/\/example\.org\/a[\s\S]*Tasks made from it: 2/);
    const list = await readFile(join(s.proj, "docs", "WORK_LIST.md"), "utf8");
    assert.match(list, /## B\n\n- two\n\n## From Gemini research\n\n- ⬜ M: Add CRDT sync \(sync; Gemini research 2026-11-29, docs\/research\/gemini-2026-11-29-local-sync\.md\)\n- ⬜ S: Write the test/);
    assert.equal(list.match(/Add CRDT sync/g)?.length, 1, "the repeated title is dropped");
    assert.equal(s.recorded.length, 1);
    assert.equal(s.recorded[0]!.source, "docs/research/gemini-2026-11-29-local-sync.md");
    assert.equal(s.notes.length, 1);
    assert.ok(!s.urls.includes(`${GEMINI_HOME}/zzz999`), "a chat without the prefix is never opened");
    // Same text again: read, but nothing saved twice.
    await s.reader.runNow();
    assert.equal(s.recorded.length, 1);
    assert.equal(v.results.length, 1);
  } finally {
    await rm(s.root, { recursive: true, force: true });
  }
});

test("gemini reader: a changed chat is saved again; a chat still being written is not", async () => {
  const reads: Record<string, PageRead | undefined> = { [GEMINI_HOME]: home(["abc123", "KesherAI research: Local sync"]), [`${GEMINI_HOME}/abc123`]: page("Researching…") };
  const s = await setup(reads);
  try {
    await s.reader.runNow();
    assert.equal(s.recorded.length, 0);
    reads[`${GEMINI_HOME}/abc123`] = page(LONG);
    await s.reader.runNow();
    assert.equal(s.recorded.length, 1);
    reads[`${GEMINI_HOME}/abc123`] = page(`${LONG} More.`);
    await s.reader.runNow();
    assert.equal(s.recorded.length, 2);
  } finally {
    await rm(s.root, { recursive: true, force: true });
  }
});

test("gemini reader: signed out marks sign-in needed, notifies once and reads no chat", async () => {
  const s = await setup({ [GEMINI_HOME]: { ...home(), elements: ['2: button "Sign in"'] } });
  try {
    assert.equal((await s.reader.runNow()).status, "sign-in-needed");
    assert.equal((await s.reader.runNow()).status, "sign-in-needed");
    assert.equal(s.notes.length, 1);
    assert.equal(s.urls.length, 2);
  } finally {
    await rm(s.root, { recursive: true, force: true });
  }
});

test("gemini reader: with no project folder the files go to the data folder; without a pane nothing is read", async () => {
  const s = await setup({ [GEMINI_HOME]: home(["abc123", "KesherAI research: דוח"]), [`${GEMINI_HOME}/abc123`]: page(LONG) }, { defaultTarget: () => undefined });
  try {
    await s.reader.runNow();
    const dir = join(s.root, "gemini-research");
    const names = (await import("node:fs/promises")).readdir(dir);
    assert.ok((await names).some((n) => /^gemini-2026-11-29-[0-9a-f]{6}\.md$/.test(n)), "a Hebrew-only title is named by a hash");
    assert.match(await readFile(join(dir, "WORK_LIST.md"), "utf8"), /From Gemini research/);
  } finally {
    await rm(s.root, { recursive: true, force: true });
  }
  const off = await setup({}, { pane: () => false });
  try {
    assert.equal((await off.reader.runNow()).status, "unknown");
    assert.equal(off.urls.length, 0);
  } finally {
    await rm(off.root, { recursive: true, force: true });
  }
});

test("gemini reader: no model means only the saved file and log (the fallback)", async () => {
  const s = await setup({ [GEMINI_HOME]: home(["abc123", "KesherAI research: Local sync"]), [`${GEMINI_HOME}/abc123`]: page(LONG) }, { cpuAsk: () => undefined });
  try {
    await s.reader.runNow();
    assert.match(await readFile(join(s.proj, "docs", "research", "gemini-2026-11-29-local-sync.md"), "utf8"), /Local sync/);
    assert.ok(!(await readFile(join(s.proj, "docs", "WORK_LIST.md"), "utf8")).includes("From Gemini research"));
    assert.equal(s.recorded.length, 1);
  } finally {
    await rm(s.root, { recursive: true, force: true });
  }
});

test("gemini reader: a plan chat writes PLAN_SUGGESTIONS.md with the CPU model and leaves WORK_LIST.md alone", async () => {
  const calls: string[] = [];
  const reads = { [GEMINI_HOME]: home(["pln111", "KesherAI plan: next tasks"], ["abc123", "KesherAI research: Local sync"]), [`${GEMINI_HOME}/pln111`]: page(`1. Sync\n2. Boards\n${LONG}`), [`${GEMINI_HOME}/abc123`]: page(LONG) };
  const s = await setup(reads, { cpuAsk: () => fakeAsk(calls), gpuAsk: () => { throw new Error("the GPU model must not be used while the pool is on"); } });
  try {
    const before = await readFile(join(s.proj, "docs", "WORK_LIST.md"), "utf8");
    const v = await s.reader.runNow();
    const plan = await readFile(join(s.proj, "docs", "PLAN_SUGGESTIONS.md"), "utf8");
    assert.match(plan, /^# Plan suggestions \(from Gemini\)\n\nSuggestion only/);
    assert.match(plan, /- Date: 2026-11-29\n- Source chat: KesherAI plan: next tasks\n- List made by: the CPU pool's model/);
    assert.match(plan, /1\. \[sync · M\] Sync first — Unblocks the phone\n2\. \[design · S\] Then boards — Cheap/);
    assert.equal(v.plan?.model, "cpu");
    assert.equal(s.recorded.length, 1, "the plan chat is not a research item");
    const after = await readFile(join(s.proj, "docs", "WORK_LIST.md"), "utf8");
    assert.ok(after.startsWith(before.trimEnd()), "existing work list lines keep their order");
    assert.ok(!after.includes("Sync first"));
  } finally {
    await rm(s.root, { recursive: true, force: true });
  }
});

test("gemini reader: plan chats off, or a plan prefix that is also the research prefix, are not read as plans", async () => {
  const reads = { [GEMINI_HOME]: home(["pln111", "KesherAI plan: x"]), [`${GEMINI_HOME}/pln111`]: page(LONG) };
  const s = await setup(reads);
  try {
    await s.reader.configure({ planOn: false });
    await s.reader.runNow();
    assert.ok(!s.urls.includes(`${GEMINI_HOME}/pln111`));
    await s.reader.configure({ planOn: true, planPrefix: "KesherAI research:" });
    await s.reader.runNow();
    assert.ok(!s.urls.includes(`${GEMINI_HOME}/pln111`));
  } finally {
    await rm(s.root, { recursive: true, force: true });
  }
});

test("gemini reader: the CPU model is preferred, the GPU model is the fallback and the file says which", () => {
  const cpu = fakeAsk();
  const gpu = fakeAsk();
  assert.deepEqual(pickAsk(() => cpu, () => { throw new Error("not asked"); }), { ask: cpu, model: "cpu" });
  assert.deepEqual(pickAsk(() => undefined, () => gpu), { ask: gpu, model: "gpu" });
  assert.equal(pickAsk(() => undefined, () => undefined), undefined);
  assert.match(planFileText({ date: "2026-11-29", title: "t", model: "gpu", items: [] }), /GPU chat model \(the CPU pool was off\)[\s\S]*could not read a list/);
});

test("gemini reader: work list insert keeps other sections, settings are checked, text is scrubbed", () => {
  const list = "# W\n\n## From Gemini research\n\n- old\n\n## Later\n\n- x\n";
  assert.equal(addToWorkList(list, ["- new"]), "# W\n\n## From Gemini research\n\n- old\n- new\n\n## Later\n\n- x\n");
  assert.equal(addToWorkList("# W\n", []), "# W\n");
  const c = cleanSettings({ intervalHours: 99, prefix: "  ", targetDir: "../x", on: "yes", planPrefix: "P:" });
  assert.deepEqual([c.intervalHours, c.prefix, c.targetDir, c.on, c.planPrefix], [24, "KesherAI research:", "", false, "P:"]);
  assert.equal(cleanSettings({ targetDir: "/srv/proj" }).targetDir, "/srv/proj");
  assert.equal(scrub("write to me" + "@example.com from /home/someone/x or C:\\Users\\someone\\y"), "write to [email] from ~/x or ~\\y");
  assert.deepEqual(topLinks("a https://x.org/1. b https://x.org/1 c https://y.org/2)"), ["https://x.org/1", "https://y.org/2"]);
});

test("gemini reader: the prompt generator counts up, titles follow the format and the id is kept", async () => {
  const s = await setup({});
  try {
    await writeFile(join(s.proj, "docs", "GEMINI_RESEARCH_PROMPTS.md"), "Always end with a Tasks line.");
    const a = await s.reader.makePrompt({ topic: "How do others sync notes offline?", ref: "Sync" });
    const b = await s.reader.makePrompt({ topic: "x", kind: "plan" });
    assert.deepEqual([a.id, b.id], [1, 2]);
    assert.equal(a.title, "KesherAI#1 How do others sync notes offline?");
    assert.equal(b.title, "KesherAI#2 plan");
    assert.match(a.prompt, /^Research topic: How do others sync notes offline\?\n\nContext: KesherAI is[\s\S]*Output rule: Always end with a Tasks line\.$/);
    assert.match(b.prompt, /docs\/WORK_LIST\.md[\s\S]*category/);
    await assert.rejects(s.reader.makePrompt({ topic: "  " }), /what to research/);
    // The counter is stored: a new reader on the same file goes on from it.
    const again = new GeminiReader({ file: join(s.root, "gemini-reader.json"), dataDir: s.root, defaultTarget: () => s.proj, pane: () => true, read: async () => undefined, cpuAsk: () => undefined, gpuAsk: () => undefined, notify: () => undefined, record: async () => undefined });
    assert.equal((await again.makePrompt({ topic: "next" })).id, 3);
    assert.equal(buildPrompt({ id: 4, kind: "research", topic: "A very long topic about many things that goes on and on forever" }).title, "KesherAI#4 A very long topic about many things…");
  } finally {
    await rm(s.root, { recursive: true, force: true });
  }
});

test("gemini reader: titles with an id are research or plan; the old prefixes stay as aliases; the rest is not read", () => {
  const set = { prefix: "KesherAI research:", planOn: true, planPrefix: "KesherAI plan:" };
  assert.deepEqual(chatKind("KesherAI#12 sync notes", set), { kind: "research", id: 12 });
  assert.deepEqual(chatKind("kesherai#7", set), { kind: "research", id: 7 });
  assert.deepEqual(chatKind("KesherAI#3 plan", set), { kind: "plan", id: 3 });
  assert.deepEqual(chatKind("KesherAI#3 planning the garden", set), { kind: "research", id: 3 });
  assert.equal(chatKind("KesherAI#3 plan", { ...set, planOn: false }), undefined);
  assert.deepEqual(chatKind("KesherAI research: old", set), { kind: "research" });
  assert.deepEqual(chatKind("KesherAI plan: old", set), { kind: "plan" });
  for (const t of ["KesherAI# nothing", "My KesherAI#5 note", "KesherAI#x", "Dinner"]) assert.equal(chatKind(t, set), undefined, t);
});

test("gemini reader: a result is linked to the id that asked for it, and the request is marked done", async () => {
  const reads: Record<string, PageRead | undefined> = {};
  const s = await setup(reads);
  try {
    const req = await s.reader.makePrompt({ topic: "Local sync", ref: "Sync category" });
    await s.reader.makePrompt({ topic: "Never answered" });
    reads[GEMINI_HOME] = home(["abc123", req.title], ["zzz999", "Dinner"]);
    reads[`${GEMINI_HOME}/abc123`] = page(LONG);
    const v = await s.reader.runNow();
    assert.equal(v.requests["1"]!.status, "done");
    assert.equal(v.requests["2"]!.status, "asked");
    assert.match(v.requests["1"]!.file ?? "", /gemini-2026-11-29-local-sync\.md$/);
    assert.equal(v.results[0]!.reqId, 1);
    assert.match(await readFile(join(s.proj, "docs", "RESEARCH_LOG.md"), "utf8"), /Asked by: KesherAI#1 \(Sync category\)/);
    assert.match(await readFile(join(s.proj, "docs", "WORK_LIST.md"), "utf8"), /Gemini research KesherAI#1 2026-11-29/);
    assert.ok(!s.urls.includes(`${GEMINI_HOME}/zzz999`));
  } finally {
    await rm(s.root, { recursive: true, force: true });
  }
});

test("gemini reader: the output rule is the quoted block under 'Common ending'; a plain file is used whole", () => {
  const file = "# Prompts\n\nCommon ending (paste at the end):\n\n> Context: a local app.\n> Output: 1) a report; 2) tasks.\n\n1. **First prompt**\n   > not this one\n";
  assert.equal(outputRuleFrom(file), "Context: a local app. Output: 1) a report; 2) tasks.");
  assert.equal(outputRuleFrom("Always end with a Tasks line.\n"), "Always end with a Tasks line.");
  assert.equal(outputRuleFrom(""), "");
});
