import assert from "node:assert/strict";
import test from "node:test";
import { applyProposal, LeadMorning, type MorningActors } from "./lead-morning.js";

const NOW = new Date(2026, 11, 5, 9, 0).getTime();
const DAY = 86_400_000;

function setup(over: { on?: boolean; fail?: boolean } = {}) {
  const calls: string[] = [];
  let clock = NOW;
  const actors: MorningActors = {
    setPriority: async (id, p) => void calls.push(`prio:${id}:${p}`),
    skip: async (id) => {
      if (over.fail) throw new Error("It has already ended.");
      calls.push(`skip:${id}`);
    },
    forClaude: (k, t) => void calls.push(`claude:${k}:${t.slice(0, 12)}`),
  };
  const notes: number[] = [];
  const m = new LeadMorning({
    settings: () => ({ on: over.on ?? true, time: "08:00" }),
    tasks: async () => [
      { id: "a", title: "Add the morning pass to the lead chat", status: "waiting", runBy: "local", addedAt: NOW - 3 * DAY },
      { id: "b", title: "Add the morning pass to lead chat", status: "waiting", runBy: "local", addedAt: NOW - DAY },
      { id: "big", title: "Something big and long", status: "waiting", runBy: "local", size: "L" },
    ],
    actors,
    notify: (n) => void notes.push(n),
    now: () => clock,
  });
  return { m, calls, notes, advance: (ms: number) => void (clock += ms) };
}

test("the pass runs once a day when on, proposes only and notifies", async () => {
  const { m, calls, notes } = setup();
  await m.tick();
  assert.deepEqual(m.list().map((p) => p.id), ["close:b:dup:a", "split:big"]);
  assert.deepEqual(notes, [2]);
  assert.deepEqual(calls, []);
  await m.tick();
  assert.deepEqual(notes, [2]);
});

test("off: nothing runs", async () => {
  const { m } = setup({ on: false });
  await m.tick();
  assert.deepEqual(m.list(), []);
});

test("approve acts, reject and approve are remembered so the next pass does not ask again", async () => {
  const { m, calls, advance } = setup();
  await m.run();
  assert.equal(await m.decide("close:b:dup:a", "approve"), true);
  assert.equal(await m.decide("split:big", "reject"), true);
  assert.deepEqual(calls, ["skip:b"]);
  assert.equal(await m.decide("split:big", "reject"), false);
  advance(DAY);
  await m.run();
  assert.deepEqual(m.list(), []);
  assert.equal(m.memorySize(), 2);
});

test("later hides the card, and it comes back the next day", async () => {
  const { m, advance } = setup();
  await m.run();
  await m.decide("split:big", "later");
  assert.deepEqual(m.list().map((p) => p.id), ["close:b:dup:a"]);
  advance(DAY);
  assert.ok(m.list().some((p) => p.id === "split:big"));
});

test("a refused approval keeps the proposal and remembers nothing", async () => {
  const { m } = setup({ fail: true });
  await m.run();
  await assert.rejects(() => m.decide("close:b:dup:a", "approve"), /already ended/);
  assert.ok(m.list().some((p) => p.id === "close:b:dup:a"));
  assert.equal(m.memorySize(), 0);
});

test("a split approval goes to the Claude channel, a reorder sets the priority", async () => {
  const calls: string[] = [];
  const a: MorningActors = { setPriority: async (id, p) => void calls.push(`${id}:${p}`), skip: async () => undefined, forClaude: (k) => void calls.push(k) };
  const base = { at: NOW, reason: { he: "", en: "" } };
  await applyProposal({ ...base, id: "x", kind: "split", action: { type: "split", id: "t" }, task: { id: "t", title: "T" } }, a);
  await applyProposal({ ...base, id: "y", kind: "reorder", action: { type: "priority", id: "t", to: "normal" }, task: { id: "t", title: "T" } }, a);
  assert.deepEqual(calls, ["decision", "t:normal"]);
});
