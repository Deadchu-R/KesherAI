/**
 * Identity cases for the Rust port of connector-updates.ts (kesher-core `connector_updates`). Made-up data only.
 * `KESHER_GOLDEN_WRITE=1` writes the fixture; every run compares it with what the TypeScript gives now.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { CHECK_WAIT_MS, connectorUpdates, resetBuildHistory, updateFactsOf, withBuildEta, type RouteCall } from "./connector-updates.js";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";

/** A route's answer: a reply, a thrown error, or one that never comes. */
type Route = { status?: number; json?: unknown; throws?: string; slow?: boolean };

const item = (kind: string, more: Record<string, unknown> = {}) => ({ kind, holds: true, forceable: true, ...more });
const allItems = [
  item("chat", { name: "Fix the hub", model: "made-up-1" }),
  item("chat", { count: 3 }),
  item("chat", { name: "תקן את הרכזת", count: 2 }),
  item("waiting-chat", { name: "שאלה פתוחה", holds: false }),
  item("waiting-chat"),
  item("self-work", { name: "clean up" }),
  item("self-work", { holds: false }),
  item("download", { name: "model.gguf" }),
  item("download", { count: 4 }),
  item("agent", { name: "inbox" }),
  item("agent", { name: "", model: "x" }),
  item("study", { count: 2 }),
  item("study"),
  item("engine", { count: 1 }),
  item("local-run", { name: "image" }),
  item("local-run", { name: "video" }),
  item("local-run", { name: "music" }),
  item("local-run", { name: "3d" }),
  item("local-run", { name: "other" }),
  item("local-run"),
  item("lead"),
  item("lead", { holds: false }),
  item("update", { forceable: false }),
  item("build", { name: "Unreal", holds: false }),
  item("unknown-kind"),
];
const waits = { items: [item("chat", { name: "Fix the hub" }), item("build", { name: "Unreal build", holds: false })], holding: 1, canForce: true, at: 1 };
const newer = { version: "0.6.626", install: "package", newCommits: [{ subject: "  0.6.628: GhostCLI keeps a cut run's work  " }, { subject: "" }, {}, { subject: "גרסה 0.6.627" }], latestVersion: "0.6.628" };

function factsCases(): unknown[] {
  const inputs: Array<[unknown, unknown, unknown, string?]> = [
    [newer, { running: false }, { whenFree: true, waits }],
    [{}, {}, {}],
    [{ version: "0.6.628", newCommits: [{ subject: "x" }], latestVersion: "0.6.628" }, {}, {}],
    [{ version: "0.6.626", newCommits: [], latestVersion: "0.6.626", building: "0.6.628" }, {}, {}],
    [{ ...newer, building: "0.6.629", install: "git" }, { running: true, step: "מוריד", error: "made up", restartRequired: true }, {}],
    [{ version: "v0.9.0", newCommits: Array.from({ length: 12 }, (_, n) => ({ subject: `line ${n}` })), latestVersion: "0.10.0-beta" }, { running: "yes", step: "s" }, { whenFree: "yes" }],
    [{ version: "1.2.3", latestVersion: "1.3.0" }, { running: false, step: "s", error: "", restartRequired: false }, { waits: null }],
    [{ version: null, install: 5, latestVersion: "", building: "", newCommits: null }, { running: true, step: "" }, { waits: {} }],
    [{ latestVersion: "0.0.1", newCommits: [{ subject: null }] }, {}, { waits: { items: allItems.slice(0, 2), holding: 2, canForce: false } }, "התקלה"],
    [newer, {}, { waits: { items: allItems, holding: 20 } }, ""],
    ...allItems.map((i): [unknown, unknown, unknown] => [{ version: "1.0.0" }, {}, { waits: { items: [{ ...i, holds: true }], holding: 1 } }]),
    ...allItems.filter((i) => !i.holds).map((i): [unknown, unknown, unknown] => [{ version: "1.0.0" }, {}, { waits: { items: [{ ...i, holds: 1 }] } }]),
  ];
  return inputs.map(([c, p, r, e]) => ({ kind: "facts", c, p, r, ...(e !== undefined ? { error: e } : {}), out: updateFactsOf(c as never, p as never, r as never, e) }));
}

function etaCases(): unknown[] {
  const base = { installed: "1.0.0", source: "package", newer: false, notes: [], installing: false, whenFree: false, holding: 0, canForce: false, waits: [] };
  const min = 60_000;
  const steps: Array<[Record<string, unknown>, number]> = [
    [{}, 0],
    [{ building: "1.1.0" }, 1000],
    [{ building: "1.1.0" }, 5 * min],
    [{ building: "1.1.0" }, 30 * min],
    [{ latest: "1.1.0", newer: true }, 31 * min],
    [{ building: "1.2.0", buildEstMinutes: 9 }, 40 * min],
    [{ latest: "1.2.0", newer: true, building: "1.3.0" }, 44 * min],
    [{ building: "גרסה" }, 50 * min],
    [{ building: "" }, 51 * min],
    [{ latest: "גרסה", newer: true }, 50 * min],
    [{ building: "1.4.0" }, 60 * min],
    ...Array.from({ length: 22 }, (_, n): Array<[Record<string, unknown>, number]> => [[{ building: `2.${n}.0` }, (100 + n * 40) * min], [{ latest: `2.${n}.0`, newer: true }, (100 + n * 40 + n + 1) * min + 500]]).flat(),
    [{ building: "3.0.0" }, 2000 * min],
  ];
  resetBuildHistory();
  const out = steps.map(([change, now]) => {
    const u = { ...base, ...change };
    return { u, now, out: withBuildEta(u as never, now) };
  });
  resetBuildHistory();
  return [{ kind: "eta", steps: out }];
}

const NOW = 1_000_000;

async function play(name: string, routes: Record<string, Route>, op: { action?: string; confirm?: boolean }, waitMs = 5000): Promise<unknown> {
  const calls: string[] = [];
  let whenFree = false;
  const call = (async (method: string, path: string, body?: unknown) => {
    calls.push(`${method} ${path}${body ? ` ${JSON.stringify(body)}` : ""}`);
    const route = routes[path];
    if (path === "/api/updates/when-free") whenFree = (body as { on: boolean }).on;
    if (!route) return { status: 404, json: {} };
    if (route.slow) return new Promise(() => undefined);
    if (route.throws !== undefined) throw new Error(route.throws);
    const json = path === "/api/updates/ready" ? { ...(route.json as object), whenFree } : route.json;
    return { status: route.status ?? 200, json };
  }) as RouteCall;
  resetBuildHistory();
  const u = connectorUpdates(call, waitMs);
  // A slow check never answers and the wait timer is unref'd, so something else must keep the event loop alive.
  const keepAlive = setInterval(() => undefined, 1000);
  let out: unknown;
  try {
    out = op.action === undefined ? await u.view() : await u.act(op.action as never, op.confirm === true);
  } catch (e) {
    out = { threw: (e as Error).message };
  } finally {
    clearInterval(keepAlive);
  }
  return { kind: "play", name, routes, ...op, waitMs, now: NOW, out, calls: calls.sort() };
}

async function playCases(): Promise<unknown[]> {
  const version = { json: { version: "0.6.626", install: "package" } };
  const usual: Record<string, Route> = {
    "/api/updates": { json: newer },
    "/api/version": version,
    "/api/updates/progress": { json: { running: false, log: [] } },
    "/api/updates/ready": { json: { waits } },
    "/api/updates/when-free": { json: { whenFree: true } },
    "/api/updates/stop-and-update": { json: { ok: true } },
  };
  const two = { json: { waits: { items: [item("chat", { name: "a" }), item("agent", { name: "b" })], holding: 2, canForce: true } } };
  const idle = { json: { waits: { items: [], holding: 0, canForce: true } } };
  const same = { json: { version: "0.6.628", install: "package", newCommits: [], latestVersion: "0.6.628" } };
  const building = { json: { version: "0.6.626", install: "package", newCommits: [], latestVersion: "0.6.626", building: "0.6.628" } };
  const with_ = (changes: Record<string, Route>) => ({ ...usual, ...changes });
  const now = { action: "now", confirm: true };
  const free = { action: "when-free", confirm: false };
  const real = Date.now;
  Date.now = () => NOW;
  try {
    const cases: unknown[] = [];
    const add = async (...a: Parameters<typeof play>) => cases.push(await play(...a));
    await add("view", usual, {});
    await add("view building", with_({ "/api/updates": building }), {});
    await add("view slow", with_({ "/api/updates": { slow: true } }), {}, 20);
    await add("view check throws", with_({ "/api/updates": { throws: "אין רשת " + "x".repeat(300) } }), {});
    await add("view 503", with_({ "/api/updates": { status: 503, json: { error: "GitHub is unreachable" } } }), {});
    await add("view 503 with version", with_({ "/api/updates": { status: 503, json: { version: "0.6.626", install: "git" } } }), {});
    await add("view empty error", with_({ "/api/updates": { status: 503, json: { error: "" } } }), {});
    await add("view no version anywhere", with_({ "/api/updates": { json: {} }, "/api/version": { throws: "no" } }), {});
    await add("view everything throws", { "/api/updates": { throws: "a" }, "/api/version": { throws: "b" }, "/api/updates/progress": { throws: "c" }, "/api/updates/ready": { throws: "d" } }, {});
    await add("when free, one", usual, free);
    await add("when free, two", with_({ "/api/updates/ready": two }), free);
    await add("when free, idle", with_({ "/api/updates/ready": idle }), free);
    await add("when free, nothing newer", with_({ "/api/updates": same }), free);
    await add("when free refused", with_({ "/api/updates/when-free": { status: 500, json: { error: "לא" } } }), free);
    await add("when free refused silently", with_({ "/api/updates/when-free": { status: 400, json: {} } }), free);
    await add("when free throws", with_({ "/api/updates/when-free": { throws: "made up" } }), free);
    await add("installing", with_({ "/api/updates/progress": { json: { running: true, step: "Downloading" } } }), free);
    await add("now without confirm", usual, { action: "now", confirm: false });
    await add("now, one", usual, now);
    await add("now, two", with_({ "/api/updates/ready": two }), now);
    await add("now, idle", with_({ "/api/updates/ready": idle }), now);
    await add("now, nothing newer", with_({ "/api/updates": same }), now);
    await add("now, still building", with_({ "/api/updates": building }), now);
    await add("now refused", with_({ "/api/updates/stop-and-update": { status: 409, json: { error: "An update is already installing." } } }), now);
    await add("now refused silently", with_({ "/api/updates/stop-and-update": { status: 409, json: {} } }), now);
    await add("now throws", with_({ "/api/updates/stop-and-update": { throws: "made up" } }), now);
    return cases;
  } finally {
    Date.now = real;
  }
}

test("connector_updates: the fixture is what the TypeScript gives", async () => {
  const cases = [{ kind: "const", checkWaitMs: CHECK_WAIT_MS }, ...factsCases(), ...etaCases(), ...(await playCases())];
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("connector_updates", cases);
  assert.deepEqual(readGolden("connector_updates").map((c: unknown) => JSON.stringify(c)), cases.map((c) => JSON.stringify(c)));
});
