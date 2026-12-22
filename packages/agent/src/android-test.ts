import { join } from "node:path";
import type { AgentTool } from "./tools.js";
import { runShell } from "./shell.js";
import { resolveForTool } from "./workspace.js";

/**
 * Android-app checks on the PC through ApkStart (an optional side tool, never a core dependency):
 * install an APK, launch it, take a screenshot, tap, type. ApkStart runs Google's emulator with its
 * own adb server on port 5044.
 */

/** Port of ApkStart's own adb server. */
export const APKSTART_ADB_PORT = "5044";

const ACTIONS = ["status", "install", "launch", "screenshot", "tap", "type", "key"] as const;
type Action = (typeof ACTIONS)[number];

const PACKAGE_RE = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z0-9_]+)+$/;
const SAFE_TEXT_RE = /^[A-Za-z0-9 .,:;@_\-+=/?!#]+$/;
const KEY_RE = /^(KEYCODE_[A-Z0-9_]+|\d{1,3})$/;
/** Remote-device file the screenshot goes to before it is pulled. */
const REMOTE_SHOT = "/sdcard/kesher-shot.png";

/**
 * Where ApkStart.exe is: `KESHER_APKSTART_DIR` if set, else `<base>\KesherAI\tools\apkstart`.
 *
 * @param env - Environment variables.
 */
export function apkStartExe(env: Record<string, string | undefined> = process.env): string {
  const dir = env.KESHER_APKSTART_DIR || join(env.KESHER_TOOLS_DIR || "E:\\KesherAI\\tools", "apkstart");
  return join(dir, "ApkStart.exe");
}

/**
 * The command line for one action.
 *
 * @param action - What to do.
 * @param input - The tool input (`apk`/`package`/`x`/`y`/`text`/`key`); `apk` and `out` must already be absolute paths.
 * @param exe - Path of ApkStart.exe.
 * @returns The command, or throws on a missing or unsafe value.
 */
export function androidCommand(action: Action, input: { apk?: string; package?: string; x?: number; y?: number; text?: string; key?: string; out?: string }, exe: string): string {
  const adb = "adb";
  const pkg = () => {
    if (!input.package || !PACKAGE_RE.test(input.package)) throw new Error("package must be an Android package name like com.example.app.");
    return input.package;
  };
  switch (action) {
    case "status":
      return `${adb} devices`;
    case "install": {
      if (!input.apk || /["`$&|<>^%]/.test(input.apk)) throw new Error("apk must be a plain path to an .apk file.");
      return `"${exe}" "${input.apk}"`;
    }
    case "launch":
      return `"${exe}" --launch ${pkg()}`;
    case "screenshot": {
      if (!input.out || /["`$&|<>^%]/.test(input.out)) throw new Error("A plain output path is needed.");
      return `${adb} shell screencap -p ${REMOTE_SHOT} && ${adb} pull ${REMOTE_SHOT} "${input.out}"`;
    }
    case "tap": {
      const { x, y } = input;
      if (!Number.isInteger(x) || !Number.isInteger(y) || x! < 0 || y! < 0 || x! > 10_000 || y! > 10_000) throw new Error("tap needs whole numbers x and y (pixels).");
      return `${adb} shell input tap ${x} ${y}`;
    }
    case "type": {
      const text = input.text ?? "";
      if (!text || text.length > 500 || !SAFE_TEXT_RE.test(text)) throw new Error("text must be 1-500 plain characters (letters, digits, spaces and . , : ; @ _ - + = / ? ! #).");
      return `${adb} shell input text "${text.replace(/ /g, "%s")}"`;
    }
    case "key": {
      if (!input.key || !KEY_RE.test(input.key)) throw new Error("key must be like KEYCODE_BACK or a number.");
      return `${adb} shell input keyevent ${input.key}`;
    }
  }
}

export const androidAppTool: AgentTool = {
  risk: "exec",
  spec: {
    name: "android_app",
    description:
      "Test an Android app (like the KesherAI phone app) on this PC with ApkStart, an optional side tool (Android 14 emulator, own adb server on port 5044). Actions: status (is the emulator up), install (apk = path of the .apk), launch (package), screenshot (out = png path in the project), tap (x, y), type (text), key (e.g. KEYCODE_BACK). If ApkStart is not installed, say so and ask the user; do not install it unasked.",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: [...ACTIONS] },
        apk: { type: "string" },
        package: { type: "string" },
        out: { type: "string", description: "Where to save the screenshot (default android-shot.png in the project)." },
        x: { type: "number" },
        y: { type: "number" },
        text: { type: "string" },
        key: { type: "string" },
      },
      required: ["action"],
    },
  },
  async preview(input) {
    return `Android test (${String(input.action)}): ${[input.apk, input.package, input.text, input.key].filter(Boolean).join(" ")}`.trim();
  },
  async run(input, ctx) {
    const action = String(input.action ?? "") as Action;
    if (!ACTIONS.includes(action)) throw new Error(`action must be one of: ${ACTIONS.join(", ")}.`);
    const cwd = ctx.workspace ?? process.cwd();
    const arg: Parameters<typeof androidCommand>[1] = {
      package: input.package === undefined ? undefined : String(input.package),
      x: input.x === undefined ? undefined : Number(input.x),
      y: input.y === undefined ? undefined : Number(input.y),
      text: input.text === undefined ? undefined : String(input.text),
      key: input.key === undefined ? undefined : String(input.key),
    };
    if (action === "install") arg.apk = await resolveForTool(ctx.workspace, ctx.extraRoots ?? [], String(input.apk ?? ""));
    if (action === "screenshot") arg.out = await resolveForTool(ctx.workspace, ctx.extraRoots ?? [], String(input.out ?? "android-shot.png"));
    const exe = apkStartExe();
    const cmd = androidCommand(action, arg, exe);
    const r = await runShell(cmd, cwd, action === "install" || action === "launch" ? 300_000 : 60_000, ctx.signal, undefined, { ...(ctx.env ?? {}), ANDROID_ADB_SERVER_PORT: APKSTART_ADB_PORT });
    const tail = r.output.trim().split(/\r?\n/).slice(-15).join("\n");
    if (r.code !== 0) {
      const hint = /not recognized|not found|cannot find/i.test(r.output) ? `\nApkStart or adb was not found (expected ${exe}). It is an optional side tool; ask the user to install it.` : "";
      throw new Error(`android_app ${action} failed:\n${tail}${hint}`);
    }
    return { output: action === "screenshot" ? `Saved screenshot: ${arg.out}\n${tail}` : tail || "OK" };
  },
};
