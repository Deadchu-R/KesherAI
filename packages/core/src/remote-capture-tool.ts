/**
 * The chat's (and the MCP connector's) tools for the native remote capture, "Faster capture (experimental)" in
 * Settings > Computer > Remote control: `remote_capture_status` (read), `remote_capture_set` (turn it on or off) and
 * `remote_capture_measure` (run the measurement and give the numbers). They open the same "remote-control" card and
 * page as `remote_control_status`, where the switch and the Measure button are; they act through the page's own API
 * (`/api/remote-desktop/native`), so the chat, the phone and the page always agree. Setting and measuring ask the owner
 * first (risk "write"); the connector adds its own owner approval on top.
 */
import type { AgentTool } from "@kesher/agent";
import type { NativeCaptureStatus } from "./native-capture-switch.js";
import type { MeasureJobView, MeasureResult } from "./capture-measure.js";

/** What `GET /api/remote-desktop/native` answers. */
export type NativeView = NativeCaptureStatus & { job: MeasureJobView; measures: MeasureResult[] };

/** What the tools call. */
export interface RemoteCaptureDeps {
  /** The switch, the last measurements and the running job. */
  view: () => Promise<NativeView>;
  /** Saves the switch. */
  set: (enabled: boolean) => Promise<NativeView>;
  /** Starts a measurement (rejects with the reason when it cannot start). */
  measure: (seconds?: number) => Promise<NativeView>;
  /** The clock (ms) and a pause (a test moves them). */
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

/**
 * One result as short English text (numbers the model can quote).
 *
 * @param r - The measurement.
 */
export function measureText(r: MeasureResult): string {
  const row = (n: MeasureResult["jpeg"]) => `p50 ${n.p50Ms} ms, p95 ${n.p95Ms} ms, ${n.fps} fps, CPU ${n.cpuPct}%, ${n.kbps} kbps (${n.frames} pictures)`;
  const lines = [`Measured ${r.at.slice(0, 19).replace("T", " ")} UTC, ${r.seconds} s per path.`];
  lines.push(r.native ? `Native (${r.capture ?? "native"}, ${r.encoder ?? "hardware"}): ${row(r.native)}${r.gpuEncodePct !== undefined ? `; GPU video encode ${r.gpuEncodePct}%` : ""}.` : `Native did not run${r.nativeReason ? `: ${r.nativeReason}` : ""}.`);
  lines.push(`JPEG: ${row(r.jpeg)}.`);
  const v: Record<MeasureResult["verdict"], string> = { "native-better": "Native is better.", similar: "About the same.", "native-worse": "Native is worse.", "no-native": "No comparison (native did not run).", "no-data": "Not enough pictures to compare: the screen has to change while it measures (scroll a page)." };
  lines.push(v[r.verdict]);
  return lines.join(" ");
}

/**
 * The state as short English text.
 *
 * @param v - From the page's API.
 */
export function captureStatusText(v: NativeView): string {
  const head = v.state === "on" ? "Faster capture is on (GPU H.264 for one monitor at a time, JPEG when a view cannot use it)." : v.state === "fallback" ? `Faster capture dropped to JPEG after three failures: ${v.reason}. Saving the switch again tries once more.` : v.state === "unavailable" ? `Faster capture is switched on but cannot run here (JPEG): ${v.reason}.` : "Faster capture is off (JPEG).";
  const last = v.measures.at(-1);
  return `${head}${v.forcedByEnv ? " Forced on by KESHER_NATIVE_CAPTURE=1." : ""}${last ? ` Last measurement: ${measureText(last)}` : " Not measured yet."}`;
}

/**
 * The tools.
 *
 * @param d - The page's API and the clock.
 * @returns `remote_capture_status`, `remote_capture_set`, `remote_capture_measure`.
 */
export function remoteCaptureTools(d: RemoteCaptureDeps): AgentTool[] {
  const now = d.now ?? Date.now;
  const sleep = d.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const surface = (v: NativeView) => ({ kind: "remote-control", data: { at: now(), monitors: 0, capture: v.state === "on" ? "native" : "jpeg" } });
  return [
    {
      risk: "read",
      spec: {
        name: "remote_capture_status",
        description: "Shows 'Faster capture (experimental)' of remote control: whether the GPU H.264 capture for the phone's live view is on, why it fell back to JPEG when it did, and the last measurement (frame time p50/p95, fps, CPU %, GPU video-encode %, kbps, native versus JPEG). Read only.",
        inputSchema: { type: "object", properties: {} },
      },
      async run() {
        const v = await d.view();
        return { output: captureStatusText(v), surface: surface(v) };
      },
    },
    {
      risk: "write",
      spec: {
        name: "remote_capture_set",
        description: "Turns 'Faster capture (experimental)' for the phone's live view on or off (default off). On: native GPU capture and hardware H.264 when this computer has the addon and an encoder, otherwise JPEG with the reason. Saving 'on' again after a fall back to JPEG tries once more.",
        inputSchema: { type: "object", properties: { enabled: { type: "boolean", description: "true to switch on, false to switch off" } }, required: ["enabled"] },
      },
      async run(input) {
        const enabled = (input as { enabled?: unknown }).enabled;
        if (typeof enabled !== "boolean") return { output: "enabled must be true or false." };
        const v = await d.set(enabled);
        return { output: captureStatusText(v), surface: surface(v) };
      },
    },
    {
      risk: "write",
      spec: {
        name: "remote_capture_measure",
        description: "Measures the remote capture on this computer: native (GPU H.264) then JPEG, a few seconds each, with the live view's own code, and answers frame time p50/p95, fps, CPU %, GPU video-encode % and kbps for both, with a verdict. The screen must change while it runs (scroll a page), and no phone may be watching. The result is saved.",
        inputSchema: { type: "object", properties: { seconds: { type: "number", description: "seconds per path, 1 to 30, default 10" } } },
      },
      async run(input) {
        const seconds = typeof (input as { seconds?: unknown }).seconds === "number" ? (input as { seconds: number }).seconds : undefined;
        let v: NativeView;
        try {
          v = await d.measure(seconds);
        } catch (err) {
          return { output: `Could not start the measurement: ${(err as Error).message}` };
        }
        const limit = now() + ((seconds ?? 10) * 2 + 30) * 1000;
        while (v.job.state === "running" && now() < limit) {
          await sleep(1000);
          v = await d.view();
        }
        if (v.job.state === "running") return { output: "The measurement is still running; ask for the status in a little while.", surface: surface(v) };
        if (v.job.state === "failed") return { output: `The measurement failed: ${v.job.error}`, surface: surface(v) };
        const last = v.measures.at(-1);
        return { output: last ? measureText(last) : "No result was saved.", surface: surface(v) };
      },
    },
  ];
}
