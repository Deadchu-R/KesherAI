/** `GET /api/google/events`: the Home's calendar rows, only when Calendar is already connected. */
import { test } from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import { googleRoutes } from "./routes/google.js";
import type { KesherServices } from "./server.js";

test("events come from the connected calendar; without it nothing is asked, and a failure is an empty list", async () => {
  let connected = false;
  let fail = false;
  const asked: string[] = [];
  const google = {
    has: () => connected,
    base: () => "https://calendar.test",
    api: async (url: string) => {
      asked.push(url);
      if (fail) throw new Error("offline");
      return { items: [{ id: "1", summary: "Standup", htmlLink: "https://e", start: { dateTime: "2026-12-25T09:30:00Z" }, end: { dateTime: "2026-12-25T10:00:00Z" } }, { id: "2", start: { date: "2026-12-26" }, end: { date: "2026-12-27" } }] };
    },
  };
  const app = Fastify();
  await googleRoutes(app, { google } as unknown as KesherServices);
  const get = async () => (await app.inject({ method: "GET", url: "/api/google/events" })).json();
  assert.deepEqual(await get(), { connected: false, events: [] });
  assert.equal(asked.length, 0);
  connected = true;
  assert.deepEqual((await get()).events, [
    { id: "1", title: "Standup", start: "2026-12-25T09:30:00Z", end: "2026-12-25T10:00:00Z", link: "https://e" },
    { id: "2", title: "", start: "2026-12-26", end: "2026-12-27", link: "" },
  ]);
  assert.match(asked[0]!, /calendars\/primary\/events\?.*singleEvents=true/);
  fail = true;
  assert.deepEqual(await get(), { connected: true, events: [], error: "offline" });
  await app.close();
});
