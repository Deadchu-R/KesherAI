import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanProviderQuotas, cleanWeek, rollWeek, weekOf } from "./provider-quotas.js";

test("rollWeek keeps the day that ended and at most 6 past days", () => {
  assert.deepEqual(rollWeek(undefined, "2026-12-18"), []);
  assert.deepEqual(rollWeek({ date: "2026-12-17", used: 3, tokens: 900 }, "2026-12-18"), [{ date: "2026-12-17", runs: 3, tokens: 900 }]);
  const past = Array.from({ length: 6 }, (_, i) => ({ date: `2026-12-0${i + 1}`, runs: i }));
  const kept = rollWeek({ date: "2026-12-10", used: 1, past }, "2026-12-11");
  assert.equal(kept.length, 6);
  assert.equal(kept.at(-1)?.date, "2026-12-10");
  assert.equal(kept[0]?.date, "2026-12-02");
  // A clock that went back does not add a future day.
  assert.deepEqual(rollWeek({ date: "2026-12-19", used: 2 }, "2026-12-18"), []);
});

test("weekOf puts today last", () => {
  const w = weekOf({ date: "2026-12-18", used: 2, tokens: 50, past: [{ date: "2026-12-17", runs: 1 }] });
  assert.deepEqual(w, [{ date: "2026-12-17", runs: 1 }, { date: "2026-12-18", runs: 2, tokens: 50 }]);
});

test("cleanWeek drops bad days and the cleaner keeps a valid week", () => {
  assert.equal(cleanWeek("x"), undefined);
  assert.deepEqual(cleanWeek([{ date: "bad", runs: 1 }, { date: "2026-12-18", runs: 2, tokens: -5 }, null]), [{ date: "2026-12-18", runs: 2 }]);
  const [q] = cleanProviderQuotas([{ id: "claude", kind: "claude", group: "tasks", name: "Claude", state: "ok", bars: [], week: [{ date: "2026-12-17", runs: 1, tokens: 10 }, { date: "2026-12-18", runs: 0 }] }]);
  assert.deepEqual(q?.week, [{ date: "2026-12-17", runs: 1, tokens: 10 }, { date: "2026-12-18", runs: 0 }]);
});
