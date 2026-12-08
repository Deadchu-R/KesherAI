import { test } from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import type { KesherServices } from "../services.js";
import { scheduleActiveNow, scheduleRoutes } from "./schedules.js";

const night = { enabled: true, rows: [{ id: "r1", enabled: true, days: [0, 1, 2, 3, 4, 5, 6], from: "23:00", to: "08:00" }] };

async function make() {
  const config = { taskInbox: {} as Record<string, unknown>, notifications: {} as Record<string, unknown>, guard: {} as Record<string, unknown> };
  let saves = 0;
  const app = Fastify();
  await scheduleRoutes(app, { config, saveConfig: async () => void saves++ } as unknown as KesherServices);
  await app.ready();
  return { app, config, saves: () => saves };
}

test("scheduleActiveNow: update hours say 'may install', quiet hours say 'muted'", () => {
  const noon = new Date(2026, 11, 6, 12);
  const three = new Date(2026, 11, 7, 3);
  assert.equal(scheduleActiveNow("updates", undefined, noon), true);
  assert.equal(scheduleActiveNow("updates", night, noon), false);
  assert.equal(scheduleActiveNow("updates", night, three), true);
  assert.equal(scheduleActiveNow("quiet", undefined, three), false);
  assert.equal(scheduleActiveNow("quiet", night, three), true);
});

test("GET with nothing stored: default row, off; unknown names are 404", async () => {
  const { app } = await make();
  for (const use of ["updates", "quiet"]) {
    const r = await app.inject({ url: `/api/schedules/${use}` });
    assert.equal(r.statusCode, 200);
    const j = r.json() as { value: { enabled: boolean; rows: unknown[] }; active: boolean };
    assert.equal(j.value.enabled, false);
    assert.equal(j.value.rows.length, 1);
    assert.equal(j.active, use === "updates");
  }
  assert.equal((await app.inject({ url: "/api/schedules/autonomous" })).statusCode, 404);
  assert.equal((await app.inject({ url: "/api/schedules/nope" })).statusCode, 404);
  await app.close();
});

test("PUT saves each schedule in its own place and merges over what is stored", async () => {
  const { app, config, saves } = await make();
  const put = (use: string, payload: unknown) => app.inject({ method: "PUT", url: `/api/schedules/${use}`, payload: payload as object });
  assert.equal((await put("updates", night)).statusCode, 200);
  assert.deepEqual((config.taskInbox as { updateHours: unknown }).updateHours, night);
  assert.equal(config.notifications.quietHours, undefined);
  assert.equal((await put("quiet", { enabled: true })).statusCode, 200);
  const q = config.notifications.quietHours as { enabled: boolean; rows: unknown[] };
  assert.equal(q.enabled, true);
  assert.equal(q.rows.length, 1); // the default nightly row
  // Only the switch changes: the rows of the first put stay.
  await put("updates", { enabled: false });
  assert.equal((config.taskInbox as { updateHours: { rows: unknown[] } }).updateHours.rows.length, 1);
  assert.equal(saves(), 3);
  await app.close();
});

test("PUT refuses bad input with 400 and saves nothing", async () => {
  const { app, config, saves } = await make();
  const bad = [{ enabled: "yes" }, { rows: [{ days: [9], from: "23:00", to: "08:00" }] }, { rows: [{ days: [1], from: "25:00", to: "08:00" }] }, { rows: "x" }];
  for (const payload of bad) assert.equal((await app.inject({ method: "PUT", url: "/api/schedules/quiet", payload })).statusCode, 400);
  assert.equal((await app.inject({ method: "PUT", url: "/api/schedules/autonomous", payload: night })).statusCode, 404);
  assert.equal(config.notifications.quietHours, undefined);
  assert.equal(saves(), 0);
  await app.close();
});

test("PUT keeps a row's name cleaned and capped, drops an empty one, and refuses a non-text name", async () => {
  const { app, config } = await make();
  const row = (over: object) => ({ id: "r1", enabled: true, days: [1], from: "09:00", to: "17:00", ...over });
  const put = (rows: unknown[]) => app.inject({ method: "PUT", url: "/api/schedules/quiet", payload: { enabled: true, rows } as object });
  assert.equal((await put([row({ label: `  Focus‮ time ${"x".repeat(80)}` }), row({ id: "r2", label: "   " }), row({ id: "r3" })])).statusCode, 200);
  const stored = (config.notifications.quietHours as { rows: Array<{ label?: string }> }).rows;
  assert.equal(stored[0]!.label?.length, 40);
  assert.ok(stored[0]!.label!.startsWith("Focus time x"));
  assert.ok(!("label" in stored[1]!) && !("label" in stored[2]!));
  const bad = await put([row({ label: { a: 1 } })]);
  assert.equal(bad.statusCode, 400);
  // The answer to a GET carries the names back.
  assert.equal(((await app.inject({ url: "/api/schedules/quiet" })).json() as { value: { rows: Array<{ label?: string }> } }).value.rows[0]!.label?.slice(0, 5), "Focus");
  await app.close();
});

test("unload hours save in guard.unloadHours and read back; off by default", async () => {
  const { app, config } = await make();
  assert.equal(((await app.inject({ url: "/api/schedules/unload" })).json() as { value: { enabled: boolean } }).value.enabled, false);
  const r = await app.inject({ method: "PUT", url: "/api/schedules/unload", payload: night as object });
  assert.equal(r.statusCode, 200);
  assert.deepEqual(config.guard.unloadHours, night);
  assert.equal(scheduleActiveNow("unload", night, new Date(2026, 11, 7, 2)), true);
  assert.equal(scheduleActiveNow("unload", undefined, new Date(2026, 11, 7, 2)), false);
  await app.close();
});
