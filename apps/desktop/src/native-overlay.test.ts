/** Tests for the switch and the line protocol of the native (CPUI) agent status window. */
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { agentOverlayView } from "@kesher/shared";
import { frameLine, nativeOverlay, nativeOverlayPath, pressParts } from "./native-overlay.js";

const view = agentOverlayView({ enabled: true, paused: false, runs: [{ kind: "task", id: "t1", title: "כותרת\tעם טאב", executor: "Claude", startedAt: 0 }] }, 185_000);

describe("native agent overlay", () => {
  test("is off unless the variable holds a path", () => {
    assert.equal(nativeOverlayPath({}), undefined);
    assert.equal(nativeOverlayPath({ KESHER_CPUI_OVERLAY: "  " }), undefined);
    assert.equal(nativeOverlayPath({ KESHER_CPUI_OVERLAY: "C:\\x\\overlay.exe" }), "C:\\x\\overlay.exe");
  });

  test("writes one line per frame, with no stray separators", () => {
    const line = frameLine(view, "full", { x: 10.4, y: 20, width: 360, height: 86 }, true);
    assert.deepEqual(line.split("\t"), ["frame", "full", "10", "20", "360", "86", "1", view.headHe, "0", "1", "task", "t1", "כותרת עם טאב", "Claude", "3:05"]);
    assert.equal(line.includes("\n"), false);
  });

  test("reads presses and ignores other output", () => {
    assert.deepEqual(pressParts("stop\ttask\tt 1"), ["stop", "task", "t%201"]);
    assert.deepEqual(pressParts("pause"), ["pause"]);
    assert.equal(pressParts("ready"), undefined);
    assert.equal(pressParts("stop\ttask"), undefined);
  });

  test("reports a program that cannot start, once", async () => {
    let failures = 0;
    const native = nativeOverlay("/nonexistent/overlay", () => undefined, () => failures++);
    native.show("frame");
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(failures, 1);
  });

  test("does not report a program that was stopped on purpose", async () => {
    let failures = 0;
    const native = nativeOverlay(process.execPath, () => undefined, () => failures++, ["-e", "process.stdin.resume()"]);
    native.show("frame");
    native.stop();
    await new Promise((r) => setTimeout(r, 500));
    assert.equal(failures, 0);
  });

  test("ends a program that ignores its closed input", async () => {
    let pid = 0;
    const script = "process.stdin.resume(); setInterval(() => {}, 1000); process.stdout.write('stop\\ttask\\t' + process.pid + '\\n')";
    const native = nativeOverlay(process.execPath, (parts) => (pid = Number(parts[2])), () => undefined, ["-e", script]);
    native.show("frame");
    for (let i = 0; i < 100 && !pid; i++) await new Promise((r) => setTimeout(r, 50));
    assert.ok(pid);
    native.stop();
    await new Promise((r) => setTimeout(r, 3000));
    assert.throws(() => process.kill(pid, 0));
  });
});
