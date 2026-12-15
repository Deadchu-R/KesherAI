import { execFile, spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentTool } from "@kesher/agent";

const PACKAGE = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/;
type Display = Awaited<ReturnType<typeof openVirtualDisplay>> & { adbPath: string; serial: string; owner: string };
let active: Display | undefined;
let busy = false;

/** Read the new virtual display's logical Android ID from a scrcpy server log. */
export function newDisplayId(log: string): number | undefined {
  const id = /New (?:virtual )?display[^\r\n]*\bid\s*[=:]\s*([1-9]\d*)\)/i.exec(log)?.[1];
  return id ? Number(id) : undefined;
}

/** Check the Activity Manager dump for the requested package on the selected display. */
export function appOnDisplay(activities: string, id: number, pkg: string): boolean {
  const displays = activities.split(/^\s*Display #(\d+)\b/m);
  const index = displays.findIndex((value, i) => i % 2 === 1 && value === String(id));
  return index !== -1 && (displays[index + 1] ?? "").split(/\r?\n/).some((line) =>
    line.includes("ActivityRecord{") && line.includes(` ${pkg}/`));
}

function openVirtualDisplay(
  adbPath: string,
  serial: string,
  decorations: boolean,
  signal: AbortSignal,
) {
  const child = spawn("scrcpy", [
    "--serial", serial, "--new-display", "--no-audio", "--no-control",
    ...(decorations ? [] : ["--no-vd-system-decorations"]),
  ], { env: { ...process.env, ADB: adbPath }, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  return new Promise<{ id: number; child: typeof child }>((resolve, reject) => {
    let settled = false;
    let log = "";
    const finish = (error?: Error, id?: number) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      if (id !== undefined) {
        resolve({ id, child });
      } else {
        child.kill();
        reject(error);
      }
    };
    const abort = () => finish(new Error("Display start cancelled."));
    const timer = setTimeout(() => finish(new Error(`Timed out waiting for scrcpy's display ID. ${log.trim()}`)), 15_000);
    const read = (chunk: Buffer) => {
      if (settled) return;
      log = (log + chunk.toString()).slice(-4000);
      const id = newDisplayId(log);
      if (id !== undefined) finish(undefined, id);
    };
    child.stdout.on("data", read);
    child.stderr.on("data", read);
    child.on("error", (error) => finish(error));
    child.once("close", () => finish(new Error(`scrcpy closed before creating a display. ${log.trim()}`)));
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
  });
}

function runDisplayCommand(bin: string, args: string[], signal: AbortSignal, env?: NodeJS.ProcessEnv) {
  return new Promise<Buffer>((resolve, reject) => {
    execFile(bin, args, { env, signal, windowsHide: true, encoding: "buffer", timeout: 20_000, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) reject(new Error(stderr.toString().trim() || error.message));
      else resolve(stdout);
    });
  });
}

async function startDisplay(adbPath: string, owner: string, pkg: string, decorations: boolean, signal: AbortSignal) {
  const serial = (await runDisplayCommand(adbPath, ["-d", "get-serialno"], signal)).toString().trim();
  if (!serial || serial === "unknown") throw new Error("Connect one authorized USB Android device.");
  let display;
  try {
    display = await openVirtualDisplay(adbPath, serial, decorations, signal);
  } catch (error) {
    if (!decorations || signal.aborted || (error as NodeJS.ErrnoException).code === "ENOENT") throw error;
    decorations = false;
    display = await openVirtualDisplay(adbPath, serial, false, signal);
  }
  const { child, id } = display;
  child.once("close", () => {
    if (active?.child === child) active = undefined;
  });
  try {
    const result = (await runDisplayCommand(adbPath, [
      "-s", serial, "shell", "am", "start", "-W", "--display", String(id), "--activity-new-task", "--activity-multiple-task",
      "-a", "android.intent.action.MAIN", "-c", "android.intent.category.LAUNCHER", "-p", pkg,
    ], signal)).toString();
    if (!/^Status: ok\s*$/m.test(result) || /^(?:Error|Warning):/m.test(result)) throw new Error(result.trim());
    const activities = await runDisplayCommand(adbPath, ["-s", serial, "shell", "dumpsys", "activity", "activities"], signal);
    if (!appOnDisplay(activities.toString(), id, pkg)) throw new Error(`Android did not place ${pkg} on virtual display ${id}.`);
    if (child.exitCode !== null || child.signalCode !== null) throw new Error("The virtual display closed during launch.");
    active = { ...display, adbPath, serial, owner };
    return { output: `Launched ${pkg} on virtual display ${id}${decorations ? "" : " with system decorations disabled"}.` };
  } catch (error) {
    child.kill();
    throw error;
  }
}

async function captureDisplay(display: Display, signal: AbortSignal) {
  // Android screencap can be limited to physical displays. Capture scrcpy's stream
  // for this Android display ID and decode a frame locally.
  const dir = await mkdtemp(join(tmpdir(), "kesher-android-display-"));
  const record = join(dir, "capture.mkv");
  try {
    await runDisplayCommand("scrcpy", [
      "--serial", display.serial, `--display-id=${display.id}`, "--no-playback",
      "--no-audio", "--no-control", "--no-downsize-on-error", "--time-limit=1", `--record=${record}`,
    ], signal, { ...process.env, ADB: display.adbPath });
    const png = await runDisplayCommand("ffmpeg", [
      "-nostdin", "-loglevel", "error", "-i", record, "-frames:v", "1", "-f", "image2pipe", "-vcodec", "png", "pipe:1",
    ], signal);
    if (!png.length) throw new Error("The virtual display did not produce a frame.");
    return { output: `Screenshot of virtual display ${display.id}.`, images: [{ mimeType: "image/png", data: png.toString("base64") }] };
  } finally {
    // Fixed filename in our own temporary directory. Retry briefly if a cancelled process is releasing it.
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}

const ACTION_ARGS = {
  tap: ["x", "y"],
  swipe: ["x", "y", "end_x", "end_y"],
  keyevent: ["keycode"],
} as const;

/** Build the tool for a chat to launch and interact with its USB Android virtual display. */
export function androidVirtualDisplayTool(owner: string, getAdbPath: () => Promise<string>): AgentTool {
  return {
    risk: "exec",
    spec: {
      name: "android_virtual_display",
      description: "Control an app on a separate display on a USB Android device using a local scrcpy with --new-display support. Start by package, capture a screenshot (requires local FFmpeg), tap or swipe in screenshot pixels, send an Android numeric keycode, and stop when finished. The virtual display stays open between calls while the scrcpy window is open.",
      inputSchema: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["start", "capture", "tap", "swipe", "keyevent", "stop"] },
          package: { type: "string", description: "Installed app package for start." },
          no_system_decorations: { type: "boolean", description: "Start without virtual display system decorations. Also tried automatically if scrcpy cannot create the display." },
          x: { type: "integer" }, y: { type: "integer" },
          end_x: { type: "integer" }, end_y: { type: "integer" },
          keycode: { type: "integer" },
        },
        required: ["action"],
      },
    },
    preview: async (input) => input.action === "start"
      ? `Start ${String(input.package)} on an Android virtual display`
      : `Android virtual display action: ${String(input.action)}`,
    run: async (input, ctx) => {
      if (busy) return { output: "Another Android display operation is running.", isError: true };
      const signal = ctx?.signal ?? new AbortController().signal;
      busy = true;
      try {
        const action = input.action;
        if (action === "start") {
          if (active) throw new Error("An Android virtual display is already open. Stop it from its chat or close its scrcpy window.");
          const pkg = typeof input.package === "string" ? input.package.trim() : "";
          if (!PACKAGE.test(pkg)) throw new Error("Provide an Android package name, for example com.example.app.");
          return await startDisplay(await getAdbPath(), owner, pkg, input.no_system_decorations !== true, signal);
        }
        const display = active;
        if (!display || display.owner !== owner || display.child.killed || display.child.exitCode !== null || display.child.signalCode !== null) {
          throw new Error("Start an Android virtual display in this chat first.");
        }
        if (action === "stop") {
          const closed = new Promise<void>((resolve) => display.child.once("close", resolve));
          if (!display.child.kill()) throw new Error("Could not stop scrcpy. Close its window to release the display.");
          await closed;
          return { output: `Stopped virtual display ${display.id}.` };
        }
        if (action === "capture") return await captureDisplay(display, signal);
        if (action !== "tap" && action !== "swipe" && action !== "keyevent") throw new Error("Unknown Android display action.");
        const values = ACTION_ARGS[action].map((name) => {
          const value = input[name];
          if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0 || value > 2147483647) {
            throw new Error(`${name} must be a non-negative Android integer.`);
          }
          return String(value);
        });
        const result = (await runDisplayCommand(display.adbPath, [
          "-s", display.serial, "shell", "input", "-d", String(display.id), action, ...values,
        ], signal)).toString().trim();
        if (result) throw new Error(result);
        return { output: `Sent ${action} to virtual display ${display.id}.` };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return { output: message.slice(0, 1800), isError: true };
      } finally {
        busy = false;
      }
    },
  };
}
