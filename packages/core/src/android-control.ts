import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { systemAdb } from "./android-phone.js";

const SERIAL = /^[a-zA-Z0-9_.:[\]-]{1,128}$/;
const KEYS = new Set(["BACK", "HOME", "APP_SWITCH", "ENTER", "DEL", "DPAD_UP", "DPAD_DOWN", "DPAD_LEFT", "DPAD_RIGHT", "PASTE"]);
const RECORD_SECONDS = 180;

/** Runs an argument-vector command and keeps binary stdout separate from diagnostics. */
export function androidExec(bin: string, args: string[], timeout = 15_000): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { encoding: "buffer", windowsHide: true, timeout, maxBuffer: 64 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error?.code === "ENOENT") reject(new Error("ADB was not found. Android SDK Platform-Tools are required."));
      else if (error) reject(new Error(stderr.toString().trim() || (typeof error.code === "number" ? stdout.toString().trim() : "") || "ADB command failed."));
      else resolve(stdout);
    });
  });
}

/** Quotes one argument for Android's shell. ADB joins the arguments to its shell service. */
export const androidQuote = (value: string): string => "'" + value.replaceAll("'", "'\\''") + "'";

/** Lists only online devices that explicitly authorized this ADB host. */
export async function androidDevices(): Promise<string[]> {
  const output = await androidExec(await systemAdb(), ["devices"]);
  return output.toString().split(/\r?\n/).flatMap((line) => {
    const [serial = "", state] = line.trim().split(/\s+/);
    return state === "device" && SERIAL.test(serial) ? [serial] : [];
  });
}

/** Pins every action to the requested Android transport. */
export async function androidDevice(serial: string) {
  if (!SERIAL.test(serial) || serial.startsWith("-")) throw new Error("Invalid Android device.");
  const bin = await systemAdb();
  return {
    bin, serial,
    run: (args: string[], timeout?: number) => androidExec(bin, ["-s", serial, ...args], timeout),
  };
}

/** The ADB executable and runner for one explicitly selected device. */
export type AndroidDevice = Awaited<ReturnType<typeof androidDevice>>;

function integer(value: unknown, min: number, max: number): string {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max)
    throw new Error("Invalid Android input coordinates or duration.");
  return String(value);
}

/** Translates a constrained control request into ADB input arguments. */
export function androidInput(action: Record<string, unknown>): string[] {
  if (action.kind === "key" && typeof action.key === "string" && KEYS.has(action.key))
    return ["input", "keyevent", "KEYCODE_" + action.key];
  if (action.kind === "tap" || action.kind === "swipe") {
    const start = [integer(action.x, 0, 16383), integer(action.y, 0, 16383)];
    if (action.kind === "tap") return ["input", "tap", ...start];
    return ["input", "swipe", ...start, integer(action.toX, 0, 16383), integer(action.toY, 0, 16383), integer(action.ms, 50, 2000)];
  }
  throw new Error("Unknown Android input action.");
}

/** Uses Android key events for printable ASCII that adb input text can encode unambiguously. */
export function androidAscii(text: string): string[] | undefined {
  if (!/^[ -~]+$/.test(text) || text.includes("%s")) return undefined;
  return ["input", "text", androidQuote(text.replaceAll(" ", "%s"))];
}

/** Stages uploaded bytes under a generated host path and installs or pushes to Downloads. */
export async function androidTransfer(device: AndroidDevice, name: string, data: Buffer): Promise<{ installed: boolean; path?: string }> {
  if (!name.trim() || Buffer.byteLength(name) > 240 || /[/\\]/.test(name) ||
      Array.from(name).some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127) || name === "." || name === "..")
    throw new Error("Invalid file name.");
  const installed = /\.apk$/i.test(name);
  const dir = await mkdtemp(join(tmpdir(), "kesher-android-"));
  try {
    const local = join(dir, installed ? "upload.apk" : "upload");
    await writeFile(local, data);
    if (installed) {
      await device.run(["install", "-r", local], 180_000);
      return { installed };
    }
    const path = "/sdcard/Download/" + name;
    const staged = "/sdcard/Download/.kesher-" + randomUUID();
    await device.run(["shell", "mkdir -p /sdcard/Download"]);
    try {
      await device.run(["push", local, staged], 180_000);
      await device.run(["shell", "mv -fT " + staged + " " + androidQuote(path)]);
    } catch (error) {
      await device.run(["shell", "rm", "-f", staged]).catch(() => undefined);
      throw error;
    }
    return { installed, path };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

type Recording = { device: AndroidDevice; path: string; state: "recording" | "ready" | "failed"; error?: string; done: Promise<void> };

/** Owns one bounded screenrecord process per selected device and serves its completed MP4. */
export class AndroidRecordings {
  private readonly recordings = new Map<string, Recording>();

  /** Returns the recording state for the device. */
  status(serial: string) {
    const { state, error } = this.recordings.get(serial) ?? { state: "idle", error: undefined };
    return { state, error };
  }

  /** Starts a recording which Android finalizes automatically after three minutes. */
  async start(device: AndroidDevice) {
    const previous = this.recordings.get(device.serial);
    if (previous?.state === "recording") throw new Error("A recording is already running.");
    const path = "/data/local/tmp/kesher-record-" + randomUUID();
    const recording: Recording = {
      device, path, state: "recording",
      done: device.run(["shell", `echo $$ > ${path}.pid; exec screenrecord --time-limit ${RECORD_SECONDS} ${path}.mp4`], (RECORD_SECONDS + 20) * 1000)
        .then(() => { recording.state = "ready"; }, (error: Error) => {
          recording.state = "failed";
          recording.error = error.message;
        }),
    };
    this.recordings.set(device.serial, recording);
    if (previous) await this.remove(previous);
    return this.status(device.serial);
  }

  /** Signals the specific screenrecord process and waits for the MP4 to be finalized. */
  async stop(serial: string) {
    const recording = this.recordings.get(serial);
    if (!recording || recording.state !== "recording") return this.status(serial);
    const { device, path } = recording;
    await device.run(["shell", `for i in 1 2 3 4 5; do
      if [ -s ${path}.pid ]; then
        pid=$(cat ${path}.pid)
        if tr '\\000' ' ' < /proc/$pid/cmdline 2>/dev/null | grep -Fq ' ${path}.mp4 '; then kill -INT "$pid"; exit $?; fi
      fi
      sleep 1
    done; exit 1`], 7000).catch((error: unknown) => {
      if (recording.state === "recording") throw error;
    });
    await recording.done;
    return this.status(serial);
  }

  /** Returns a ready recording's ADB source. */
  source(serial: string) {
    const recording = this.recordings.get(serial);
    if (recording?.state !== "ready") throw new Error("The recording is not ready.");
    return { device: recording.device, path: recording.path + ".mp4" };
  }

  private async remove({ device, path }: Recording) {
    await device.run(["shell", "rm", "-f", path + ".pid", path + ".mp4"]).catch(() => undefined);
  }
}
