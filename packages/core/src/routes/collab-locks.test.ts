import { test } from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { collabLockRoutes, guestLockLabel, type LockGuest } from "./collab-locks.js";
import { LockStore } from "../collab-lock-store.js";
import type { KesherServices } from "../services.js";

async function setup() {
  const root = await mkdtemp(join(tmpdir(), "kesher-locks-"));
  let guest: LockGuest | undefined = { id: "d1", name: "Dana (guest)", projectId: "p1", role: "edit" };
  const s = { paths: { root }, library: { getProject: (id: string) => (id === "p1" ? { id } : undefined) } } as unknown as KesherServices;
  const app = Fastify();
  const store = await collabLockRoutes(app, s, () => guest, (r) => r.code(403).send({ error: "no" }));
  return { app, store, root, as: (g: LockGuest | undefined) => (guest = g) };
}
const scene = "Assets/Scenes/Main.unity";

test("a guest takes a scene, the owner sees it and takes it over, the file keeps it", async () => {
  const { app, root } = await setup();
  const take = await app.inject({ method: "POST", url: "/api/guest/locks/take", payload: { key: scene } });
  assert.equal(take.statusCode, 200);
  const list = (await app.inject({ url: "/api/projects/p1/locks" })).json();
  assert.deepEqual(list.locks.map((l: { owner: string }) => l.owner), ["Dana"]);
  const file = JSON.parse(await readFile(join(root, "collab-locks.json"), "utf8"));
  assert.equal(file.projects.p1.locks[0].key, scene);
  const over = await app.inject({ method: "POST", url: "/api/projects/p1/locks/take", payload: { key: scene } });
  assert.equal(over.json().lock.owner, "Owner");
  const again = await app.inject({ method: "POST", url: "/api/guest/locks/take", payload: { key: scene } });
  assert.equal(again.statusCode, 409);
  assert.equal(again.json().heldBy, "Owner");
});

test("a watching guest cannot take; a bad key or an unknown project is refused; release frees it", async () => {
  const { app, as } = await setup();
  as({ id: "d1", name: "Dana (guest)", projectId: "p1", role: "view" });
  assert.equal((await app.inject({ method: "POST", url: "/api/guest/locks/take", payload: { key: scene } })).statusCode, 403);
  as({ id: "d1", name: "Dana (guest)", projectId: "p1", role: "edit" });
  assert.equal((await app.inject({ method: "POST", url: "/api/guest/locks/take", payload: { key: "../x.unity" } })).statusCode, 400);
  assert.equal((await app.inject({ url: "/api/projects/nope/locks" })).statusCode, 404);
  await app.inject({ method: "POST", url: "/api/guest/locks/take", payload: { key: scene } });
  assert.equal((await app.inject({ method: "POST", url: "/api/guest/locks/release", payload: { key: scene } })).json().released, true);
  assert.deepEqual((await app.inject({ url: "/api/guest/locks" })).json().locks, []);
  as(undefined);
  assert.equal((await app.inject({ url: "/api/guest/locks" })).statusCode, 403);
});

test("a restart keeps live locks, and a removed guest's locks go", async () => {
  const { app, root, store } = await setup();
  await app.inject({ method: "POST", url: "/api/guest/locks/take", payload: { key: scene } });
  const again = new LockStore(join(root, "collab-locks.json"));
  await again.load();
  assert.equal(again.list("p1").length, 1);
  assert.equal(await store.releaseAll(guestLockLabel("Dana (guest)")), 1);
  const empty = new LockStore(join(root, "collab-locks.json"));
  await empty.load();
  assert.equal(empty.list("p1").length, 0);
});

test("A guest cannot release the lock of another guest with the same name", async () => {
  const root = await mkdtemp(join(tmpdir(), "kesher-locks-"));
  const first: LockGuest = { id: "d1", name: "Dana (guest)", projectId: "p1", role: "edit" };
  const second: LockGuest = { id: "d2", name: "Dana (guest)", projectId: "p1", role: "edit" };
  let guest = first;
  const s = { paths: { root }, library: { getProject: (id: string) => (id === "p1" ? { id } : undefined) } } as unknown as KesherServices;
  const app = Fastify();
  await collabLockRoutes(app, s, () => guest, (r) => r.code(403).send({ error: "no" }), () => [first, second]);
  await app.inject({ method: "POST", url: "/api/guest/locks/take", payload: { key: scene } });
  guest = second;
  const taken = await app.inject({ method: "POST", url: "/api/guest/locks/take", payload: { key: scene } });
  assert.equal(taken.statusCode, 409);
  assert.equal(taken.json().heldBy, "Dana");
  const released = await app.inject({ method: "POST", url: "/api/guest/locks/release", payload: { key: scene } });
  assert.equal(released.json().released, false);
  const list = (await app.inject({ url: "/api/guest/locks" })).json();
  assert.equal(list.you, "Dana 2");
  assert.equal(list.locks.length, 1);
});
