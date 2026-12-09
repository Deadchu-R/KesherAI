import assert from "node:assert/strict";
import { test } from "node:test";
import { NATIVE_ENV, NativeCaptureSwitch } from "./native-capture-switch.js";
import type { DisplayInfo } from "./displays.js";
import type { NativeAddon } from "./native-live.js";

const FILE = "/r/native/kesher-remote-capture-win32-x64.node";
const disp: DisplayInfo = { id: "a", index: 1, label: "", bounds: { x: 0, y: 0, width: 1920, height: 1080 }, input: { x: 0, y: 0, width: 1920, height: 1080 }, scaleFactor: 1, primary: true };

/** A fake addon; `boom` makes picture calls throw, `probe` is what the probe answers. */
function addon(probe?: string) {
  const st = { boom: false, loads: 0 };
  const a: NativeAddon = {
    apiVersion: () => 1,
    outputs: () => { if (st.boom) throw new Error("ACCESS_LOST"); return [{ id: "o", x: 0, y: 0, width: 1920, height: 1080, primary: true }]; },
    open: () => undefined,
    nextFrame: () => ({ data: Buffer.from([1, 2, 3]), key: true, width: 1920, height: 1080 }),
    keyframe: () => undefined,
    setBitrate: () => undefined,
    close: () => undefined,
    ...(probe ? { probe: () => probe } : {}),
  };
  return { a, st };
}
const good = JSON.stringify({ ok: true, capture: "Dxgi", encoder: "MediaFoundation (NVENC)" });

function make(opts: { enabled?: boolean; env?: Record<string, string>; probe?: string; file?: string | undefined } = {}) {
  const f = addon(opts.probe ?? good);
  const cfg = { on: opts.enabled ?? false };
  const env: Record<string, string | undefined> = { ...(opts.file === undefined && "file" in opts ? {} : { KESHER_NATIVE_ADDON: opts.file ?? FILE }), ...opts.env };
  const sw = new NativeCaptureSwitch({ enabled: () => cfg.on, env, load: () => { f.st.loads++; return f.a; } });
  return { sw, cfg, f };
}

test("off by default: nothing is loaded and the state says off", () => {
  const { sw, f } = make();
  assert.equal(sw.current(), undefined);
  assert.deepEqual(sw.status(), { enabled: false, forcedByEnv: false, state: "off" });
  assert.equal(f.st.loads, 0, "the addon is not read while the switch is off");
});

test("on in the setting: loaded once, probed, state on with the encoder", () => {
  const { sw, cfg, f } = make();
  cfg.on = true;
  const live = sw.current();
  assert.ok(live && live.active);
  assert.equal(sw.current(), live);
  assert.equal(f.st.loads, 1);
  assert.deepEqual(sw.status(), { enabled: true, forcedByEnv: false, state: "on", capture: "Dxgi", encoder: "MediaFoundation (NVENC)" });
});

test("the environment variable still forces it on, whatever the setting says", () => {
  const { sw } = make({ env: { [NATIVE_ENV]: "1" } });
  assert.ok(sw.current());
  assert.equal(sw.status().forcedByEnv, true);
  assert.equal(sw.status().enabled, false);
  assert.equal(sw.status().state, "on");
  assert.equal(make({ env: { [NATIVE_ENV]: "0" } }).sw.current(), undefined, "only 1 forces");
});

test("no addon file, a wrong version or no hardware encoder: unavailable with the reason, JPEG, looked at once", () => {
  const none = make({ enabled: true, file: undefined });
  assert.equal(none.sw.current(), undefined);
  assert.deepEqual(none.sw.status(), { enabled: true, forcedByEnv: false, state: "unavailable", reason: "the native addon is not installed" });
  const noenc = make({ enabled: true, probe: JSON.stringify({ ok: false, reason: "no working hardware H.264 encoder" }) });
  assert.equal(noenc.sw.current(), undefined);
  assert.equal(noenc.sw.status().reason, "no working hardware H.264 encoder");
  noenc.sw.current();
  assert.equal(noenc.f.st.loads, 1, "the answer is kept, no new load per picture");
});

test("three failures in a row drop to JPEG with the reason; saving the switch again (reset) tries once more", () => {
  const { sw, cfg, f } = make({ enabled: true });
  const live = sw.current()!;
  f.st.boom = true;
  for (let i = 0; i < 3; i++) assert.equal(live.next([disp], "a", 10), undefined);
  assert.equal(sw.current(), undefined);
  const st = sw.status();
  assert.equal(st.state, "fallback");
  assert.equal(st.reason, "ACCESS_LOST");
  f.st.boom = false;
  assert.equal(sw.current(), undefined, "stays on JPEG until the owner acts");
  sw.reset();
  assert.ok(sw.current());
  assert.equal(sw.status().state, "on");
  cfg.on = false;
  assert.equal(sw.current(), undefined);
  assert.equal(sw.status().state, "off");
});

test("trial: the measurement can use native while the switch is off, and gets the reason when it cannot", () => {
  const a = make();
  const t = a.sw.trial();
  assert.ok("live" in t);
  const b = make({ probe: JSON.stringify({ ok: false, reason: "no hardware" }) });
  assert.deepEqual(b.sw.trial(), { reason: "no hardware" });
  const c = make({ enabled: true });
  const live = c.sw.current()!;
  c.f.st.boom = true;
  for (let i = 0; i < 3; i++) live.next([disp], "a", 10);
  assert.deepEqual(c.sw.trial(), { reason: "ACCESS_LOST" });
});
