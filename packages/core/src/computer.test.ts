import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ComputerControl,
  appKind,
  easedPath,
  isSensitiveWindow,
  macModifiers,
  sendKeysCombo,
  sendKeysText,
} from "./computer.js";

function fake(front: { app: string; title: string }) {
  const done: string[] = [];
  return {
    done,
    front,
    be: {
      screenshot: async () => ({
        png: Buffer.from("png"),
        scale: 0.5,
        width: 1280,
        height: 720,
      }),
      foreground: async () => front,
      click: async (x: number, y: number) => void done.push(`click ${x},${y}`),
      move: async () => undefined,
      type: async (t: string) => void done.push(`type ${t}`),
      key: async (k: string) => void done.push(`key ${k}`),
      scroll: async () => undefined,
    },
  };
}

test("computer control: per-app approval, browsers view-only, terminals click-only, no typing in password windows, stop", async () => {
  const f = fake({ app: "notepad", title: "Untitled - Notepad" });
  const stopped: string[][] = [];
  let on = false;
  const cc = new ComputerControl(
    () => on,
    (ids) => stopped.push(ids),
    f.be,
  );
  assert.deepEqual(cc.tools("c1"), [], "no tools while it is off");
  on = true;
  const tool = (n: string) => cc.tools("c1").find((t) => t.spec.name === n)!;
  const ctx = {
    signal: new AbortController().signal,
    recordChange: () => undefined,
  };
  await assert.rejects(
    tool("computer_screenshot").run({}, ctx),
    /computer_use_app/,
  );
  await assert.rejects(tool("computer_use_app").run({ app: "KesherAI" }, ctx), /cannot be controlled/, "never KesherAI itself (scan 169)");
  await tool("computer_use_app").run({ app: "Notepad" }, ctx);
  const shot = await tool("computer_screenshot").run({}, ctx);
  assert.equal(shot.images?.[0]?.mimeType, "image/png");
  await tool("computer_click").run({ x: 100, y: 50 }, ctx);
  assert.deepEqual(
    f.done,
    ["click 200,100"],
    "screenshot coordinates are scaled back to the screen",
  );
  await tool("computer_type").run({ text: "hello" }, ctx);

  f.front.app = "chrome";
  await assert.rejects(
    tool("computer_click").run({ x: 1, y: 1 }, ctx),
    /browser/,
  );
  f.front.app = "WindowsTerminal";
  await assert.rejects(
    tool("computer_type").run({ text: "rm -rf" }, ctx),
    /terminal/,
  );
  f.front.app = "notepad";
  f.front.title = "Sign in to your account";
  await assert.rejects(
    tool("computer_type").run({ text: "secret" }, ctx),
    /password, sign-in or payment/,
  );
  f.front.app = "excel";
  f.front.title = "Book1";
  await assert.rejects(
    tool("computer_click").run({ x: 1, y: 1 }, ctx),
    /not allowed/,
  );

  cc.stop();
  assert.deepEqual(stopped, [["c1"]]);
  f.front.app = "notepad";
  await assert.rejects(
    tool("computer_click").run({ x: 1, y: 1 }, ctx),
    /pressed Stop/,
  );
  assert.ok(cc.status().log.length > 5);
});

test("helpers", () => {
  assert.equal(appKind("msedge.exe"), "view-only");
  assert.equal(appKind("explorer"), "click-only");
  assert.equal(appKind("Unity"), "full");
  for (const ide of ["Code.exe", "cursor", "devenv", "idea64", "pycharm64", "sublime_text", "WindowsTerminal"]) assert.equal(appKind(ide), "click-only", ide);
  for (const other of ["notepad", "UnrealEditor", "blender", "codecs-viewer"]) assert.equal(appKind(other), "full", other);
  assert.equal(isSensitiveWindow("PayPal Checkout"), true);
  assert.equal(isSensitiveWindow("התחברות לחשבון"), true);
  assert.equal(sendKeysCombo("ctrl+s"), "^s");
  assert.equal(sendKeysCombo("alt+f4"), "%{F4}");
  // A modifier it cannot send is refused: dropping it would type the bare key into the window in front.
  assert.throws(() => sendKeysCombo("win+r"), /"win\+r".*"win".*Nothing was pressed/);
  assert.throws(() => sendKeysCombo("ctrl+nothing+x"), /"nothing"/);
  assert.deepEqual(macModifiers("cmd+shift+t", ["cmd", "shift"]), ["command down", "shift down"]);
  assert.throws(() => macModifiers("win+r", ["win"]), /"win".*Nothing was pressed/);
  assert.equal(sendKeysText("a+b{c}\n"), "a{+}b{{}c{}}{ENTER}");
});

test("watching the screen: only while computer control is on", async () => {
  let on = false;
  const f = fake({ app: "notepad", title: "x" });
  const cc = new ComputerControl(
    () => on,
    () => undefined,
    f.be,
  );
  await assert.rejects(cc.watch(), /off/);
  on = true;
  assert.equal((await cc.watch(800)).toString(), "png");
});

test("batch, zoom, other monitors and bringing an app to the front", async () => {
  const f = fake({ app: "notepad", title: "x" });
  const zooms: number[][] = [];
  const be = {
    ...f.be,
    screenshot: async () => ({
      png: Buffer.from("png"),
      scale: 0.5,
      width: 1280,
      height: 720,
      left: -2560,
      top: 0,
    }),
    zoom: async (x: number, y: number, w: number, h: number) => (
      zooms.push([x, y, w, h]),
      { png: Buffer.from("z"), width: 400, height: 200 }
    ),
    drag: async (x1: number, y1: number, x2: number, y2: number) =>
      void f.done.push(`drag ${x1},${y1}→${x2},${y2}`),
    activate: async () => true,
  };
  const cc = new ComputerControl(
    () => true,
    () => undefined,
    be,
  );
  const tool = (n: string) => cc.tools("c1").find((t) => t.spec.name === n)!;
  const ctx = {
    signal: new AbortController().signal,
    recordChange: () => undefined,
  };
  await tool("computer_use_app").run({ app: "notepad" }, ctx);
  await assert.rejects(
    tool("computer_open_app").run({ app: "excel" }, ctx),
    /not allowed/,
  );
  assert.match(
    (await tool("computer_open_app").run({ app: "notepad" }, ctx)).output,
    /front/,
  );
  await tool("computer_screenshot").run({}, ctx);
  await tool("computer_click").run({ x: 100, y: 50 }, ctx);
  assert.equal(
    f.done.at(-1),
    "click -2360,100",
    "a monitor left of the main one",
  );
  await assert.rejects(
    tool("computer_click").run({ x: 5000, y: 50 }, ctx),
    /outside/,
  );
  const z = await tool("computer_zoom").run(
    { x: 10, y: 10, width: 100, height: 50 },
    ctx,
  );
  assert.equal(z.images?.length, 1);
  assert.deepEqual(zooms[0], [-2540, 20, 200, 100]);
  const r = await tool("computer_batch").run(
    {
      actions: [
        { action: "click", x: 10, y: 10 },
        { action: "type", text: "hi" },
        { action: "key", keys: "enter" },
        { action: "drag", x: 0, y: 0, to_x: 10, to_y: 10 },
      ],
    },
    ctx,
  );
  assert.match(r.output, /4 of 4/);
  assert.equal(r.images?.length, 1, "one screenshot at the end");
  f.front.title = "Sign in";
  const r2 = await tool("computer_batch").run(
    {
      actions: [
        { action: "click", x: 1, y: 1 },
        { action: "type", text: "pw" },
        { action: "key", keys: "enter" },
      ],
    },
    ctx,
  );
  assert.match(r2.output, /0 of 3.*sign-in, payment or final-step/);
  assert.equal(r2.isError, true);
});

test("batch: a click or key in a final-step window stops the batch; typing text and scrolling in a normal window still run", async () => {
  const f = fake({ app: "notepad", title: "Untitled - Notepad" });
  const cc = new ComputerControl(() => true, () => undefined, { ...f.be, screenshot: async () => ({ png: Buffer.from("png"), scale: 1, width: 1280, height: 720 }) });
  const tool = (n: string) => cc.tools("c1").find((t) => t.spec.name === n)!;
  const ctx = { signal: new AbortController().signal, recordChange: () => undefined };
  await tool("computer_use_app").run({ app: "notepad" }, ctx);
  const ok = await tool("computer_batch").run({ actions: [{ action: "scroll", x: 5, y: 5, amount: 2 }, { action: "type", text: "hello" }, { action: "click", x: 3, y: 3 }] }, ctx);
  assert.match(ok.output, /3 of 3/);
  f.front.title = "Confirm Delete";
  const bad = await tool("computer_batch").run({ actions: [{ action: "scroll", x: 5, y: 5, amount: 1 }, { action: "click", x: 3, y: 3 }, { action: "key", keys: "enter" }] }, ctx);
  assert.match(bad.output, /1 of 3.*final-step/);
  assert.equal(bad.isError, true);
});

test("computer_find: the local vision model's point maps to the same screen pixels computer_click uses", async () => {
  const f = fake({ app: "notepad", title: "Untitled - Notepad" });
  const { VISION_MODELS } = await import("@kesher/shared");
  const { VisionGrounder } = await import("./vision-ground.js");
  const g = new VisionGrounder(async () => ({ text: '{"point_2d": [500, 500]}' }));
  const model = VISION_MODELS[0]!;
  const cc = new ComputerControl(() => true, () => undefined, f.be, {
    uia: null,
    vision: () => ({ model: () => model, missing: () => ({ installId: "vision-model", name: model.name, sizeGb: 6.2, where: "E:" }), ground: (r) => g.ground(model, r) }),
  });
  const tool = (n: string) => cc.tools("c1").find((t) => t.spec.name === n)!;
  const ctx = { signal: new AbortController().signal, recordChange: () => undefined };
  await tool("computer_use_app").run({ app: "Notepad" }, ctx);
  const found = await tool("computer_find").run({ query: "the play icon" }, ctx);
  assert.match(found.output, /x=640, y=360.*confidence unknown/);
  await tool("computer_click").run({ x: 640, y: 360 }, ctx);
  assert.deepEqual(f.done, ["click 1280,720"]);
});

import { parseShellNumbers, parseWindowRect } from "./computer.js";

test("window places are read from PowerShell, AppleScript and xdotool output (and refused when odd)", () => {
  assert.deepEqual(parseWindowRect("100 -200 800 600 1\r\n"), { x: 100, y: -200, width: 800, height: 600 });
  assert.deepEqual(parseWindowRect("10, 20, 300, 400"), { x: 10, y: 20, width: 300, height: 400 });
  assert.equal(parseWindowRect(""), undefined);
  assert.equal(parseWindowRect("1 2 0 5"), undefined, "no size");
  assert.equal(parseWindowRect("a b c d"), undefined);
  assert.deepEqual(parseShellNumbers("WINDOW=123\nX=-5\nY=40\nWIDTH=800\nHEIGHT=600\nSCREEN=0\n"), { WINDOW: 123, X: -5, Y: 40, WIDTH: 800, HEIGHT: 600, SCREEN: 0 });
});

test("easedPath: 4-6 eased waypoints ending at the target", () => {
  const p = easedPath({ x: 0, y: 0 }, { x: 100, y: 200 });
  assert.ok(p.length >= 4 && p.length <= 6);
  assert.deepEqual(p[p.length - 1], { x: 100, y: 200 });
  assert.ok(p[0]!.x < 20, "slow start");
});

test("computer click: glides through waypoints, then asks after 15 actions", async () => {
  const f = fake({ app: "notepad", title: "Untitled - Notepad" });
  const moves: string[] = [];
  const be = { ...f.be, move: async (x: number, y: number) => void moves.push(`${x},${y}`) };
  const cc = new ComputerControl(() => true, () => undefined, be);
  const tool = (n: string) => cc.tools("c1").find((t) => t.spec.name === n)!;
  const ctx = { signal: new AbortController().signal, recordChange: () => undefined };
  await tool("computer_use_app").run({ app: "Notepad" }, ctx);
  await tool("computer_screenshot").run({}, ctx);
  await tool("computer_click").run({ x: 100, y: 50 }, ctx);
  assert.equal(moves.length, 0, "no known start: no glide");
  await tool("computer_click").run({ x: 200, y: 100 }, ctx);
  assert.ok(moves.length >= 4 && moves.length <= 6);
  for (let i = 2; i < 15; i++) await tool("computer_click").run({ x: 10, y: 10 }, ctx);
  await assert.rejects(tool("computer_click").run({ x: 10, y: 10 }, ctx), /ask the user/);
  for (let i = 0; i < 10; i++) await tool("computer_click").run({ x: 10, y: 10 }, ctx);
  cc.userSpoke("c1");
  for (let i = 0; i < 15; i++) await tool("computer_click").run({ x: 10, y: 10 }, ctx);
  await assert.rejects(tool("computer_click").run({ x: 10, y: 10 }, ctx), /ask the user/);
});

test("computer control: the person's mouse after the agent's click is seen once; Esc stops unless it is the agent's own", async () => {
  const f = fake({ app: "notepad", title: "Untitled - Notepad" });
  let cursor: [number, number] = [0, 0];
  const be = { ...f.be, cursor: async () => cursor };
  const stopped: string[][] = [];
  const cc = new ComputerControl(() => true, (ids) => stopped.push(ids), be);
  const tool = (n: string) => cc.tools("c1").find((t) => t.spec.name === n)!;
  const ctx = { signal: new AbortController().signal, recordChange: () => undefined };
  assert.equal(await cc.humanActive(), false, "no run yet: nothing to yield");
  assert.equal(cc.escState().active, false, "Esc stays the person's until computer control acts");
  await tool("computer_use_app").run({ app: "Notepad" }, ctx);
  await tool("computer_screenshot").run({}, ctx);
  await tool("computer_click").run({ x: 100, y: 50 }, ctx);
  cursor = [200, 100];
  assert.equal(await cc.humanActive(), false, "the cursor is where the agent left it");
  cursor = [600, 400];
  assert.equal(await cc.humanActive(), true, "the person moved the mouse");
  assert.equal(await cc.humanActive(), false, "the same move yields once");
  assert.equal(cc.escState().active, true);
  cc.human.escComing();
  assert.deepEqual(cc.escState(), { active: true, escPass: true });
  assert.equal(cc.escStop(), false, "the agent's own Esc does not stop the run");
  assert.equal(stopped.length, 0);
});

test("computer_batch drag: eased glide to the start before pressing, and both paths are kept for the overlay", async () => {
  const f = fake({ app: "notepad", title: "Untitled - Notepad" });
  const order: string[] = [];
  const be = {
    ...f.be,
    screenshot: async () => ({ png: Buffer.from("png"), scale: 1, width: 1280, height: 720 }),
    cursor: async () => [0, 0] as [number, number],
    move: async (x: number, y: number) => void order.push(`move ${x},${y}`),
    drag: async (x1: number, y1: number, x2: number, y2: number) => void order.push(`drag ${x1},${y1} ${x2},${y2}`),
  };
  const cc = new ComputerControl(() => true, () => undefined, be);
  const tool = (n: string) => cc.tools("c1").find((t) => t.spec.name === n)!;
  const ctx = { signal: new AbortController().signal, recordChange: () => undefined };
  await tool("computer_use_app").run({ app: "notepad" }, ctx);
  await tool("computer_screenshot").run({}, ctx);
  await tool("computer_batch").run({ actions: [{ action: "drag", x: 100, y: 100, to_x: 300, to_y: 120 }] }, ctx);
  assert.equal(order.at(-1), "drag 100,100 300,120");
  assert.equal(order.at(-2), "move 100,100");
  assert.ok(order.length >= 5, "waypoints before the drag");
  const { paths } = cc.trail.since(0);
  assert.deepEqual(paths.map((p) => p.kind), ["move", "drag"]);
  assert.deepEqual(paths[1]!.points, [{ x: 100, y: 100 }, { x: 300, y: 120 }]);
});
