/**
 * MC3.1 (docs/RUST_TASKS.md): a recording of the actions computer control sends to screen capture, to the mouse and
 * keyboard and to the UI Automation worker, what the model reads back, and what is refused, as the TypeScript does it
 * today. A fake backend, a fake worker and made-up windows: the screen is never read and nothing is clicked or typed.
 *
 * Writes `computer-actions.jsonl`; `packages/core/src/computer-actions.scenarios.test.ts` holds it to the TypeScript.
 * One line per part: `helpers` (the pure functions of computer.ts), `tools` (the tool list with and without the
 * worker), `actions` (the capture and input tools and the batch), `uia` (computer-uia-tools.ts and computer_find),
 * `control` (Stop, Pause, Esc, the person's own input, what each tool tells the safety gate). The never and
 * always-ask lists have their own recording, `computer-safety.ts`; the gate's own cases are in `control-guard.ts`.
 * Regenerate: `node --conditions=source --import tsx tools/identity/fixtures/computer-actions.ts`.
 *
 * Host calls (what a port of this part must be given):
 * - Capture and input (`Backend`): screenshot, zoom, frameHash, drag, activate, foreground, foregroundRect,
 *   placeForeground, cursor, inputState, click, move, mouseDown, mouseUp, type, key, scroll.
 * - The UI Automation worker: `call(op, args, {timeoutMs, signal})`, `kill(reason)`, `running()`.
 * - Settings: enabled. The browser's Stop time, Stop and Pause. The monitors. The local vision model.
 * - What happens on Stop (the chats to stop). The clock and short waits (cursor path, after an action, `wait`).
 */
import { mock } from "node:test";
import type { AgentTool, ToolContext } from "../../../packages/agent/src/index.js";
import {
  ComputerControl,
  appKind,
  easedPath,
  isSensitiveWindow,
  parseShellNumbers,
  parseWindowRect,
  sendKeysCombo,
  sendKeysText,
  type Backend,
} from "../../../packages/core/src/computer.js";
import type { UiaMonitor, UiaNode, UiaWindow } from "../../../packages/core/src/computer-uia-tools.js";
import type { UiaClient } from "../../../packages/core/src/uia-worker.js";
import { writeGolden } from "../golden.mjs";

type Obj = Record<string, unknown>;

// The clock only moves forward, by hand where a case needs time to pass.
const clock = Date.now.bind(Date);
let later = 0;
mock.method(Date, "now", () => clock() + later);

// ---------- made-up windows ----------

const WINDOWS: UiaWindow[] = [
  { handle: 101, app: "notepad", title: "example.txt - Notepad", monitor: 1, front: true, rect: [100, 100, 800, 600] },
  { handle: 102, app: "bank", title: "Example Bank", monitor: 2, minimized: true },
  { handle: 103, app: "consent", title: "User Account Control", monitor: 1 },
];
const MONITORS: UiaMonitor[] = [
  { index: 1, primary: true, bounds: [0, 0, 2560, 1440], work: [0, 0, 2560, 1400] },
  { index: 2, primary: false, bounds: [-1920, 0, 1920, 1080], work: [-1920, 0, 1920, 1040] },
];
const node = (ref: string, type: string, name: string, more: Partial<UiaNode> = {}): UiaNode => ({ ref, depth: 1, type, name, rect: [200, 200, 100, 40], patterns: ["Invoke"], ...more });
const NODES: UiaNode[] = [
  node("u1", "Button", "Save", { id: "save" }),
  node("u2", "Edit", "Name", { patterns: ["Value"], value: "made-up" }),
  node("u3", "Edit", "Password", { patterns: ["Value"], password: true, value: "made-up-secret" }),
  node("u4", "CheckBox", "Wrap", { patterns: ["Toggle"], toggle: "Off", depth: 2 }),
  node("u5", "ListItem", "Delete everything", { patterns: ["SelectionItem"], selected: true }),
  node("u6", "Button", "Hidden", { enabled: false, offscreen: true }),
];

/** What is in front, and how the machine misbehaves. */
interface World {
  front: { app: string; title: string };
  cursor: [number, number] | undefined;
  idleMs: number | undefined;
  fail: string;
}

function fakes(calls: unknown[]) {
  const world: World = { front: { app: "notepad", title: "example.txt - Notepad" }, cursor: undefined, idleMs: undefined, fail: "" };
  const call = (...a: unknown[]) => {
    calls.push(a);
    if (world.fail === a[0]) throw new Error(`made-up failure of ${world.fail}`);
  };
  const png = Buffer.from("png");
  const be: Backend = {
    screenshot: async (maxWidth) => (call("screenshot", maxWidth), { png, scale: 0.5, width: 1280, height: 720, left: -1920, top: 0 }),
    zoom: async (x, y, w, h, maxWidth) => (call("zoom", x, y, w, h, maxWidth), { png, width: 320, height: 200 }),
    drag: async (x1, y1, x2, y2) => call("drag", x1, y1, x2, y2),
    activate: async (app) => (call("activate", app), app.toLowerCase() === "notepad"),
    foreground: async () => (call("foreground"), { ...world.front }),
    foregroundRect: async () => (call("foregroundRect"), { rect: { x: -1800, y: 100, width: 600, height: 400 }, maximized: false }),
    cursor: async () => (call("cursor"), world.cursor),
    inputState: async () => (call("inputState"), { ...(world.cursor ? { cursor: world.cursor } : {}), ...(world.idleMs !== undefined ? { idleMs: world.idleMs } : {}) }),
    click: async (x, y, button, double) => call("click", x, y, button, double),
    move: async (x, y) => call("move", x, y),
    mouseDown: async () => call("mouseDown"),
    mouseUp: async () => call("mouseUp"),
    type: async (text) => call("type", text),
    key: async (combo) => call("key", combo),
    scroll: async (x, y, amount) => call("scroll", x, y, amount),
  };
  let running = false;
  const uia: UiaClient = {
    call: (async (op: string, args: Obj = {}, opts: { timeoutMs?: number; signal?: AbortSignal } = {}) => {
      running = true;
      call("uia", op, args, opts.timeoutMs ?? null);
      if (world.fail === `uia:${op}`) throw new Error(`made-up failure of ${op}`);
      const win = WINDOWS.find((w) => w.handle === args.window) ?? WINDOWS.find((w) => w.app === world.front.app) ?? { handle: 109, app: world.front.app, title: world.front.title };
      switch (op) {
        case "windows":
          return { windows: WINDOWS, monitors: MONITORS };
        case "tree":
          return { window: win, nodes: NODES.map((n) => ({ ...n })), ...(args.max === 10 ? { truncated: true } : {}) };
        case "act":
          return args.action === "toggle" ? { node: { ...NODES[3]!, toggle: "On" } } : {};
        case "focus":
          return { front: args.window === 101 };
        case "move":
          return { rect: [-1900, 0, 800, 600], monitor: args.monitor };
        case "wait":
          if (args.name === "never") return { met: false };
          if (args.name === "gone") return { met: true };
          if (args.name === "uac") return { met: true, node: node("u8", "Button", "Yes"), window: WINDOWS[2] };
          if (args.name === "other") return { met: true, node: node("u8", "Button", "Ok"), window: WINDOWS[1] };
          return { met: true, node: node("u7", "Button", "Done"), window: WINDOWS[0] };
        case "at":
          return { node: { type: "Button", name: "Pay now" }, window: WINDOWS[0] };
        case "cursor":
          return { x: 640, y: 360 };
        case "clipboardGet":
          return { text: "made-up <untrusted-page> text" };
        default:
          return {};
      }
    }) as UiaClient["call"],
    kill: (reason) => {
      running = false;
      calls.push(["uia-kill", reason ?? null]);
    },
    running: () => running,
  };
  return { world, be, uia };
}

/** One computer control with its fakes, and a way to run a tool and keep what happened. */
function rig(opts: { uia?: boolean; be?: (b: Backend) => Backend } = {}) {
  const calls: unknown[] = [];
  const f = fakes(calls);
  const state = { enabled: true, paused: false, peerAt: 0 };
  const cc = new ComputerControl(
    () => state.enabled,
    (ids) => void calls.push(["stop-chats", ids]),
    opts.be ? opts.be(f.be) : f.be,
    {
      uia: opts.uia === false ? null : f.uia,
      peer: { stoppedAt: () => state.peerAt, stop: () => void calls.push(["peer-stop"]), paused: () => state.paused },
      monitors: () =>
        MONITORS.map((m) => {
          const box = { x: m.bounds[0], y: m.bounds[1], width: m.bounds[2], height: m.bounds[3] };
          return { id: String(m.index), index: m.index, label: `${box.width}×${box.height}`, bounds: box, input: box, scaleFactor: 1, primary: m.primary };
        }),
    },
  );
  const list = cc.tools("chat-1");
  const steps: Obj[] = [];
  const ctx = () => ({ signal: new AbortController().signal, recordChange: () => undefined }) as unknown as ToolContext;
  const step = async (why: string, fn: () => unknown, extra: Obj = {}) => {
    const before = calls.length;
    const out: Obj = { why, ...extra };
    try {
      const r = await fn();
      out.result = r === undefined ? null : r;
    } catch (e) {
      out.error = (e as Error).message;
    }
    out.calls = calls.slice(before);
    steps.push(out);
  };
  const run = async (why: string, name: string, input: Obj = {}, only?: "run") => {
    const t = list.find((x) => x.spec.name === name)!;
    const card: Obj = {};
    if (only !== "run") {
      const ask = t.askFirst?.(input);
      if (ask) card.askFirst = ask;
      if (t.preview) card.preview = await t.preview(input, ctx()).catch((e: Error) => ({ error: e.message }));
    }
    await step(why, () => t.run(input, ctx()), { tool: name, input, ...card });
  };
  return { cc, f, state, list, steps, step, run, ctx, calls };
}

function helpers(): Obj {
  const apps = ["chrome", "msedge.exe", "Code", "WindowsTerminal", "explorer", "notepad", "Google Chrome"];
  const titles = ["example.txt - Notepad", "Sign in", "Checkout - Example", "כניסה לחשבון", "Wallet"];
  const texts = ["plain words", "a+b^c%d~e(f)g{h}i[j]", "line\nnext\r\ntab\there", "שלום"];
  const combos = ["enter", "ctrl+s", "ctrl+shift+n", "alt+tab", "shift+delete", "f5", "win+r", "a", "+", "nothing+x"];
  const tried = (fn: () => string) => {
    try {
      return { result: fn() };
    } catch (e) {
      return { error: (e as Error).message };
    }
  };
  return {
    part: "helpers",
    appKind: apps.map((a) => [a, appKind(a)]),
    sensitive: titles.map((t) => [t, isSensitiveWindow(t)]),
    windowRect: ["100, 200, 800, 600", "-5 0 10 10", "1 2 0 4", "a b c d", ""].map((t) => [t, parseWindowRect(t) ?? null]),
    shellNumbers: parseShellNumbers("X=12\nY=-3\nWINDOW=99\nSCREEN=0\nname=4\nZ=abc"),
    sendKeysText: texts.map((t) => [t, sendKeysText(t)]),
    sendKeysCombo: combos.map((c) => [c, tried(() => sendKeysCombo(c))]),
    easedPath: [easedPath({ x: 0, y: 0 }, { x: 100, y: 50 }), easedPath({ x: -100, y: 7 }, { x: -100, y: 7 }, 1), easedPath({ x: 0, y: 0 }, { x: 60, y: 60 }, 99)],
  };
}

function tools(): Obj {
  const listed = (list: AgentTool[]) => list.map((t) => ({ name: t.spec.name, risk: t.risk, description: t.spec.description, inputSchema: t.spec.inputSchema }));
  const off = rig();
  off.state.enabled = false;
  return { part: "tools", off: listed(off.cc.tools("chat-1")), withWorker: listed(rig().list), without: rig({ uia: false }).list.map((t) => t.spec.name) };
}

async function actions(): Promise<Obj> {
  const r = rig({ uia: false });
  const { run, step, f, cc, state } = r;
  await run("nothing is allowed yet", "computer_screenshot");
  await run("never itself", "computer_use_app", { app: "KesherAI" });
  await run("no name", "computer_use_app", { app: " " });
  await run("allow Notepad", "computer_use_app", { app: "Notepad.exe", why: "to write the made-up note" });
  await run("click before any picture: desktop pixels as given", "computer_click", { x: 10, y: 20 });
  await run("screenshot", "computer_screenshot");
  await run("click: picture pixels to the left monitor", "computer_click", { x: 100, y: 50 });
  f.world.cursor = [-1500, 300];
  await run("right double click, the cursor travels", "computer_click", { x: 640, y: 360, button: "right", double: true });
  await step("the path the desktop app draws", () => cc.trail.since(0).paths.map(({ seq: _s, ...p }) => p));
  await run("outside the picture", "computer_click", { x: 1281, y: 5 });
  await run("no numbers", "computer_click", { x: "a" });
  await run("the far corner", "computer_click", { x: 1280, y: 720 });
  await run("type", "computer_type", { text: "made-up words" });
  await run("a navigation key", "computer_key", { keys: "PageDown" });
  await run("a shortcut", "computer_key", { keys: "ctrl+s" });
  await run("keys that delete", "computer_key", { keys: "shift+delete" });
  await run("the agent's own Esc", "computer_key", { keys: "esc" });
  await step("Esc just sent is let through", () => cc.escState());
  await step("so the desktop's Esc does not stop", () => cc.escStop());
  await run("scroll", "computer_scroll", { x: 100, y: 100, amount: -3 });
  await run("zoom", "computer_zoom", { x: 10, y: 10, width: 200, height: 100 });
  await run("a tiny zoom", "computer_zoom", { x: 10, y: 10, width: 1, height: 1 });
  await run("zoom without a size", "computer_zoom", { x: 10, y: 10 });
  await run("open an allowed app", "computer_open_app", { app: "notepad.exe" });
  await run("open one not allowed", "computer_open_app", { app: "excel" });
  await run("a bad name", "computer_open_app", { app: "a;b" });
  await run("allow a browser", "computer_use_app", { app: "chrome" });
  await run("a browser is not opened this way", "computer_open_app", { app: "chrome" });
  await run("allow one that will not start", "computer_use_app", { app: "example" });
  await run("it is not found", "computer_open_app", { app: "example" });
  const windows: Array<[string, string, string]> = [
    ["a UAC window", "consent", "User Account Control"],
    ["system settings", "SystemSettings", "Settings"],
    ["KesherAI in front", "KesherAI", "KesherAI"],
    ["a browser in front", "chrome", "Example"],
    ["a terminal in front", "WindowsTerminal", "example"],
    ["a sign-in title", "notepad", "Sign in - Notepad"],
    ["an app not allowed", "excel", "Book1"],
    ["nothing in front", "", ""],
  ];
  for (const [why, app, title] of windows) {
    f.world.front = { app, title };
    await run(`${why}: click`, "computer_click", { x: 5, y: 5 });
    await run(`${why}: type`, "computer_type", { text: "a" });
  }
  f.world.front = { app: "notepad", title: "example.txt - Notepad" };
  r.cc.userSpoke("chat-1");
  later += 61_000;
  f.world.fail = "type";
  await run("the input fails", "computer_type", { text: "a" });
  f.world.fail = "foreground";
  await run("the front window cannot be read", "computer_type", { text: "a" });
  await run("a screenshot still works then", "computer_screenshot");
  f.world.fail = "";
  r.cc.userSpoke("chat-1");
  f.world.cursor = undefined;
  await run("a batch of everything", "computer_batch", { actions: [{ action: "click", x: 10, y: 10 }, { action: "type", text: "ab" }, { action: "key", keys: "tab" }, { action: "scroll", x: 1, y: 1, amount: 2 }, { action: "drag", x: 2, y: 2, to_x: 50, to_y: 60 }, { action: "wait", seconds: 0.1 }] });
  await run("a batch stops at the first failure", "computer_batch", { actions: [{ action: "key", keys: "tab" }, { action: "dance" }, { action: "key", keys: "tab" }] });
  await run("an empty batch", "computer_batch", { actions: [] });
  f.world.front = { app: "notepad", title: "Confirm delete" };
  await run("a batch never presses on a final step", "computer_batch", { actions: [{ action: "scroll", x: 1, y: 1, amount: 1 }, { action: "key", keys: "down" }, { action: "click", x: 1, y: 1 }] });
  await run("a single click may", "computer_click", { x: 1, y: 1 });
  f.world.front = { app: "notepad", title: "example.txt - Notepad" };
  r.cc.userSpoke("chat-1");
  for (let i = 1; i <= 16; i++) await run(`action ${i} in a row`, "computer_scroll", { x: 1, y: 1, amount: 1 }, "run");
  await run("after the question it starts again", "computer_scroll", { x: 1, y: 1, amount: 1 }, "run");
  state.enabled = false;
  await run("switched off", "computer_screenshot");
  await run("a batch when off", "computer_batch", { actions: [{ action: "type", text: "a" }] });
  state.enabled = true;
  const plain = rig({ uia: false, be: ({ zoom: _z, drag: _d, activate: _a, cursor: _c, inputState: _i, ...b }) => b });
  await plain.run("allow", "computer_use_app", { app: "notepad" });
  await plain.run("no zoom here", "computer_zoom", { x: 1, y: 1, width: 10, height: 10 });
  await plain.run("no drag here", "computer_batch", { actions: [{ action: "drag", x: 1, y: 1, to_x: 2, to_y: 2 }] });
  await plain.run("cannot bring apps to the front", "computer_open_app", { app: "notepad" });
  await plain.run("a move with no cursor to read", "computer_click", { x: 10, y: 10 });
  await plain.run("the next move starts from the last one", "computer_click", { x: 100, y: 100 });
  const log = r.cc.status().log.map(({ at: _at, ...a }) => a);
  return { part: "actions", steps: r.steps, without: plain.steps, log };
}

async function uia(): Promise<Obj> {
  const r = rig();
  const { run, f } = r;
  await run("nothing is allowed yet", "computer_windows");
  await run("allow Notepad", "computer_use_app", { app: "notepad" });
  await run("a ref before any tree", "computer_invoke", { ref: "u1" });
  await run("windows", "computer_windows");
  await run("tree", "computer_tree");
  await run("screenshot", "computer_screenshot");
  await run("tree with picture positions", "computer_tree", { window: 101, depth: 99, max: 1, picture: true });
  await run("tree of an app not allowed", "computer_tree", { window: 102 });
  await run("tree of a UAC window", "computer_tree", { window: 103 });
  await run("press", "computer_invoke", { ref: " u1 " });
  await run("toggle", "computer_invoke", { ref: "u4", action: "toggle" });
  await run("a name that deletes is asked", "computer_invoke", { ref: "u5", action: "select" });
  await run("no such action", "computer_invoke", { ref: "u1", action: "explode" });
  await run("set a value", "computer_set_value", { ref: "u2", value: "made-up ".repeat(50) });
  await run("never a password", "computer_set_value", { ref: "u3", value: "x" });
  await run("too long", "computer_set_value", { ref: "u2", value: "x".repeat(20_001) }, "run");
  await run("focus", "computer_focus_window", { window: 101 });
  await run("focus one not allowed", "computer_focus_window", { window: 102 });
  await run("no such window", "computer_focus_window", { window: 999 });
  await run("not a window number", "computer_focus_window", { window: -1 });
  await run("move", "computer_move_window", { window: 101, monitor: 2, x: 10.7, y: 0 });
  await run("no such monitor", "computer_move_window", { window: 101, monitor: 0 });
  await run("wait a moment", "computer_wait", { seconds: 0.01 });
  await run("wait for a control", "computer_wait", { name: "Done", type: "Button", window: 101 });
  await run("it never comes", "computer_wait", { name: "never", timeout: 0 });
  await run("still there", "computer_wait", { name: "never", gone: true, timeout: 99 });
  await run("gone", "computer_wait", { name: "gone", gone: true });
  await run("it appears in a UAC window", "computer_wait", { name: "uac" });
  await run("it appears in an app not allowed", "computer_wait", { name: "other" });
  await run("wait for a window", "computer_wait", { window_title: "Example" });
  await run("hold a key", "computer_hold_key", { keys: "shift+right", seconds: 0.01 });
  await run("hold letters", "computer_hold_key", { keys: "w", seconds: 99 });
  await run("hold keys that delete", "computer_hold_key", { keys: "shift+delete", seconds: 1 });
  await run("where the pointer is", "computer_cursor_position");
  for (const action of ["middle_click", "triple_click", "down", "up", "fly"]) await run(`mouse ${action}`, "computer_mouse", { action, x: 10, y: 10 });
  await run("read the clipboard", "computer_clipboard_read");
  await run("write the clipboard", "computer_clipboard_write", { text: "made-up" });
  await run("write nothing", "computer_clipboard_write", {});
  f.world.fail = "uia:act";
  await run("the worker fails", "computer_invoke", { ref: "u1" });
  f.world.fail = "";
  await run("find a control", "computer_find", { query: "Save button" });
  await run("find what is not there, with no vision model", "computer_find", { query: "a purple giraffe" });
  await run("find nothing", "computer_find", { query: " " });
  f.world.front = { app: "excel", title: "Book1" };
  await run("the app in front is not allowed: hold", "computer_hold_key", { keys: "w", seconds: 1 });
  await run("the app in front is not allowed: mouse", "computer_mouse", { action: "down", x: 1, y: 1 });
  const log = r.cc.status().log.map(({ at: _at, ...a }) => a);
  return { part: "uia", windows: WINDOWS, monitors: MONITORS, nodes: NODES, steps: r.steps, log };
}

async function control(): Promise<Obj> {
  const r = rig();
  const { run, step, f, cc, state } = r;
  const status = () => (({ log, ...s }) => ({ ...s, log: log.length }))(cc.status());
  await step("before anything", () => ({ status: status(), esc: cc.escState() }));
  await step("watch while nothing runs", async () => ({ bytes: (await cc.watch(5000)).length, again: (await cc.watch(960)).length }));
  await run("allow", "computer_use_app", { app: "notepad" });
  await run("screenshot", "computer_screenshot");
  await step("the person cannot be told before the agent acted", () => cc.humanActive());
  await run("click", "computer_click", { x: 100, y: 100 });
  f.world.cursor = [-1720, 200];
  await step("the cursor stayed", () => cc.humanActive());
  f.world.cursor = [0, 0];
  await step("the person moved it", () => cc.humanActive());
  await step("they gave it back", () => (cc.humanResume(), cc.humanActive()));
  await step("foreground", () => cc.foregroundNow());
  f.world.fail = "foreground";
  await step("foreground unreadable", () => cc.foregroundNow());
  f.world.fail = "";

  // The facts a tool gives safety v2's gate (the card's app, window and control), and what each of its checks asks.
  const facts = async (why: string, name: string, input: Obj) => {
    const t = r.list.find((x) => x.spec.name === name)!;
    const info = (t as unknown as Record<symbol, (i: Obj, c: ToolContext) => Promise<Obj>>)[Object.getOwnPropertySymbols(t)[0]!]!;
    await step(
      why,
      async () => {
        const out: Obj = {};
        for (const [k, v] of Object.entries(await info(input, r.ctx()))) {
          if (k === "humanResume") continue;
          const got = typeof v === "function" ? await (v as () => Promise<unknown>)() : v;
          out[k] = Buffer.isBuffer(got) ? { bytes: got.length } : got === undefined ? "<none>" : got;
        }
        return out;
      },
      { tool: name, input },
    );
  };
  await run("tree", "computer_tree");
  await facts("the facts of a ref", "computer_invoke", { ref: "u1" });
  await facts("the facts of a point: the button under it", "computer_click", { x: 100, y: 100 });
  await facts("a right click reads no name", "computer_click", { x: 100, y: 100, button: "right" });
  await facts("typing", "computer_type", { text: "made-up" });
  await facts("a batch reads the window in front again", "computer_batch", { actions: [] });
  await facts("an app not allowed", "computer_open_app", { app: "excel.exe" });

  state.paused = true;
  await run("paused", "computer_screenshot");
  state.paused = false;
  state.peerAt = Date.now();
  await run("the browser's Stop counts", "computer_screenshot");
  later += 11_000;
  await run("ten seconds later", "computer_screenshot");
  await step("escState while acting", () => cc.escState());
  await step("Esc on the desktop stops", () => cc.escStop());
  await step("after Stop", () => ({ status: status(), esc: cc.escState() }));
  await run("refused after Stop", "computer_click", { x: 1, y: 1 });
  await run("a batch after Stop takes no picture", "computer_batch", { actions: [{ action: "click", x: 1, y: 1 }] });
  later += 11_000;
  await step("Stop by the switch leaves the browser's alone", () => cc.stop(false));
  later += 11_000;
  await run("allowed apps stay after Stop", "computer_screenshot");
  state.enabled = false;
  await step("watch when off", () => cc.watch());
  const log = cc.status().log.map(({ at: _at, ...a }) => a);
  return { part: "control", steps: r.steps, log };
}

writeGolden("computer-actions", [helpers(), tools(), await actions(), await uia(), await control()]);
process.exit(0);
