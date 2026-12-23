/** The identity check of the routes of bytes, events and Godot scenes moved to kesherd (design D6). */
import assert from "node:assert/strict";
import { test } from "node:test";
import { askKesherdBytes, type KesherdPortOptions } from "./kesherd-port.js";

const TOKEN = "test-token-0123456789";

test("bytes and events pass through; anything but a 200 is left to the app", async () => {
  const events: Array<[string, unknown]> = [];
  const answer = (status: number): typeof fetch => async () => new Response("abc", { status, headers: { "content-type": "application/octet-stream", "content-length": "3", "x-kesher-events": encodeURIComponent(JSON.stringify([["saved", { id: "א" }]])) } });
  const options = (status: number): KesherdPortOptions => ({ enabled: true, target: { url: "http://127.0.0.1:1", token: TOKEN }, fetch: answer(status), onEvent: (name, data) => events.push([name, data]) });
  const a = await askKesherdBytes("/api/x", "/data", options(200));
  assert.equal(a!.length, 3);
  assert.equal(Buffer.concat(await a!.body.toArray()).toString(), "abc");
  assert.deepEqual(events, [["saved", { id: "א" }]]);
  assert.equal(await askKesherdBytes("/api/x", "/data", options(503)), undefined);
  assert.equal(await askKesherdBytes("/api/x", "/data", { ...options(200), enabled: false }), undefined);
  assert.equal(events.length, 1);
});
