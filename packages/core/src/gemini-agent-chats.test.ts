import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { PageRead } from "./travel/site-read.js";
import { agentReports } from "./gemini-agent-chats.js";
import { GEMINI_HOME, GeminiReader } from "./gemini-reader.js";
import { libraryEntry } from "./research-status.js";

const body = (topic: string) => `What each competitor does for ${topic}, and the plan.\n${"More findings about the subject. ".repeat(8)}\nTasks\nS — Build the ${topic} part — How to check it is done: it works.`;

test("agent chats: reports are found by their title line or id line; a preface, the next run's prompt and sidebar titles are not reports", () => {
  const text = [
    "KesherAI agent A",
    "KesherAI#3 Old sidebar chat",
    "You said",
    "Schedule this task: run it every day at 02:00 (Israel time). Open this link: https://hub.example/g/x/A",
    "Gemini said",
    "I opened the link. KESHER-RESEARCH-ID: 12 is next.",
    "KESHER-RESEARCH-ID: 12",
    "## **KesherAI#12 Voice cloning**",
    "KESHER-RESEARCH-ID: 12",
    body("voice"),
    "KesherAI#13 Offline maps",
    body("maps"),
    "You said",
    "Open this link: https://hub.example/g/x/A",
    "Gemini said",
    "idle",
  ].join("\n");
  const r = agentReports(text, new Set(["kesherai#3 old sidebar chat"]));
  assert.deepEqual(r.map((x) => [x.id, x.title]), [[12, "KesherAI#12 Voice cloning"], [13, "KesherAI#13 Offline maps"]]);
  assert.match(r[0]!.report, /^KESHER-RESEARCH-ID: 12\n## \*\*KesherAI#12 Voice cloning\*\*[\s\S]*Build the voice part/);
  assert.doesNotMatch(r[0]!.report, /Offline maps/);
  assert.doesNotMatch(r[1]!.report, /Open this link|idle/, "the next run's prompt ends a report");
  // Only an id line: the title falls back to the id.
  assert.deepEqual(agentReports(`KESHER-RESEARCH-ID: 7\n${body("x")}`).map((x) => x.title), ["KesherAI#7"]);
  assert.deepEqual(agentReports("idle"), []);
});

async function setup() {
  const root = await mkdtemp(join(tmpdir(), "kesher-agentchat-"));
  const proj = join(root, "proj");
  await mkdir(join(proj, "docs"), { recursive: true });
  await writeFile(join(proj, "docs", "WORK_LIST.md"), "# Work list\n");
  const notes: string[] = [];
  const pages: Record<string, PageRead> = {};
  let changed = 0;
  const reader = new GeminiReader({
    file: join(root, "gemini-reader.json"), dataDir: root, pane: () => true,
    read: async (u) => (pages[u] ? { ...pages[u]!, url: u } : undefined), probeDelayMs: 0, loadWaitMs: 0,
    cpuAsk: () => undefined, gpuAsk: () => undefined, agentsChanged: () => void changed++,
    notify: (title) => void notes.push(title), record: async () => undefined, now: () => Date.parse("2026-11-30T12:00:00Z"),
  });
  await reader.configure({ on: true, targetDir: proj });
  pages[GEMINI_HOME] = { url: GEMINI_HOME, title: "Gemini", text: "", elements: ['1: link "KesherAI agent B" → https://gemini.google.com/app/agentb1'] };
  const chat = (text: string) => (pages[`${GEMINI_HOME}/agentb1`] = { url: "", title: "Gemini", text: `KesherAI agent B\n${text}`, elements: [] });
  return { root, proj, reader, notes, chat, changed: () => changed };
}

test("agent chats: the reader saves each report once (source: research agent), marks it done and sends its id in the outbox", async () => {
  const s = await setup();
  try {
    const a = await s.reader.makePrompt({ topic: "voice mode" });
    const b = await s.reader.makePrompt({ topic: "sync engine" });
    await s.reader.configureAgents({ on: true, agents: 2, refill: false });
    await s.reader.leaseEvents([{ event: "leased", agent: "B", id: String(a.id), title: a.title, at: 1, until: Date.parse("2026-11-30T15:00:00Z") }]);
    s.chat(["You said", "Open this link: https://hub.example/g/x/B", "Gemini said", `${a.title}`, `KESHER-RESEARCH-ID: ${a.id}`, body("voice"), "KesherAI#999 Not ours", body("other")].join("\n"));
    const before = s.changed();
    const v = await s.reader.runNow();
    assert.equal(v.results.length, 1, v.lastNote);
    assert.equal(v.requests[String(a.id)]!.status, "done");
    assert.notEqual(v.requests[String(b.id)]!.status, "done");
    assert.equal(v.seen.find((x) => x.id === "agentb1")?.why, "research agent chat");
    const files = await readdir(join(s.proj, "docs", "research"));
    assert.equal(files.length, 1);
    const text = await readFile(join(s.proj, "docs", "research", files[0]!), "utf8");
    assert.equal(libraryEntry(files[0]!.slice(0, -3), text).source, "reader-agent");
    // The lease is closed here and the hub is told through the outbox; the slot shows the report.
    const q = await s.reader.agentQueue();
    assert.deepEqual(q.queue.map((x) => x.id), [b.id]);
    assert.equal(q.slots[1]!.state, "idle");
    assert.ok(q.slots[1]!.lastSubmitAt);
    assert.ok(s.notes.includes("Research agent B finished"));
    assert.ok(s.changed() > before, "the outbox is published again");
    const ob = await s.reader.researchOutbox();
    assert.deepEqual(ob.done, [String(a.id)]);
    assert.deepEqual(ob.items.map((i) => i.id), [String(b.id)]);
    // The next run reads the same chat: nothing is saved again.
    await s.reader.runNow();
    assert.equal((await readdir(join(s.proj, "docs", "research"))).length, 1);
  } finally {
    await rm(s.root, { recursive: true, force: true });
  }
});

test("agent chats: the scheduled action opens the agent's pull address once the connector's address is known", async () => {
  const s = await setup();
  try {
    let v = await s.reader.agentQueue();
    assert.equal(v.addressKnown, false);
    assert.equal(v.prompts[0]!.prompt, undefined);
    assert.match(v.prompts[0]!.manual, /kesher_next_research with agent "A"/);
    await assert.rejects(s.reader.configureAgents({ address: "https://evil.example/other" }), /connector address/);
    const secret = "s".repeat(43);
    v = await s.reader.configureAgents({ address: `https://hub.example/mcp/gemini/${secret}` });
    assert.equal(v.addressKnown, true);
    assert.match(v.prompts[1]!.prompt!, new RegExp(`Title each chat exactly: KesherAI agent B\\. Open this link: https://hub\\.example/g/${secret}/B \\. .*write the WHOLE report here in this chat.*If the link says idle, reply only "idle"\\. Then do it again up to 3 times`));
    await s.reader.connectorAddress(undefined);
    assert.equal((await s.reader.agentQueue()).addressKnown, false, "revoke forgets it");
  } finally {
    await rm(s.root, { recursive: true, force: true });
  }
});
