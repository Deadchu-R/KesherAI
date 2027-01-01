/**
 * Decision 3, gates 4 and 10: how the app reads a request kesherd's front passed on, over the same cases the Rust side
 * writes (apps/kesherd/crates/kesher-core/tests/app_forward.rs), and that the group stays with the app. Made-up data.
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { isLocalRequest } from "./auth.js";
import { frontedCaller, FRONT_MARK, FRONT_PEER } from "./rust-groups/devices.js";
import { rustGroupStates, setRustOwner } from "./rust-groups/index.js";

interface Case {
  why: string;
  passed: Array<[string, string]>;
}

test("front: a passed-on request is judged by the caller's address, and only with the right mark", async () => {
  const file = JSON.parse(await readFile(new URL("../../../apps/kesherd/crates/kesher-core/tests/fixtures/front-forward.json", import.meta.url), "utf8")) as { mark: string; peer: string; cases: Case[] };
  for (const c of file.cases) {
    const headers = Object.fromEntries(c.passed);
    assert.equal(frontedCaller(file.mark, "127.0.0.1", headers), file.peer, c.why);
    assert.equal(frontedCaller("another-made-up-mark-0123456789abc", "127.0.0.1", headers), undefined, c.why);
    assert.equal(frontedCaller(undefined, "127.0.0.1", headers), undefined, c.why);
    assert.equal(frontedCaller(file.mark, "192.168.1.9", headers), undefined, c.why);
  }
});

test("front: a passed-on caller from elsewhere is not local because kesherd is", () => {
  const mark = "made-up-front-mark-0123456789abcdef";
  const headers = { host: "localhost:7423", [FRONT_MARK]: mark, [FRONT_PEER]: "192.168.1.9" };
  const ip = frontedCaller(mark, "127.0.0.1", headers)!;
  assert.equal(ip, "192.168.1.9");
  assert.equal(isLocalRequest({ ip, headers } as never), false);
  assert.equal(isLocalRequest({ ip: "127.0.0.1", headers } as never), true);
});

test("front: half a mark, a repeated one or none", () => {
  const mark = "made-up-front-mark-0123456789abcdef";
  assert.equal(frontedCaller(mark, "10.0.0.2", {}), "10.0.0.2");
  assert.equal(frontedCaller(undefined, "127.0.0.1", {}), "127.0.0.1");
  assert.equal(frontedCaller(mark, "127.0.0.1", { [FRONT_MARK]: mark }), undefined);
  assert.equal(frontedCaller(mark, "127.0.0.1", { [FRONT_PEER]: "10.0.0.2" }), undefined);
  assert.equal(frontedCaller(mark, "127.0.0.1", { [FRONT_MARK]: [mark, mark], [FRONT_PEER]: "10.0.0.2" }), undefined);
});

test("front: the devices group is off by default, cannot be turned on, and going back is allowed", () => {
  const k = { enabled: true, sessions: false, owners: {} as Record<string, string> };
  assert.equal(setRustOwner(k, "devices", "kesherd")?.status, 409);
  assert.deepEqual(k.owners, {});
  // Even a settings file edited by hand does not turn it on.
  k.owners.devices = "kesherd";
  const state = rustGroupStates(k).find((g) => g.id === "devices")!;
  assert.deepEqual([state.on, state.ready, state.switchable], [false, false, false]);
  assert.equal(setRustOwner(k, "devices", "app"), undefined);
  assert.equal(k.owners.devices, "app");
});
