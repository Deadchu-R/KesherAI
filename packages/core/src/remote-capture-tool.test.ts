import assert from "node:assert/strict";
import { test } from "node:test";
import type { MeasureResult } from "./capture-measure.js";
import { captureStatusText, measureText, remoteCaptureTools, type NativeView } from "./remote-capture-tool.js";

const n = { frames: 90, fps: 30, p50Ms: 12, p95Ms: 20, kbps: 3000, cpuPct: 4 };
const res: MeasureResult = { at: "2026-12-09T10:00:00.000Z", seconds: 10, platform: "win32", capture: "Dxgi", encoder: "MediaFoundation (X)", native: n, jpeg: { ...n, p50Ms: 70, fps: 11, cpuPct: 25, kbps: 9000 }, gpuEncodePct: 6, verdict: "native-better", notes: [] };
const view = (o: Partial<NativeView> = {}): NativeView => ({ enabled: true, forcedByEnv: false, state: "on", job: { state: "idle" }, measures: [], ...o });

test("texts: state, reason after a fall back, the numbers of a measurement", () => {
  assert.match(captureStatusText(view()), /on .*Not measured yet/);
  assert.match(captureStatusText(view({ state: "off", enabled: false })), /off \(JPEG\)/);
  assert.match(captureStatusText(view({ state: "fallback", reason: "ACCESS_LOST" })), /dropped to JPEG after three failures: ACCESS_LOST/);
  assert.match(captureStatusText(view({ state: "unavailable", reason: "the native addon is not installed" })), /cannot run here.*not installed/);
  const t = measureText(res);
  assert.match(t, /Native \(Dxgi, MediaFoundation \(X\)\): p50 12 ms, p95 20 ms, 30 fps, CPU 4%, 3000 kbps.*GPU video encode 6%/);
  assert.match(t, /JPEG: p50 70 ms/);
  assert.match(t, /Native is better/);
  assert.match(measureText({ ...res, native: undefined, nativeReason: "no hardware", verdict: "no-native" }), /Native did not run: no hardware/);
});

test("tools: status is read only; set and measure ask first; all open the remote-control card", async () => {
  const tools = remoteCaptureTools({ view: async () => view({ measures: [res] }), set: async () => view(), measure: async () => view({ measures: [res] }), now: () => 5, sleep: async () => undefined });
  assert.deepEqual(tools.map((t) => [t.spec.name, t.risk]), [["remote_capture_status", "read"], ["remote_capture_set", "write"], ["remote_capture_measure", "write"]]);
  const st = (await tools[0]!.run({}, {} as never)) as { output: string; surface: { kind: string; data: { capture: string } } };
  assert.equal(st.surface.kind, "remote-control");
  assert.equal(st.surface.data.capture, "native");
  assert.match(st.output, /Last measurement/);
});

test("remote_capture_set: only a real true or false", async () => {
  let saved: boolean | undefined;
  const tools = remoteCaptureTools({ view: async () => view(), set: async (e) => { saved = e; return view({ enabled: e, state: e ? "on" : "off" }); }, measure: async () => view() });
  const bad = (await tools[1]!.run({ enabled: "yes" }, {} as never)) as { output: string };
  assert.match(bad.output, /true or false/);
  assert.equal(saved, undefined);
  await tools[1]!.run({ enabled: true }, {} as never);
  assert.equal(saved, true);
});

test("remote_capture_measure: starts, waits for the job, answers with the numbers; refusals and failures are text", async () => {
  let t = 0;
  let polls = 0;
  const tools = remoteCaptureTools({
    view: async () => (++polls < 3 ? view({ job: { state: "running", phase: "native", startedAt: 0, seconds: 10 } }) : view({ measures: [res] })),
    set: async () => view(),
    measure: async () => view({ job: { state: "running", phase: "starting", startedAt: 0, seconds: 10 } }),
    now: () => t,
    sleep: async (ms) => void (t += ms),
  });
  const ok = (await tools[2]!.run({ seconds: 5 }, {} as never)) as { output: string };
  assert.match(ok.output, /Native is better/);
  const refused = remoteCaptureTools({ view: async () => view(), set: async () => view(), measure: async () => { throw new Error("Disconnect the phone's live view first"); } });
  assert.match(((await refused[2]!.run({}, {} as never)) as { output: string }).output, /Could not start.*Disconnect the phone/);
  const failed = remoteCaptureTools({ view: async () => view({ job: { state: "failed", error: "the screen could not be captured" } }), set: async () => view(), measure: async () => view({ job: { state: "running", phase: "jpeg", startedAt: 0, seconds: 1 } }), sleep: async () => undefined });
  assert.match(((await failed[2]!.run({}, {} as never)) as { output: string }).output, /failed: the screen could not be captured/);
});
