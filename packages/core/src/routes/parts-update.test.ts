import assert from "node:assert/strict";
import { test } from "node:test";
import Fastify from "fastify";
import type { KesherServices } from "../services.js";
import { applyPartsOrInstaller, partsUpdateRoutes } from "./parts-update.js";

/** Services with only what the routes read. */
function fake(o: { parts?: boolean; working?: string[]; offer?: "parts" | "installer" | "none"; installing?: boolean } = {}) {
  const calls: string[] = [];
  const partsUpdater = {
    state: () => ({ phase: "idle", running: { version: "1.0.0", fromParts: false } }),
    check: async () => (calls.push("check"), { phase: "ready", running: { version: "1.0.0", fromParts: false }, offer: { version: "1.1.0", action: o.offer ?? "parts", changed: [], bytes: 1 } }),
    apply: async () => (calls.push("apply"), { phase: "downloading", running: { version: "1.0.0", fromParts: false } }),
  };
  const s = {
    ...(o.parts === false ? {} : { partsUpdater }),
    conversations: { activitySince: () => Object.fromEntries((o.working ?? []).map((id) => [id, { status: "running", since: Date.now() }])), jobs: () => ({ running: async () => [] }) },
    library: { summary: (id: string) => ({ title: `chat ${id}` }) },
    taskInbox: { runningTask: () => undefined },
    resume: { save: async () => void calls.push("resume") },
    updater: {
      keptVersion: () => undefined as string | undefined,
      note: async () => undefined, apply: async () => void calls.push("installer"), status: () => ({ running: o.installing === true }), check: async () => ({ latestVersion: "1.1.0" }) },
    updateGuard: { beforeInstall: async (v?: string) => void calls.push(`guard:${v}`) },
    config: { port: 1 },
    downloads: { list: () => [{ label: "model.gguf", status: "downloading" }] },
  } as unknown as KesherServices;
  return { s, calls };
}

test("parts routes: state, check, apply; not available without the shell", async () => {
  const { s, calls } = fake();
  const app = Fastify();
  await partsUpdateRoutes(app, s);
  assert.equal((await app.inject({ method: "GET", url: "/api/updates/parts" })).json().available, true);
  assert.equal((await app.inject({ method: "POST", url: "/api/updates/parts/check" })).json().offer.action, "parts");
  const r = await app.inject({ method: "POST", url: "/api/updates/parts/apply", payload: {} });
  assert.equal(r.statusCode, 200);
  assert.deepEqual(calls, ["check", "resume", "apply"]);

  const none = fake({ parts: false });
  const app2 = Fastify();
  await partsUpdateRoutes(app2, none.s);
  // A working chat: asked first (409), then forced.
  const busy = fake({ working: ["c1"] });
  const app3 = Fastify();
  await partsUpdateRoutes(app3, busy.s);
  const asked = await app3.inject({ method: "POST", url: "/api/updates/parts/apply", payload: {} });
  assert.equal(asked.statusCode, 409);
  assert.equal(asked.json().code, "chats-working");
  // The 409 names everything that runs (update-waits.ts), for the "Wait / Update now anyway" choice.
  assert.deepEqual(asked.json().waits.items.map((i: { kind: string; name?: string }) => `${i.kind}:${i.name}`), ["chat:chat c1", "download:model.gguf"]);
  assert.equal(asked.json().waits.canForce, true);
  assert.equal((await app3.inject({ method: "POST", url: "/api/updates/parts/apply", payload: { force: true } })).statusCode, 200);
  assert.deepEqual((await app2.inject({ method: "GET", url: "/api/updates/parts" })).json(), { available: false });
  assert.equal((await app2.inject({ method: "POST", url: "/api/updates/parts/apply" })).statusCode, 404);
});

test("parts: the automatic path uses the parts when it can, else the installer", async () => {
  const a = fake();
  await applyPartsOrInstaller(a.s);
  assert.deepEqual(a.calls, ["check", "apply"]);
  const b = fake({ offer: "none" });
  await applyPartsOrInstaller(b.s);
  assert.deepEqual(b.calls, ["check", "installer"]);
  const c = fake({ parts: false });
  await applyPartsOrInstaller(c.s);
  assert.deepEqual(c.calls, ["installer"]);
  // A release that needs the full installer: started directly, so a failure reaches "install when free" and the button.
  const d = fake({ offer: "installer" });
  await applyPartsOrInstaller(d.s);
  assert.deepEqual(d.calls, ["check", "installer"]);
  d.s.updater.apply = () => Promise.reject(new Error("no space"));
  await assert.rejects(applyPartsOrInstaller(d.s), /no space/);
  const app = Fastify();
  await partsUpdateRoutes(app, d.s);
  const r = await app.inject({ method: "POST", url: "/api/updates/stop-and-update" });
  assert.equal(r.statusCode, 409);
  assert.equal(r.json().error, "no space");
  // A downloaded installer wins over parts of the same version; parts of a newer one still go in parts.
  const e = fake();
  e.s.updater.keptVersion = () => "1.1.0";
  await applyPartsOrInstaller(e.s);
  assert.deepEqual(e.calls, ["check", "installer"]);
  const f = fake();
  f.s.updater.keptVersion = () => "1.0.5";
  await applyPartsOrInstaller(f.s);
  assert.deepEqual(f.calls, ["check", "apply"]);
});

test("stop everything and update now: records what runs, then installs without asking; refused while installing", async () => {
  const busy = fake({ working: ["c1", "c2"] });
  const app = Fastify();
  await partsUpdateRoutes(app, busy.s);
  const r = await app.inject({ method: "POST", url: "/api/updates/stop-and-update" });
  assert.equal(r.statusCode, 200);
  // The record first (so "Continue what was running" brings the work back), then the guard, then the parts.
  assert.deepEqual(busy.calls, ["resume", "guard:1.1.0", "check", "apply"]);

  const full = fake({ working: ["c1"], parts: false });
  const app2 = Fastify();
  await partsUpdateRoutes(app2, full.s);
  assert.equal((await app2.inject({ method: "POST", url: "/api/updates/stop-and-update" })).statusCode, 200);
  assert.deepEqual(full.calls, ["resume", "guard:1.1.0", "installer"]);

  const installing = fake({ installing: true });
  const app3 = Fastify();
  await partsUpdateRoutes(app3, installing.s);
  const no = await app3.inject({ method: "POST", url: "/api/updates/stop-and-update" });
  assert.equal(no.statusCode, 409);
  assert.deepEqual(installing.calls, []);
});

test("a chat that only waits for the user does not make the update ask first", async () => {
  const { s } = fake();
  (s.conversations as unknown as { activitySince: () => unknown }).activitySince = () => ({ w: { status: "waiting", since: 0 } });
  const app = Fastify();
  await partsUpdateRoutes(app, s);
  assert.equal((await app.inject({ method: "POST", url: "/api/updates/parts/apply", payload: {} })).statusCode, 200);
});
