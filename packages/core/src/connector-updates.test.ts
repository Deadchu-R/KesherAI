import { test } from "node:test";
import assert from "node:assert/strict";
import { connectorUpdates, updateFactsOf, type RouteCall } from "./connector-updates.js";

const waits = { items: [{ kind: "chat" as const, name: "Fix the hub", holds: true, forceable: true }, { kind: "build" as const, name: "Unreal build", holds: false, forceable: false }], holding: 1, canForce: true, at: 1 };

/** The server's routes, faked: records each call; `check` answers GET /api/updates. */
function routes(o: { check?: () => Promise<{ status: number; json: unknown }>; progress?: unknown; stop?: { status: number; json: unknown } } = {}) {
  const calls: string[] = [];
  let whenFree = false;
  const call = (async (method: string, path: string, body?: unknown) => {
    calls.push(`${method} ${path}${body ? ` ${JSON.stringify(body)}` : ""}`);
    if (path === "/api/updates") return o.check ? o.check() : { status: 200, json: { version: "0.6.626", install: "package", newCommits: [{ subject: "0.6.628: GhostCLI keeps a cut run's work" }, { subject: "0.6.627: tests" }], latestVersion: "0.6.628" } };
    if (path === "/api/version") return { status: 200, json: { version: "0.6.626", install: "package" } };
    if (path === "/api/updates/progress") return { status: 200, json: o.progress ?? { running: false, log: [] } };
    if (path === "/api/updates/ready") return { status: 200, json: { whenFree, waits } };
    if (path === "/api/updates/when-free") return (whenFree = (body as { on: boolean }).on), { status: 200, json: { whenFree } };
    if (path === "/api/updates/stop-and-update") return o.stop ?? { status: 200, json: { ok: true } };
    return { status: 404, json: {} };
  }) as RouteCall;
  return { calls, call };
}

test("update facts: newer only when the latest is above the installed; only holding items listed, in the Updates page's words", () => {
  const u = updateFactsOf({ version: "0.6.626", install: "package", newCommits: [{ subject: "a" }], latestVersion: "0.6.628" }, { running: false }, { whenFree: true, waits });
  assert.equal(u.newer, true);
  assert.deepEqual(u.notes, ["a"]);
  assert.equal(u.waits.length, 1);
  assert.match(u.waits[0]!.what, /Fix the hub/);
  assert.equal(updateFactsOf({ version: "0.6.628", newCommits: [{ subject: "x" }], latestVersion: "0.6.628" }, {}, {}).newer, false, "same version is not newer");
  assert.equal(updateFactsOf({ version: "0.6.626", newCommits: [], latestVersion: "0.6.626", building: "0.6.628" }, {}, {}).building, "0.6.628");
});

test("kesher_updates view: a slow GitHub check still answers with the version, and says the check is running", async () => {
  const { call } = routes({ check: () => new Promise(() => undefined) });
  // The view's wait timer is unref'd (it must not keep KesherAI running), and the check never answers, so nothing else
  // keeps this file's event loop alive: without this, node ends the file and cancels this test and the ones after it.
  const keepAlive = setInterval(() => undefined, 1000);
  const u = await connectorUpdates(call, 20).view().finally(() => clearInterval(keepAlive));
  assert.equal(u.installed, "0.6.626");
  assert.equal(u.newer, false);
  assert.match(u.checkError ?? "", /still asking GitHub/);
});

test("kesher_updates when_free: turns on install-when-free through the server's route and says what it waits for", async () => {
  const { call, calls } = routes();
  const r = await connectorUpdates(call, 50).act("when-free", false);
  assert.equal(r.ok, true);
  assert.ok(calls.includes('POST /api/updates/when-free {"on":true}'));
  assert.match(r.text, /0\.6\.628 installs by itself once the 1 running thing ends/);
  assert.equal(r.update?.whenFree, true);
});

test("kesher_updates now: refused without confirm or with nothing newer; with confirm it stops and updates through the server's route", async () => {
  const a = routes();
  const no = await connectorUpdates(a.call, 50).act("now", false);
  assert.equal(no.ok, false);
  assert.match(no.text, /needs confirm: true/);
  assert.ok(!a.calls.some((c) => c.includes("stop-and-update")));
  const yes = await connectorUpdates(a.call, 50).act("now", true);
  assert.equal(yes.ok, true);
  assert.ok(a.calls.includes("POST /api/updates/stop-and-update"));
  assert.match(yes.text, /Updating to 0\.6\.628 now: 1 running thing was stopped and written down/);
  const same = routes({ check: async () => ({ status: 200, json: { version: "0.6.628", install: "package", newCommits: [], latestVersion: "0.6.628" } }) });
  const none = await connectorUpdates(same.call, 50).act("now", true);
  assert.equal(none.ok, false);
  assert.match(none.text, /Nothing newer/);
  assert.ok(!same.calls.some((c) => c.includes("stop-and-update")));
  const busy = routes({ progress: { running: true, step: "Downloading", log: [] } });
  assert.match((await connectorUpdates(busy.call, 50).act("when-free", false)).text, /already installing/);
  const refused = routes({ stop: { status: 409, json: { error: "An update is already installing." } } });
  assert.equal((await connectorUpdates(refused.call, 50).act("now", true)).ok, false);
});
