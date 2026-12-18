import assert from "node:assert/strict";
import { test } from "node:test";
import {
  checkBeforeDispatch, diffScreens, fingerprintTarget, hashNodeText, isPasswordInputType, runVerifyLoop, sensitiveScreenReason,
  type PhoneScreen,
} from "./phone-action-guard.js";

function screen(over: Partial<PhoneScreen> = {}): PhoneScreen {
  return {
    packageName: "com.example.notes",
    windowId: 7,
    nodes: [
      { id: "save", text: "Save", bounds: { left: 0, top: 0, right: 100, bottom: 40 } },
      { id: "title", text: "Groceries", bounds: { left: 0, top: 50, right: 300, bottom: 90 } },
    ],
    ...over,
  };
}

test("password, data-sensitive and FLAG_SECURE screens are hard-blocked", () => {
  assert.equal(sensitiveScreenReason(screen()), null);
  assert.match(sensitiveScreenReason(screen({ secure: true })) ?? "", /FLAG_SECURE/);
  const box = { left: 0, top: 0, right: 1, bottom: 1 };
  assert.match(sensitiveScreenReason(screen({ nodes: [{ id: "pin", bounds: box, dataSensitive: true }] })) ?? "", /DataSensitive/);
  assert.match(sensitiveScreenReason(screen({ nodes: [{ id: "pw", bounds: box, password: true }] })) ?? "", /password/);
  assert.match(sensitiveScreenReason(screen({ nodes: [{ id: "pw", bounds: box, inputType: 0x81 }] })) ?? "", /password/);
  assert.equal(isPasswordInputType(0x12), true);
  assert.equal(isPasswordInputType(0x01), false);
  assert.equal(isPasswordInputType(0x21), false);
});

test("the rebinding guard checks package, window, bounds and text", () => {
  const target = fingerprintTarget(screen(), "save");
  assert.ok(target);
  assert.equal(checkBeforeDispatch(screen(), target).ok, true);
  const code = (s: PhoneScreen) => { const r = checkBeforeDispatch(s, target); return r.ok ? "ok" : r.code; };
  assert.equal(code(screen({ packageName: "com.other" })), "package-changed");
  assert.equal(code(screen({ windowId: 8 })), "window-changed");
  assert.equal(code(screen({ nodes: [] })), "target-missing");
  assert.equal(code(screen({ nodes: [{ id: "save", text: "Save", bounds: { left: 0, top: 200, right: 100, bottom: 240 } }] })), "bounds-changed");
  assert.equal(code(screen({ nodes: [{ id: "save", text: "Delete", bounds: { left: 0, top: 0, right: 100, bottom: 40 } }] })), "text-changed");
  assert.equal(code(screen({ secure: true })), "sensitive-screen");
  assert.equal(fingerprintTarget(screen(), "nope"), null);
  assert.equal(hashNodeText({ text: "a" }), hashNodeText({ text: "a" }));
  assert.notEqual(hashNodeText({ text: "a" }), hashNodeText({ contentDescription: "a" }));
});

test("diffScreens lists added, removed and changed nodes", () => {
  const after = screen({ nodes: [
    { id: "save", text: "Saved", bounds: { left: 0, top: 0, right: 100, bottom: 40 } },
    { id: "toast", text: "Done", bounds: { left: 0, top: 500, right: 200, bottom: 540 } },
  ] });
  const diff = diffScreens(screen(), after);
  assert.deepEqual(diff.added, ["toast"]);
  assert.deepEqual(diff.removed, ["title"]);
  assert.deepEqual(diff.changed, ["save"]);
  assert.equal(diff.any, true);
  assert.equal(diffScreens(screen(), screen()).any, false);
});

test("runVerifyLoop blocks before dispatch, and verifies from host snapshots after", async () => {
  const target = fingerprintTarget(screen(), "save");
  assert.ok(target);
  const wait = async () => {};

  let dispatched = 0;
  const blocked = await runVerifyLoop({ snapshot: async () => screen({ windowId: 9 }), dispatch: async () => { dispatched++; }, wait }, target);
  assert.equal(blocked.status, "blocked");
  assert.equal(dispatched, 0);

  const shots = [screen(), screen(), screen({ nodes: [...screen().nodes, { id: "toast", text: "Saved", bounds: { left: 0, top: 0, right: 1, bottom: 1 } }] })];
  const ok = await runVerifyLoop({ snapshot: async () => shots.shift() ?? screen(), dispatch: async () => { dispatched++; }, wait }, target);
  assert.equal(ok.status, "verified");
  assert.equal(dispatched, 1);

  const still = await runVerifyLoop({ snapshot: async () => screen(), dispatch: async () => {}, wait }, target, { attempts: 2 });
  assert.equal(still.status, "unverified");

  const toSecure = [screen(), screen({ secure: true })];
  const secure = await runVerifyLoop({ snapshot: async () => toSecure.shift() ?? screen(), dispatch: async () => {}, wait }, target);
  assert.equal(secure.status, "blocked");
});
