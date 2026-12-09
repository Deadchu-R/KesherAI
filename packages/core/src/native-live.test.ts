import assert from "node:assert/strict";
import { test } from "node:test";
import type { DisplayInfo } from "./displays.js";
import { NativeLive, loadNativeAddon, matchOutputs, type NativeAddon, type NativeOutput } from "./native-live.js";

const disp = (id: string, x: number, w: number, h: number, scale = 1, primary = false): DisplayInfo => ({
  id, index: 1, label: "", bounds: { x, y: 0, width: w, height: h }, input: { x: Math.round(x * scale), y: 0, width: Math.round(w * scale), height: Math.round(h * scale) }, scaleFactor: scale, primary,
});
const out = (id: string, x: number, width: number, height: number, primary = false): NativeOutput => ({ id, x, y: 0, width, height, primary });

/** A fake addon: records calls, frames come from a queue, `boom` makes calls throw. */
function fakeAddon(outputs: NativeOutput[]) {
  const calls: string[] = [];
  const st = { boom: false, frame: { data: Buffer.from([0, 0, 0, 1, 0x65]), key: true, codec: "avc1.42e01f" as string | null, width: 1920, height: 1080 } as { data: Buffer; key: boolean; codec: string | null; width: number; height: number } | null };
  const addon: NativeAddon = {
    apiVersion: () => 1,
    outputs: () => { if (st.boom) throw new Error("device lost"); return outputs; },
    open: (id) => void calls.push(`open ${id}`),
    nextFrame: (ms) => { calls.push(`next ${ms}`); return st.frame; },
    keyframe: () => void calls.push("key"),
    setBitrate: (k) => void calls.push(`rate ${k}`),
    close: () => void calls.push("close"),
  };
  return { addon, calls, st };
}

test("loadNativeAddon: only the app's own file names, only a complete addon of this version, never throws", () => {
  const ok = fakeAddon([]).addon;
  assert.equal(loadNativeAddon(undefined, () => ok), undefined);
  assert.equal(loadNativeAddon("/tmp/evil.node", () => ok), undefined);
  assert.equal(loadNativeAddon("C:\\app\\resources\\native\\kesher-remote-capture-win32-x64.node", () => ok), ok);
  assert.equal(loadNativeAddon("/r/native/kesher-remote-capture-linux-x64.node", () => ({ apiVersion: () => 1 })), undefined);
  assert.equal(loadNativeAddon("/r/native/kesher-remote-capture-linux-x64.node", () => ({ ...ok, apiVersion: () => 2 })), undefined);
  assert.equal(loadNativeAddon("/r/native/kesher-remote-capture-linux-x64.node", () => { throw new Error("bad dll"); }), undefined);
});

test("matchOutputs: by physical size, mixed DPI, a monitor left of the main one, equal monitors in reading order", () => {
  const displays = [disp("a", 0, 1280, 720, 1.5, true), disp("b", -1920, 1920, 1080), disp("c", 1280, 1920, 1080)];
  const outputs = [out("0.0", 0, 1920, 1080, true), out("0.1", -1920, 1920, 1080), out("0.2", 1920, 1920, 1080)];
  const m = matchOutputs(displays, outputs);
  assert.equal(m.get("b"), "0.1"); // left of main, first in reading order
  assert.equal(m.get("a"), "0.0"); // 1280x720 at 150 % is 1920x1080 in pixels
  assert.equal(m.get("c"), "0.2");
  assert.equal(m.size, 3);
});

test("matchOutputs: a monitor with no output is left out; sizes within 2 px match", () => {
  const m = matchOutputs([disp("a", 0, 2560, 1440), disp("b", 2560, 1280, 1024)], [out("x", 0, 2559, 1441)]);
  assert.deepEqual([...m], [["a", "x"]]);
});

test("NativeLive: opens the monitor once, switching reopens (keyframe comes from the addon), frames carry the codec", () => {
  const f = fakeAddon([out("0.0", 0, 1920, 1080), out("0.1", 1920, 1280, 1024)]);
  const live = new NativeLive(f.addon);
  const ds = [disp("a", 0, 1920, 1080), disp("b", 1920, 1280, 1024)];
  const u = live.next(ds, "a", 5000);
  assert.deepEqual(f.calls, ["open 0.0", "next 1000"]); // the wait is capped at 1 s
  assert.equal(u?.key, true);
  assert.equal(u?.codec, "avc1.42e01f");
  live.next(ds, "a", 10);
  live.next(ds, "b", 10);
  assert.deepEqual(f.calls.filter((c) => c.startsWith("open")), ["open 0.0", "open 0.1"]);
  assert.equal(live.current, "0.1");
  f.st.frame = null;
  assert.equal(live.next(ds, "b", 10), null); // screen did not change
  live.keyframe();
  live.setBitrate(3000);
  assert.ok(f.calls.includes("key") && f.calls.includes("rate 3000"));
  live.close();
  assert.equal(live.current, undefined);
});

test("NativeLive: a monitor with no output gives undefined (JPEG) without counting as a failure", () => {
  const f = fakeAddon([out("0.0", 0, 1920, 1080)]);
  const live = new NativeLive(f.addon, 1);
  assert.equal(live.next([disp("z", 0, 800, 600)], "z", 10), undefined);
  assert.equal(live.active, true);
});

test("NativeLive: three failures in a row drop native for good; a success in between resets the count", () => {
  const f = fakeAddon([out("0.0", 0, 1920, 1080)]);
  const live = new NativeLive(f.addon, 3);
  const ds = [disp("a", 0, 1920, 1080)];
  f.st.boom = true;
  assert.equal(live.next(ds, "a", 10), undefined);
  assert.equal(live.next(ds, "a", 10), undefined);
  f.st.boom = false;
  assert.ok(live.next(ds, "a", 10));
  f.st.boom = true;
  live.next(ds, "a", 10);
  live.next(ds, "a", 10);
  assert.equal(live.active, true);
  live.next(ds, "a", 10);
  assert.equal(live.active, false);
  assert.equal(live.reason, "device lost");
  f.st.boom = false;
  assert.equal(live.next(ds, "a", 10), undefined);
});

test("loadNativeAddonChecked says why; probeNativeAddon reads the addon's own answer", async () => {
  const { loadNativeAddonChecked, probeNativeAddon } = await import("./native-live.js");
  const ok = fakeAddon([]).addon;
  const file = "/r/native/kesher-remote-capture-win32-x64.node";
  assert.deepEqual(loadNativeAddonChecked(undefined, () => ok), { error: "the native addon is not installed" });
  assert.match((loadNativeAddonChecked(file, () => ({ ...ok, apiVersion: () => 2 })) as { error: string }).error, /version 2/);
  assert.match((loadNativeAddonChecked(file, () => { throw new Error("bad dll"); }) as { error: string }).error, /did not load \(bad dll\)/);
  assert.equal((loadNativeAddonChecked(file, () => ok) as { addon: NativeAddon }).addon, ok);
  assert.deepEqual(probeNativeAddon(ok), { ok: true, capture: "native", encoder: "hardware" }, "no probe function: taken as working");
  assert.deepEqual(probeNativeAddon({ ...ok, probe: () => JSON.stringify({ ok: true, capture: "Dxgi", encoder: "MediaFoundation (X)" }) }), { ok: true, capture: "Dxgi", encoder: "MediaFoundation (X)" });
  assert.deepEqual(probeNativeAddon({ ...ok, probe: () => JSON.stringify({ ok: false, reason: "no hardware H.264 encoder" }) }), { ok: false, reason: "no hardware H.264 encoder" });
  assert.deepEqual(probeNativeAddon({ ...ok, probe: () => "not json" }), { ok: false, reason: "the native probe failed" });
});
