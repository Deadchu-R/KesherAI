import { test } from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import { SceneRooms } from "../scene-rooms.js";
import { roomRoutes } from "./rooms.js";

test("two tabs co-edit one scene: last writer wins per property, a drag locks the object for the other tab", async () => {
  const app = Fastify();
  const rooms = new SceneRooms();
  await roomRoutes(app, rooms);
  const room = "godot|/nowhere/game|res://a.tscn";
  const post = async (url: string, payload: Record<string, unknown>) => {
    const r = await app.inject({ method: "POST", url, payload: { room, ...payload } });
    return { code: r.statusCode, body: r.json() as Record<string, unknown> };
  };
  try {
    // An edit before the tab's first beat is refused: only those in the scene write.
    assert.equal((await post("/api/rooms/edit", { tab: "a", ops: [] })).code, 409);
    await post("/api/rooms/beat", { tab: "a" });
    await post("/api/rooms/beat", { tab: "b" });
    const drag = await post("/api/rooms/edit", { tab: "a", drag: true, ops: [{ object: "Crate", property: "position", value: [1, 0, 0] }] });
    assert.equal(drag.code, 200);
    assert.equal((drag.body.accepted as unknown[]).length, 1);
    // Tab b sees the chip and the write; its own write to the dragged object clashes, and so does a grab.
    const seen = await post("/api/rooms/beat", { tab: "b", since: 0 });
    assert.deepEqual((seen.body.drags as Array<{ object: string; holder: string }>).map((d) => [d.object, d.holder]), [["Crate", "This computer"]]);
    assert.deepEqual((seen.body.edits as Array<{ value: number[] }>)[0]!.value, [1, 0, 0]);
    assert.doesNotMatch(JSON.stringify(seen.body.drags), /this-computer/); // no member ids
    const clash = await post("/api/rooms/edit", { tab: "b", ops: [{ object: "Crate", property: "position", value: [5, 5, 5] }] });
    assert.deepEqual(clash.body.clashes, [{ object: "Crate", heldBy: "This computer" }]);
    assert.equal((await post("/api/rooms/edit", { tab: "b", grab: "Crate" })).code, 409);
    // The drag ends: b may move it now, and the latest write wins.
    await post("/api/rooms/edit", { tab: "a", release: true });
    assert.equal((await post("/api/rooms/edit", { tab: "b", grab: "Crate" })).code, 200);
    await post("/api/rooms/edit", { tab: "b", ops: [{ object: "Crate", property: "position", value: [2, 0, 0] }], release: ["Crate"] });
    const after = await post("/api/rooms/beat", { tab: "a", since: drag.body.rev as number });
    assert.deepEqual((after.body.edits as Array<{ value: number[] }>).map((e) => e.value), [[2, 0, 0]]);
    assert.deepEqual(after.body.drags, []);
    // Leaving lets go of the leaver's drag locks at once.
    await post("/api/rooms/edit", { tab: "b", grab: "Lamp" });
    await post("/api/rooms/leave", { tab: "b" });
    assert.deepEqual((await post("/api/rooms/beat", { tab: "a" })).body.drags, []);
  } finally {
    await app.close();
  }
});
