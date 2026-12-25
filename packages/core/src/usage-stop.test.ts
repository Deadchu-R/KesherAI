import { test } from "node:test";
import assert from "node:assert/strict";
import { parseConnectorQuery, usageStopQuery } from "@kesher/shared";
import { ConnectorDesk } from "./hub-connector.js";
import { ToolExposure } from "./tool-exposure.js";
import { usageStop, type UsageStop } from "./usage-stop.js";

function setup() {
  const saved: UsageStop = { fiveHourMax: 80, weekMax: 85 };
  const told: string[] = [];
  const cards = new ToolExposure({ catalog: () => [], switches: () => ({}), allowed: () => true });
  const run = usageStop({ current: () => saved, save: async (c) => void Object.assign(saved, c), cards: () => cards, notify: (t) => void told.push(t) });
  return { saved, told, cards, run, desk: new ConnectorDesk({ usageStop: run }) };
}

test("usage stop: a raise waits for the owner's card; nothing changes until the yes, which grants no more", async () => {
  const { saved, told, cards, desk } = setup();
  const a = await desk.answer({ queryId: "q1", op: "usage-stop", fiveHourMax: 100 }, true);
  assert.match(a.text!, /waits for the owner's yes/);
  await desk.answer({ queryId: "q2", op: "usage-stop", fiveHourMax: 100 }, true);
  const [card, more] = cards.status().pending;
  assert.equal(more, undefined, "a repeated call makes no second card");
  assert.match(card!.preview!, /After: 5-hour 100%, weekly 85%/);
  assert.equal(told.length, 2);
  assert.equal(saved.fiveHourMax, 80);
  cards.decide(card!.jobId, "allow", 60);
  await new Promise((r) => setImmediate(r));
  assert.equal(saved.fiveHourMax, 100);
  saved.fiveHourMax = 80;
  await desk.answer({ queryId: "q3", op: "usage-stop", fiveHourMax: 100 }, true);
  assert.equal(cards.status().pending.length, 1, "asks again");
  assert.equal(saved.fiveHourMax, 80);
});

test("usage stop: lowering applies at once and withdraws a waiting raise; a mixed change waits whole", async () => {
  const { saved, cards, run } = setup();
  await run({ fiveHourMax: 70, weekMax: 100 });
  assert.deepEqual(saved, { fiveHourMax: 80, weekMax: 85 });
  assert.match((await run({ weekMax: 60 })).text, /weekly 60%/);
  assert.equal(saved.weekMax, 60);
  assert.equal(cards.status().pending.length, 0);
});

test("usage stop: refused while the connector is off; percents outside 10-100 never pass", async () => {
  const { saved, desk } = setup();
  assert.equal((await desk.answer({ queryId: "q1", op: "usage-stop", weekMax: 20 }, false)).ok, false);
  assert.equal(saved.weekMax, 85);
  for (const bad of [9, 101, 50.5, "90"]) assert.ok("fault" in usageStopQuery({ weekMax: bad }));
  assert.equal(parseConnectorQuery({ queryId: "q2", op: "usage-stop", weekMax: 101 }), null);
  assert.equal(parseConnectorQuery({ queryId: "q3", op: "usage-stop", weekMax: 100 })?.weekMax, 100);
});
