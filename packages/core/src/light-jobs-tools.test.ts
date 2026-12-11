import assert from "node:assert/strict";
import { test } from "node:test";
import { applyLightChange, lightJobsText, lightJobsTools, lightJobsView } from "./light-jobs-tools.js";

test("light jobs view: all off and 30 an hour by default", () => {
  assert.deepEqual(lightJobsView(undefined, 0), { title: false, tags: false, query: false, perHour: 30, used: 0 });
  assert.deepEqual(lightJobsView({ on: true, query: true, perHour: 60 }, 4, "game"), { title: true, tags: false, query: true, perHour: 60, used: 4, lastSkip: "game" });
});

test("a change takes only booleans and a limit from 1 to 600", () => {
  assert.deepEqual(applyLightChange({ on: true }, { title: false, tags: true, query: "yes", perHour: 60 }), { settings: { on: false, tags: true, perHour: 60 } });
  assert.ok("error" in applyLightChange(undefined, { perHour: 0 }));
  assert.ok("error" in applyLightChange(undefined, { perHour: 2.5 }));
  assert.deepEqual(applyLightChange(undefined, null), { settings: {} });
});

test("light jobs tool: read only, says each switch and opens its card", async () => {
  const tools = lightJobsTools({ view: () => lightJobsView({ tags: true }, 3), now: () => 7 });
  assert.deepEqual(tools.map((t) => [t.spec.name, t.risk]), [["light_jobs_status", "read"]]);
  const out = await tools[0]!.run({}, {} as never);
  assert.deepEqual(out.surface, { kind: "light-jobs", data: { at: 7 } });
  assert.match(out.output, /titles off, chat tags on, knowledge query rewrite off/);
  assert.match(lightJobsText(lightJobsView(undefined, 0)), /never|nothing runs while a game runs/);
});
