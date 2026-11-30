import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { PageRead } from "./travel/site-read.js";
import { GEMINI_HOME, GeminiReader } from "./gemini-reader.js";

const report = (topic: string) => `## ${topic} report\nWhat each competitor does for ${topic}: details about ${topic} and the plan for ${topic}.\n${"More findings about the subject. ".repeat(8)}\nS — Build the ${topic} part — How to check it is done: it works.\nM — Test the ${topic} part — How to check it is done: the test passes.`;

async function setup() {
  const root = await mkdtemp(join(tmpdir(), "kesher-mega-"));
  const proj = join(root, "proj");
  await mkdir(join(proj, "docs"), { recursive: true });
  await writeFile(join(proj, "docs", "WORK_LIST.md"), "# Work list\n");
  const notes: Array<{ title: string; body: string; path?: string; research?: boolean }> = [];
  const pages: Record<string, PageRead> = {};
  const reader = new GeminiReader({
    file: join(root, "gemini-reader.json"), dataDir: root, pane: () => true,
    read: async (u) => (pages[u] ? { ...pages[u]!, url: u } : undefined), probeDelayMs: 0, loadWaitMs: 0,
    cpuAsk: () => undefined, gpuAsk: () => undefined,
    notify: (title, body, o) => void notes.push({ title, body, ...o }), record: async () => undefined, now: () => Date.parse("2026-11-30T12:00:00Z"),
  });
  await reader.configure({ on: true, targetDir: proj });
  pages[GEMINI_HOME] = { url: GEMINI_HOME, title: "Gemini", text: "", elements: ['1: link "KesherAI hub" → https://gemini.google.com/app/hub001'] };
  const hub = (text: string) => (pages[`${GEMINI_HOME}/hub001`] = { url: "", title: "Gemini", text: `KesherAI hub\n${text}`, elements: [] });
  return { root, proj, reader, notes, hub };
}

test("standing chat: each prompt (and each batch section) is its own result; a later run reads only the new part", async () => {
  const s = await setup();
  try {
    const a = await s.reader.makePrompt({ topic: "voice mode" });
    const b = await s.reader.makePrompt({ topic: "sync engine" });
    const c = await s.reader.makePrompt({ topic: "image layers" });
    assert.equal(await s.reader.waitingCount(), 3);
    const batch = await s.reader.batch({ ids: [b.id, c.id] });
    assert.deepEqual(batch.ids, [b.id, c.id]);
    assert.equal(await s.reader.waitingCount(), 1, "batched prompts count as sent");
    const batchAnswer = [`## KesherAI research: ${b.title}`, report("sync"), `**KesherAI research: ${c.title}**`, report("layers"), "KesherAI batch end"].join("\n");
    s.hub(["You said", a.title, "Gemini said", report("voice"), "You said", batch.prompt, "Gemini said", batchAnswer].join("\n"));
    const v = await s.reader.runNow();
    assert.equal(v.results.length, 3, v.lastNote);
    assert.deepEqual(Object.values(v.requests).map((r) => r.status), ["done", "done", "done"]);
    const finished = s.notes.filter((n) => n.body.startsWith("Gemini finished"));
    assert.equal(finished.length, 3);
    assert.ok(finished.every((n) => n.research && n.path === "#/task-inbox?research" && n.title.startsWith("🔬 מחקר:")));
    assert.match(finished[0]!.body, /2 tasks added/);
    // Nothing new: nothing saved again.
    await s.reader.runNow();
    assert.equal((await readdir(join(s.proj, "docs", "research"))).length, 3);
    // A new prompt in the same chat: only it is read.
    const d = await s.reader.makePrompt({ topic: "model hub" });
    s.hub(["You said", a.title, "Gemini said", report("voice"), "You said", batch.prompt, "Gemini said", batchAnswer, "You said", d.title, "Gemini said", report("model hub")].join("\n"));
    const v2 = await s.reader.runNow();
    assert.equal((await readdir(join(s.proj, "docs", "research"))).length, 4, v2.lastNote);
    assert.equal(v2.requests[String(d.id)]!.status, "done");
    assert.equal(v2.seen.find((x) => x.id === "hub001")?.why, "standing chat");
  } finally {
    await rm(s.root, { recursive: true, force: true });
  }
});

test("standing chat: a batch without headings and no CPU model waits; 'read from here' skips what is on the page", async () => {
  const s = await setup();
  try {
    const a = await s.reader.makePrompt({ topic: "voice mode" });
    const b = await s.reader.makePrompt({ topic: "sync engine" });
    const batch = await s.reader.batch({ ids: [a.id, b.id], time: "21:00" });
    assert.match(batch.prompt, /^Schedule this task: run it once at 21:00/);
    s.hub(["You said", batch.prompt, "Gemini said", `Voice\n${report("voice")}\nSync\n${report("sync")}`].join("\n"));
    const v = await s.reader.runNow();
    assert.equal(v.results.length, 0);
    assert.equal(Object.values(v.requests).filter((r) => r.status === "done").length, 0, "both stay sent");
    await s.reader.megaReadFromHere("hub001");
    await s.reader.runNow();
    s.hub(["You said", batch.prompt, "Gemini said", `Voice\n${report("voice")}\nSync\n${report("sync")}`, "You said", a.title, "Gemini said", report("voice")].join("\n"));
    const v3 = await s.reader.runNow();
    assert.equal(v3.results.length, 1, "only the part after 'read from here'");
    // Notifications off: nothing more is told.
    const before = s.notes.length;
    await s.reader.configure({ notifyOn: false });
    s.hub(["You said", b.title, "Gemini said", report("sync")].join("\n"));
    await s.reader.runNow();
    assert.equal(s.notes.length, before);
  } finally {
    await rm(s.root, { recursive: true, force: true });
  }
});
