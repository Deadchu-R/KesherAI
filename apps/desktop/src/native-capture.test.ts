import assert from "node:assert/strict";
import { test } from "node:test";
import { FallbackGuard, NATIVE_API_VERSION, addonFile, loadAddon, pickCapturePath, type NativeCaptureAddon } from "./native-capture.js";

const good = (probe: string): NativeCaptureAddon => ({ apiVersion: () => NATIVE_API_VERSION, probe: () => probe });

test("addonFile: only inside the app's resources, per platform and arch", () => {
  assert.match(addonFile("/app/resources", "win32", "x64"), /resources[\\/]native[\\/]kesher-remote-capture-win32-x64\.node$/);
});

test("loadAddon: missing, foreign, wrong version and throwing addons are refused, never thrown", () => {
  assert.deepEqual(loadAddon("x", () => false, () => good("{}")), { error: "the native addon is not installed" });
  assert.match((loadAddon("x", () => true, () => ({})) as { error: string }).error, /not KesherAI's/);
  assert.match((loadAddon("x", () => true, () => ({ apiVersion: () => 99, probe: () => "" })) as { error: string }).error, /version 99/);
  assert.match((loadAddon("x", () => true, () => { throw new Error("bad DLL"); }) as { error: string }).error, /did not load \(bad DLL\)/);
  assert.equal(typeof (loadAddon("x", () => true, () => good("{}")) as NativeCaptureAddon).probe, "function");
});

test("pickCapturePath: JPEG unless switched on, loaded and the probe finds a backend", () => {
  const yes = good(JSON.stringify({ ok: true, capture: "Dxgi", encoder: "Nvenc" }));
  assert.deepEqual(pickCapturePath(false, yes), { path: "jpeg", reason: "native capture is off" });
  assert.deepEqual(pickCapturePath(true, undefined), { path: "jpeg", reason: "the native addon was not loaded" });
  assert.deepEqual(pickCapturePath(true, { error: "e" }), { path: "jpeg", reason: "e" });
  assert.deepEqual(pickCapturePath(true, yes), { path: "native", capture: "Dxgi", encoder: "Nvenc" });
  assert.deepEqual(pickCapturePath(true, good(JSON.stringify({ ok: false, reason: "no working hardware H.264 encoder" }))), { path: "jpeg", reason: "no working hardware H.264 encoder" });
  assert.deepEqual(pickCapturePath(true, good("not json")), { path: "jpeg", reason: "the native probe failed" });
});

test("FallbackGuard: a failure gives JPEG for that call; three in a row drop native for good", async () => {
  const g = new FallbackGuard(3);
  let fail = true;
  const native = async () => {
    if (fail) throw new Error("ACCESS_LOST");
    return "native";
  };
  const jpeg = async () => "jpeg";
  assert.equal(await g.run(native, jpeg), "jpeg");
  fail = false;
  assert.equal(await g.run(native, jpeg), "native", "one failure does not drop it, and a success resets the count");
  fail = true;
  for (let i = 0; i < 3; i++) assert.equal(await g.run(native, jpeg), "jpeg");
  assert.equal(g.native, false);
  assert.equal(g.reason, "ACCESS_LOST");
  fail = false;
  assert.equal(await g.run(native, jpeg), "jpeg", "stays on JPEG");
});
