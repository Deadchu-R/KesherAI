import assert from "node:assert/strict";
import { test } from "node:test";
import { normalizeSchedule } from "@kesher/shared";
import { KesherConfigSchema } from "./config.js";

test("debate: off by default, the critic is 'auto' (a loaded model of another family, else the chat's own)", () => {
  const c = KesherConfigSchema.parse({});
  assert.equal(c.debate.on, false);
  assert.equal(c.debate.model, "auto");
});

test("the starter model downloads by itself only after the user sets a size (engines.autoModelGb)", () => {
  assert.equal(KesherConfigSchema.parse({}).engines.autoModelGb, undefined);
  assert.equal(KesherConfigSchema.parse({ engines: { autoModelGb: 8 } }).engines.autoModelGb, 8);
});

test("taskInbox.autonomousHours reads the old one-window shape and the weekly shape", () => {
  const old = KesherConfigSchema.parse({ taskInbox: { autonomousHours: { enabled: true, from: "22:00", to: "07:00" } } });
  assert.deepEqual(normalizeSchedule(old.taskInbox.autonomousHours)?.rows.map((r) => [r.days.length, r.from, r.to]), [[7, "22:00", "07:00"]]);
  const weekly = KesherConfigSchema.parse({ taskInbox: { autonomousHours: { enabled: true, rows: [{ id: "a", days: [1], from: "01:00", to: "02:00" }] } } });
  assert.deepEqual(weekly.taskInbox.autonomousHours?.rows, [{ id: "a", enabled: true, days: [1], from: "01:00", to: "02:00" }]);
  assert.throws(() => KesherConfigSchema.parse({ taskInbox: { autonomousHours: { enabled: true, rows: [{ id: "a", days: [9], from: "01:00", to: "02:00" }] } } }));
  assert.equal(KesherConfigSchema.parse({}).taskInbox.autonomousHours, undefined);
});

test("blockHighRiskPhone: off by default, only true or false", () => {
  assert.equal(KesherConfigSchema.parse({}).blockHighRiskPhone, false);
  assert.equal(KesherConfigSchema.parse({ blockHighRiskPhone: true }).blockHighRiskPhone, true);
  assert.throws(() => KesherConfigSchema.parse({ blockHighRiskPhone: "yes" }));
});

test("autonomy buckets: acting (clicks, typing, forms) asks by default, and an old single Skip switch never turns it on", () => {
  const d = KesherConfigSchema.parse({});
  assert.equal(d.controlSkipAllowed, false);
  assert.equal(d.controlSkipActs, false, "the write/act bucket defaults to asking");
  assert.equal(d.controlStepBudget, 40);
  // A config from before the split had only the one switch: reading stays on, acting stays asked.
  const old = KesherConfigSchema.parse({ controlMode: "skip", controlSkipAllowed: true });
  assert.equal(old.controlSkipAllowed, true);
  assert.equal(old.controlSkipActs, false);
  const off = KesherConfigSchema.parse({ controlMode: "manual", controlSkipAllowed: false });
  assert.equal(off.controlSkipAllowed, false);
  assert.equal(off.controlSkipActs, false);
});

test("the number match for risky approvals is off by default (one press approves); an old stored numberMatch no longer turns it on", () => {
  assert.equal(KesherConfigSchema.parse({}).numberMatchAsk, false);
  assert.equal(KesherConfigSchema.parse({ numberMatch: true } as never).numberMatchAsk, false);
  assert.equal(KesherConfigSchema.parse({ numberMatchAsk: true }).numberMatchAsk, true);
});
