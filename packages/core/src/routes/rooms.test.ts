import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rmdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { markPairedDevice } from "../request-origin.js";
import { SceneRooms } from "../scene-rooms.js";
import type { KesherServices } from "../services.js";
import { guestRoutes } from "./guests.js";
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

test("a paired phone shares presence, camera and drag locks with a desktop tab", async () => {
  const app = Fastify();
  app.addHook("onRequest", async (req) => {
    if (req.headers["x-test-device"] === "phone") markPairedDevice(req.raw, "Phone", "phone");
  });
  await roomRoutes(app, new SceneRooms());
  const post = async (action: string, payload: Record<string, unknown> = {}, phone = false) => {
    const response = await app.inject({
      method: "POST",
      url: `/api/rooms/${action}`,
      headers: phone ? { "x-test-device": "phone" } : {},
      payload: { room: "godot|/nowhere/game|res://a.tscn", tab: "same-tab", ...payload },
    });
    assert.equal(response.statusCode, 200);
    return response.json();
  };
  const phoneCamera = { p: [1, 2, 3], t: [0, 0, 0], fov: 50 };
  try {
    await post("beat");
    const phone = await post("beat", { camera: phoneCamera, selection: ["Crate"] }, true);
    assert.equal(phone.others[0].name, "This computer");
    await post("edit", { grab: "Crate" }, true);
    const desktop = await post("beat");
    assert.equal(desktop.others[0].name, "Phone");
    assert.deepEqual(desktop.others[0].camera, phoneCamera);
    assert.deepEqual(desktop.others[0].selection, ["Crate"]);
    assert.deepEqual(desktop.drags.map(({ object, holder }: { object: string; holder: string }) => [object, holder]), [["Crate", "Phone"]]);
    await post("leave", {}, true);
    const after = await post("beat");
    assert.deepEqual(after.others, []);
    assert.deepEqual(after.drags, []);
  } finally {
    await app.close();
  }
});

test("a guest beat receives live transforms and drag locks for the shared scene", async (t) => {
  const workspace = await mkdtemp(join(tmpdir(), "kesher-room-guest-"));
  t.after(() => rmdir(workspace));
  const app = Fastify();
  t.after(() => app.close());
  app.addHook("onRequest", async (req) => {
    if (req.url.startsWith("/api/guest/")) markPairedDevice(req.raw, "Viewer", "viewer");
  });
  const sceneRooms = new SceneRooms();
  const services = {
    sceneRooms,
    paths: { root: workspace },
    config: { remote: { devices: [{ id: "viewer", name: "Viewer", scope: "project:game:read" }] } },
    library: { getProject: (id: string) => id === "game" ? { workspace, name: "Game" } : undefined },
    notifier: { send: async () => undefined },
  } as unknown as KesherServices;
  await roomRoutes(app, sceneRooms);
  await guestRoutes(app, services);
  const scene = "res://main.tscn";
  const owner = { room: `godot|${workspace}|${scene}`, tab: "owner" };
  const guest = { engine: "godot", project: ".", scene, tab: "guest", since: 0 };
  const post = (url: string, payload: object) => app.inject({ method: "POST", url, payload });
  assert.equal((await post("/api/guest/rooms/beat", guest)).statusCode, 409);
  assert.equal((await post("/api/rooms/beat", owner)).statusCode, 200);
  const move = { object: "Crate", property: "position", value: [1, 2, 3] };
  const edit = await post("/api/rooms/edit", { ...owner, drag: true, ops: [move, { object: "Crate", property: "visible", value: true }] });
  assert.equal(edit.statusCode, 200);
  const live = await post("/api/guest/rooms/beat", guest);
  assert.equal(live.statusCode, 200, live.body);
  assert.deepEqual(live.json().edits, [edit.json().accepted[0]]);
  assert.equal(live.json().rev, edit.json().rev);
  assert.deepEqual(live.json().drags, edit.json().drags);
});
