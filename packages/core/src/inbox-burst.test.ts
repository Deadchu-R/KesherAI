import assert from "node:assert/strict";
import { test } from "node:test";
import { waitFor } from "./test-util.js";
import { digestOf, NotifyBurst, type BurstDigest, type BurstEvent } from "./inbox-burst.js";

const ev = (n: number, kind: "ask" | "auto", sent: string[]): BurstEvent => ({ id: `t${n}`, title: `Task number ${n}`, kind, single: () => void sent.push(`single:t${n}`) });

test("burst of 8 tasks: one digest push with the counts and the first two titles", async () => {
  const sent: string[] = [];
  const digests: BurstDigest[] = [];
  const b = new NotifyBurst((d) => void digests.push(d), 20, 1000);
  for (let i = 0; i < 5; i++) b.add(ev(i, "ask", sent));
  for (let i = 5; i < 8; i++) b.add(ev(i, "auto", sent));
  await waitFor(() => digests.length > 0);
  assert.equal(digests.length, 1);
  assert.deepEqual(sent, [], "no per-task push");
  assert.equal(digests[0]!.title, "📥 8 משימות חדשות");
  assert.match(digests[0]!.body, /^5 מחכות ל-Antigravity · 3 אוטומטיות\nTask number 0; Task number 1…$/);
  assert.equal(digests[0]!.path, "#/task-inbox");
  b.stop();
});

test("a single task keeps its own push", async () => {
  const sent: string[] = [];
  const digests: BurstDigest[] = [];
  const b = new NotifyBurst((d) => void digests.push(d), 20, 1000);
  b.add(ev(1, "ask", sent));
  await waitFor(() => sent.length > 0);
  assert.deepEqual(sent, ["single:t1"]);
  assert.equal(digests.length, 0);
  b.stop();
});

test("a task raising two events counts once", () => {
  const sent: string[] = [];
  const b = new NotifyBurst(() => assert.fail("not a digest"), 1000, 1000);
  b.add(ev(1, "auto", sent));
  b.add(ev(1, "ask", sent));
  b.flush();
  assert.deepEqual(sent, ["single:t1"]);
});

test("at most one push per gap: later events roll into the next digest", () => {
  let clock = 0;
  const sent: string[] = [];
  const digests: BurstDigest[] = [];
  const timers: number[] = [];
  const real = globalThis.setTimeout;
  // Capture the delay the burst asks for, so the 15-minute gap is checked without waiting.
  (globalThis as { setTimeout: unknown }).setTimeout = ((fn: () => void, ms: number) => { timers.push(ms); return real(() => undefined, 0); }) as typeof setTimeout;
  try {
    const b = new NotifyBurst((d) => void digests.push(d), 90_000, 900_000, () => clock);
    b.add(ev(1, "auto", sent));
    b.add(ev(2, "auto", sent));
    assert.equal(timers[0], 90_000, "first burst: the 90 s window");
    b.flush();
    assert.equal(digests.length, 1);
    clock = 200_000;
    b.add(ev(3, "auto", sent));
    b.add(ev(4, "ask", sent));
    assert.equal(timers[1], 900_000 - 200_000, "second burst waits for the 15-minute gap");
    b.flush();
    assert.equal(digests.length, 2);
    assert.equal(digestOf([ev(5, "ask", sent), ev(6, "ask", sent)]).body.startsWith("2 מחכות ל-Antigravity\n"), true);
  } finally {
    globalThis.setTimeout = real;
  }
});

test("window 0 sends every event at once", () => {
  const sent: string[] = [];
  const b = new NotifyBurst(() => assert.fail("no digest"), 0, 1000);
  b.add(ev(1, "auto", sent));
  b.add(ev(2, "auto", sent));
  assert.deepEqual(sent, ["single:t1", "single:t2"]);
});
