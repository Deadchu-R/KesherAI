import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { agentSlots, applyLeaseEvents, buildOutbox, cleanQueue, itemState, queueAct, queueOrder, QUEUE_DEFAULTS, type QueueSaved } from "./research-queue.js";
import { GeminiReader } from "./gemini-reader.js";

const H = 3_600_000;
const w = (id: number) => ({ id, title: `KesherAI#${id} t${id}`, prompt: `KesherAI#${id} t${id}\n\nResearch topic: t${id}` });
const q = (over: Partial<QueueSaved> = {}): QueueSaved => ({ ...cleanQueue(QUEUE_DEFAULTS), on: true, ...over });

test("queue order: the owner's order first, the rest oldest first; removed and submitted left out; moves", () => {
  const s = q({ order: [5, 3], removed: [2], submitted: [4] });
  assert.deepEqual(queueOrder(s, [w(1), w(2), w(3), w(4), w(5), w(6)]).map((x) => x.id), [5, 3, 1, 6]);
  const ids = [5, 3, 1, 6];
  assert.deepEqual(queueAct(s, ids, 6, "top").order, [6, 5, 3, 1]);
  assert.deepEqual(queueAct(s, ids, 3, "up").order, [3, 5, 1, 6]);
  assert.deepEqual(queueAct(s, ids, 3, "down").order, [5, 1, 3, 6]);
  assert.deepEqual(queueAct(s, ids, 1, "pause").paused, [1]);
  const removed = queueAct(queueAct(s, ids, 1, "pause"), ids, 1, "remove");
  assert.deepEqual([removed.removed, removed.paused], [[2, 1], []]);
  assert.deepEqual(queueAct(removed, ids, 2, "restore").removed, [1]);
});

test("outbox: unpaused items in order, at most 10, private text held back, empty when off", () => {
  const items = Array.from({ length: 14 }, (_, i) => w(i + 1));
  items[1] = { ...items[1]!, prompt: "mail me at someone@example.com" };
  const r = buildOutbox(q({ paused: [1] }), items, "END", (t) => t.includes("@example.com"), "rev1", 9);
  assert.deepEqual(r.held, [2]);
  assert.deepEqual(r.outbox.items.map((i) => i.id), ["3", "4", "5", "6", "7", "8", "9", "10", "11", "12"]);
  assert.equal(r.outbox.ending, "END");
  assert.deepEqual(buildOutbox(q({ on: false }), items, "END", () => false, "r", 1).outbox.items, []);
  assert.deepEqual(buildOutbox(q(), items, "secret@example.com", (t) => t.includes("@example.com"), "r", 1).outbox.items, [], "a private ending publishes nothing");
});

test("lease events: slots show who works on what; done leaves the queue and tells; empty is told once", () => {
  const waiting = [w(1), w(2)];
  const left = (s: QueueSaved) => queueOrder(s, waiting).filter((x) => !s.leases[String(x.id)]).length;
  let s = q({ agents: 2 });
  let r = applyLeaseEvents(s, [{ event: "leased", agent: "A", id: "1", title: "KesherAI#1 t1", at: 10, until: 10 + 3 * H }], left);
  s = r.queue;
  assert.deepEqual(r.notes, []);
  assert.deepEqual(agentSlots(s, 20).map((x) => [x.agent, x.state, x.title]), [["A", "working", "KesherAI#1 t1"], ["B", "idle", undefined]]);
  assert.equal(itemState(s, 1, [], 20), "working");
  assert.equal(agentSlots(s, 10 + 4 * H)[0]!.state, "idle", "an expired lease is idle");
  r = applyLeaseEvents(s, [{ event: "done", agent: "A", id: "1", title: "KesherAI#1 t1", at: 30 }, { event: "leased", agent: "B", id: "2", title: "KesherAI#2 t2", at: 31, until: 31 + H }], left);
  s = r.queue;
  assert.deepEqual(s.submitted, [1]);
  assert.equal(s.log.A?.lastSubmitAt, 30);
  assert.deepEqual(r.notes.map((n) => n.title), ["Research agent A finished"]);
  r = applyLeaseEvents(s, [{ event: "idle", agent: "A", at: 40 }], left);
  assert.deepEqual(r.notes.map((n) => n.title), ["Research queue is empty"]);
  assert.deepEqual(applyLeaseEvents(r.queue, [{ event: "idle", agent: "A", at: 41 }], left).notes, [], "told once");
});

test("the reader keeps the queue: actions, the outbox (privacy-scanned), lease events and notes", async () => {
  const root = await mkdtemp(join(tmpdir(), "kesher-rq-"));
  const notes: string[] = [];
  let changed = 0;
  let now = 1_000;
  const reader = new GeminiReader({ file: join(root, "gemini-reader.json"), dataDir: root, pane: () => false, read: async () => undefined, cpuAsk: () => undefined, gpuAsk: () => undefined, notify: (t) => void notes.push(t), record: async () => undefined, agentsChanged: () => void changed++, now: () => now });
  try {
    const a = await reader.makePrompt({ topic: "Voice cloning" });
    const b = await reader.makePrompt({ topic: "Mail dana.levi@gmail.com about maps" });
    const c = await reader.makePrompt({ topic: "Offline maps" });
    assert.equal(changed, 3);
    let v = await reader.agentQueue();
    assert.equal(v.on, false);
    assert.deepEqual(v.queue.map((x) => [x.id, x.state]), [[a.id, "waiting"], [b.id, "held"], [c.id, "waiting"]]);
    assert.equal(v.prompts.length, 4);
    assert.match(v.prompts[0]!.manual, /KesherAI agent A/);
    assert.deepEqual((await reader.researchOutbox()).items, [], "off: nothing is published");
    v = await reader.configureAgents({ on: true, agents: 2, leaseHours: 5, refill: false });
    assert.deepEqual([v.agents, v.leaseHours, v.slots.length], [2, 5, 2]);
    v = await reader.queueAction(c.id, "top");
    assert.deepEqual(v.queue.map((x) => x.id), [c.id, a.id, b.id]);
    const ob = await reader.researchOutbox();
    assert.deepEqual(ob.items.map((i) => i.id), [String(c.id), String(a.id)], "the private prompt is held back");
    assert.match(ob.ending, /^Output rule: /);
    assert.equal(ob.leaseHours, 5);
    await reader.leaseEvents([{ event: "leased", agent: "A", id: String(c.id), title: c.title, at: now, until: now + 5 * H }]);
    v = await reader.agentQueue();
    assert.equal(v.slots[0]!.state, "working");
    assert.equal(v.queue[0]!.agent, "A");
    await reader.leaseEvents([{ event: "done", agent: "A", id: String(c.id), title: c.title, at: now + 1 }]);
    v = await reader.agentQueue();
    assert.deepEqual(v.queue.map((x) => x.id), [a.id, b.id]);
    assert.ok(notes.includes("Research agent A finished"));
    await assert.rejects(reader.queueAction(a.id, "explode"), /action must be/);
    now += 1;
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("queueOrder: by category (0a first, future last), oldest first inside one; the owner's own moves stay first", () => {
  const items = [
    { id: 1, category: "editors" as const },
    { id: 2, category: "0b" as const },
    { id: 3, category: "0b" as const },
    { id: 4, category: "future" as const },
    { id: 5 },
    { id: 6, category: "0a" as const },
  ];
  assert.deepEqual(queueOrder(cleanQueue(QUEUE_DEFAULTS), items).map((x) => x.id), [6, 2, 3, 1, 4, 5]);
  const moved = { ...cleanQueue(QUEUE_DEFAULTS), order: [4] };
  assert.deepEqual(queueOrder(moved, items).map((x) => x.id), [4, 6, 2, 3, 1, 5]);
});
