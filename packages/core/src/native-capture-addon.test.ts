/**
 * The selector against the really built binding (not a JS fake): napi's names, object fields and errors. Skipped unless
 * `KESHER_TEST_NATIVE_ADDON` names a `--features fake` build of native/remote-capture/node (docs/REMOTE_CAPTURE.md).
 */
import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import type { DisplayInfo } from "./displays.js";
import { NativeCaptureSwitch } from "./native-capture-switch.js";

const built = process.env.KESHER_TEST_NATIVE_ADDON;

/** The fake backend's two monitors, as the desktop app would report them. */
const display = (id: string, x: number, width: number, height: number, primary: boolean): DisplayInfo => ({
  id, index: 1, label: "", bounds: { x, y: 0, width, height }, input: { x, y: 0, width, height }, scaleFactor: 1, primary,
});

test("the built binding: the setting picks the native path or the old one", { skip: built ? false : "no built addon" }, () => {
  const dir = mkdtempSync(join(tmpdir(), "kesher-addon-"));
  // The loader takes only the app's own file name.
  const file = join(dir, "kesher-remote-capture-linux-x64.node");
  copyFileSync(resolve(built!), file);
  try {
    let on = false;
    const sw = new NativeCaptureSwitch({ enabled: () => on, env: { KESHER_NATIVE_ADDON: file }, load: createRequire(import.meta.url) });
    assert.equal(sw.current(), undefined, "off: the old path");
    on = true;
    const live = sw.current();
    assert.ok(live, sw.status().reason);
    assert.deepEqual(sw.status(), { enabled: true, forcedByEnv: false, state: "on", capture: "Fake", encoder: "Fake" });
    const list = [display("a", 0, 1920, 1080, true), display("b", -1280, 1280, 1024, false)];
    const first = live.next(list, "a", 10);
    assert.ok(first && first.key && first.codec?.startsWith("avc1.") && first.data.length > 0);
    assert.equal(live.next(list, "a", 10)?.key, false);
    const other = live.next(list, "b", 10);
    assert.deepEqual([other?.key, other?.width, other?.height], [true, 1280, 1024]);
    live.setBitrate(1500);
    live.keyframe();
    assert.equal(live.next(list, "b", 10)?.key, true);
    on = false;
    assert.equal(sw.current(), undefined, "off again: the old path");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
