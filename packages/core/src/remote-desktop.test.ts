import { test } from "node:test";
import assert from "node:assert/strict";
import { CaptureError, RemoteDesktop, hashPin, pinMatches } from "./remote-desktop.js";
import type { Backend } from "./computer.js";

test("the PIN is kept hashed; wrong PINs lock after five", () => {
  const kept = hashPin("123456");
  assert.doesNotMatch(kept, /123456/);
  assert.ok(pinMatches("123456", kept));
  assert.ok(!pinMatches("654321", kept));
  const rd = new RemoteDesktop(() => ({ enabled: true, pinHash: kept }));
  for (let i = 0; i < 5; i++) assert.throws(() => rd.start("000000", "p"), /Wrong PIN/);
  assert.throws(() => rd.start("123456", "p"), /Too many/);
});

test("off, or no PIN: no session", () => {
  assert.throws(() => new RemoteDesktop(() => ({ enabled: false, pinHash: hashPin("123456") })).start("123456", "p"), /off/);
  assert.throws(() => new RemoteDesktop(() => ({ enabled: true })).start("123456", "p"), /off/);
});

test("a session maps taps from the picture to the desktop, and ends", async () => {
  const done: string[] = [];
  const be = {
    screenshot: async () => ({ png: Buffer.from("x"), scale: 0.5, width: 960, height: 540, left: -1920, top: 0 }),
    click: async (x: number, y: number, b: string, d: boolean) => void done.push(`${b}${d ? "2" : ""} ${x},${y}`),
    type: async (t: string) => void done.push(`type ${t}`),
    key: async (k: string) => void done.push(`key ${k}`),
  } as unknown as Backend;
  const rd = new RemoteDesktop(() => ({ enabled: true, pinHash: hashPin("246810") }), () => be);
  const s = rd.start("246810", "phone");
  await assert.rejects(rd.frame("nope", 960), /ended/);
  await rd.frame(s, 960);
  await rd.input(s, { kind: "click", x: 10, y: 20 });
  await rd.input(s, { kind: "double", x: 1, y: 1 });
  await rd.input(s, { kind: "type", text: "hi" });
  await assert.rejects(rd.input(s, { kind: "key", combo: "ctrl+c; rm" }), /Unknown key/);
  assert.deepEqual(done, ["left -1900,40", "left2 -1918,2", "type hi"]);
  assert.equal(rd.status().active, true);
  rd.end();
  await assert.rejects(rd.input(s, { kind: "type", text: "x" }), /ended/);
});

test("the privacy switch stops capture at once and resumes it; input keeps working", async () => {
  let shots = 0;
  const seen: boolean[] = [];
  const be = {
    screenshot: async () => (shots++, { png: Buffer.from("x"), scale: 1, width: 10, height: 10 }),
    type: async () => undefined,
  } as unknown as Backend;
  const rd = new RemoteDesktop(() => ({ enabled: true, pinHash: hashPin("246810") }), () => be, () => undefined, { privacy: (on) => void seen.push(on) });
  assert.equal(rd.privacy(true), false, "no session: nothing to pause");
  const s = rd.start("246810", "phone");
  await rd.frame(s, 960);
  assert.equal(rd.privacy(true), true);
  assert.equal(rd.status().privacy, true);
  await assert.rejects(rd.frame(s, 960), (e: unknown) => e instanceof CaptureError && e.reason === "privacy");
  assert.equal(shots, 1, "no picture taken while privacy is on");
  assert.equal(rd.nativeTarget(s), undefined);
  assert.ok(await rd.input(s, { kind: "type", text: "x" }));
  rd.privacy(false);
  await rd.frame(s, 960);
  assert.equal(shots, 2);
  assert.deepEqual(seen, [true, false]);
  rd.privacy(true);
  rd.end();
  assert.equal(rd.status().privacy, undefined, "a new session starts unpaused");
});

test("without the PIN: the owner allows once or always; an allowed phone starts at once", async () => {
  const { deviceHash } = await import("./remote-desktop.js");
  const settings = { enabled: true, trusted: [] as Array<{ id: string; name: string; at: string }> };
  const rd = new RemoteDesktop(() => settings);
  const phone = "a1b2c3d4e5f6a7b8c9d0";
  const r = rd.request("Android", phone);
  assert.ok(r.code && !r.token);
  assert.equal(rd.poll(r.id, phone).state, "waiting");
  assert.equal(rd.poll(r.id, "someone-else-0000000").state, "gone", "only the asking phone sees the answer");
  const d = rd.decide(r.code!, "always");
  assert.ok(d && d.keep && d.keep.id === deviceHash(phone) && !d.keep.id.includes(phone));
  const p = rd.poll(r.id, phone);
  assert.equal(p.state, "approved");
  assert.ok(p.token);
  assert.equal(rd.decide(r.code!, "once"), false, "a code works once");
  settings.trusted.push(d.keep!);
  assert.ok(rd.request("Android", phone).token, "allowed for good: no asking");
  const other = rd.request("Other", "zzzzzzzzzzzzzzzzzzzz");
  rd.decide(other.code!, "deny");
  assert.equal(rd.poll(other.id, "zzzzzzzzzzzzzzzzzzzz").state, "denied");
  settings.enabled = false;
  assert.throws(() => rd.request("Android", phone), /off/);
});

test("several monitors: a tap on a monitor's picture lands on that monitor (negative and mixed-DPI offsets)", async () => {
  const done: string[] = [];
  const be = { click: async (x: number, y: number) => void done.push(`${x},${y}`), screenshot: async () => ({ png: Buffer.from("all"), scale: 0.25, width: 1120, height: 360, left: -1920, top: 0 }) } as unknown as Backend;
  const list = [
    { id: "2", index: 1, label: "left", bounds: { x: -1920, y: 240, width: 1920, height: 1200 }, input: { x: -1920, y: 240, width: 1920, height: 1200 }, scaleFactor: 1, primary: false },
    { id: "1", index: 2, label: "main", bounds: { x: 0, y: 0, width: 1707, height: 960 }, input: { x: 0, y: 0, width: 2560, height: 1440 }, scaleFactor: 1.5, primary: true },
  ];
  const captured: string[][] = [];
  const screens = {
    list: () => list,
    capture: async (w: number, ids?: string[]) => {
      captured.push(ids ?? []);
      return (ids ?? list.map((d) => d.id)).map((id) => ({ id, image: Buffer.from(id), type: "image/jpeg" as const, width: w, height: Math.round(w / 2) }));
    },
  };
  const rd = new RemoteDesktop(() => ({ enabled: true, pinHash: hashPin("246810") }), () => be, () => screens);
  const s = rd.start("246810", "phone");
  const ds = rd.displays(s);
  assert.equal(ds.displays.length, 2);
  assert.ok(ds.key);
  assert.equal(ds.default, "1", "the main monitor when nothing is saved");
  let saved = "2";
  const rd2 = new RemoteDesktop(() => ({ enabled: true, pinHash: hashPin("246810"), defaultMonitor: saved }), () => be, () => screens);
  const s2 = rd2.start("246810", "phone");
  assert.equal(rd2.displays(s2).default, "2");
  saved = "gone";
  assert.equal(rd2.displays(s2).default, "1", "a gone monitor falls back to the main one");
  // No monitor asked for: the main one; a gone one: the main one too.
  assert.equal((await rd.frame(s, 800)).display, "1");
  assert.equal((await rd.frame(s, 800, "9")).display, "1");
  const f = await rd.frame(s, 800, "2");
  assert.equal(f.display, "2");
  assert.equal(f.key, ds.key);
  assert.equal(rd.status().display, "2", "the computer's bar knows which monitor");
  assert.deepEqual(captured.at(-1), ["2"], "only the chosen monitor is captured");
  // Middle of the left monitor's picture → middle of that monitor (negative x).
  assert.equal(await rd.input(s, { kind: "click", x: 400, y: 200, d: "2", pw: 800, ph: 400 }), true);
  // Bottom-right corner of the 150 % monitor → its last physical pixel, never past it.
  await rd.input(s, { kind: "click", x: 9999, y: 9999, d: "1", pw: 800, ph: 450 });
  assert.equal(await rd.input(s, { kind: "click", x: 1, y: 1, d: "7", pw: 800, ph: 400 }), false, "a gone monitor: nothing is done");
  // "All": the whole desktop as before.
  assert.equal((await rd.frame(s, 1120, "all")).display, "all");
  await rd.input(s, { kind: "click", x: 100, y: 40 });
  assert.deepEqual(done, ["-960,840", "2559,1439", "-1520,160"]);
  // The key changes when a monitor moves.
  list[0]!.bounds = { ...list[0]!.bounds, y: 0 };
  assert.notEqual(rd.displays(s).key, ds.key);
});

test("a drag goes from the press to the release, mapped like a tap", async () => {
  const done: string[] = [];
  const be = {
    screenshot: async () => ({ png: Buffer.from("x"), scale: 0.5, width: 960, height: 540, left: 0, top: 0 }),
    drag: async (a: number, b: number, c: number, d: number) => void done.push(`drag ${a},${b} ${c},${d}`),
  } as unknown as Backend;
  const rd = new RemoteDesktop(() => ({ enabled: true, pinHash: hashPin("246810") }), () => be);
  const s = rd.start("246810", "phone");
  await rd.frame(s, 960);
  assert.equal(await rd.input(s, { kind: "drag", x: 10, y: 20, x2: 100, y2: 200 }), true);
  assert.deepEqual(done, ["drag 20,40 200,400"]);
});

test("live messages: only known, well-formed ones are read", async () => {
  const { parseLive } = await import("./routes/remote-desktop.js");
  assert.deepEqual(parseLive('{"t":"view","w":900,"d":"all","active":true}'), { t: "view", w: 900, d: "all", active: true });
  assert.equal(parseLive('{"t":"input","input":{"kind":"rm"}}'), null);
  assert.equal(parseLive('{"t":"view","d":"../x"}'), null);
  assert.deepEqual(parseLive('{"t":"retry","x":1}'), { t: "retry" }); // "Retry now": nothing else is passed on
  assert.equal(parseLive("not json"), null);
  assert.equal(parseLive('{"t":"input","input":{"kind":"move","x":1,"y":2},"id":4}')?.t, "input");
});

test("a live drag: down, move, up hold the button; without a held button the drag is made on up; the link ending lets go", async () => {
  const done: string[] = [];
  const base = { screenshot: async () => ({ png: Buffer.from("x"), scale: 1, width: 100, height: 100, left: 0, top: 0 }), move: async (x: number, y: number) => void done.push(`move ${x},${y}`) };
  const held = { ...base, mouseDown: async () => void done.push("down"), mouseUp: async () => void done.push("up") } as unknown as Backend;
  const rd = new RemoteDesktop(() => ({ enabled: true, pinHash: hashPin("246810") }), () => held);
  const s = rd.start("246810", "phone");
  await rd.frame(s, 100);
  await rd.input(s, { kind: "down", x: 5, y: 6 });
  await rd.input(s, { kind: "move", x: 20, y: 30 });
  await rd.input(s, { kind: "up", x: 40, y: 50 });
  assert.deepEqual(done, ["move 5,6", "down", "move 20,30", "move 40,50", "up"]);
  done.length = 0;
  await rd.input(s, { kind: "down", x: 1, y: 1 });
  await rd.release();
  assert.deepEqual(done, ["move 1,1", "down", "up"]);
  const plain = { ...base, drag: async (a: number, b: number, c: number, d: number) => void done.push(`drag ${a},${b} ${c},${d}`) } as unknown as Backend;
  const rd2 = new RemoteDesktop(() => ({ enabled: true, pinHash: hashPin("246810") }), () => plain);
  const s2 = rd2.start("246810", "phone");
  await rd2.frame(s2, 100);
  done.length = 0;
  await rd2.input(s2, { kind: "down", x: 1, y: 2 });
  await rd2.input(s2, { kind: "up", x: 7, y: 8 });
  assert.deepEqual(done, ["drag 1,2 7,8"]);
});

test("pictures do not keep a session alive; real input does", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  const be = { screenshot: async () => ({ png: Buffer.from("x"), scale: 1, width: 10, height: 10 }), move: async () => undefined } as unknown as Backend;
  const rd = new RemoteDesktop(() => ({ enabled: true, pinHash: hashPin("246810") }), () => be);
  const s = rd.start("246810", "phone");
  t.mock.timers.tick(14 * 60_000);
  await rd.frame(s, 100);
  t.mock.timers.tick(2 * 60_000);
  await assert.rejects(() => rd.frame(s, 100), /ended/);
  const s2 = rd.start("246810", "phone");
  t.mock.timers.tick(14 * 60_000);
  await rd.input(s2, { kind: "move", x: 1, y: 1 });
  t.mock.timers.tick(2 * 60_000);
  await rd.frame(s2, 100);
});

test("live messages: ping, keyframe and the viewer's video ability and round trip are read", async () => {
  const { parseLive } = await import("./routes/remote-desktop.js");
  assert.deepEqual(parseLive('{"t":"ping","n":12.5}'), { t: "ping", n: 12.5 });
  assert.deepEqual(parseLive('{"t":"keyframe"}'), { t: "keyframe" });
  assert.deepEqual(parseLive('{"t":"view","video":true,"rtt":99999,"active":false}'), { t: "view", active: false, video: true, rtt: 10000 });
  assert.equal(parseLive('{"t":"ping","n":"x"}'), null);
});

test("pull the focused window here and follow the cursor: only the front window moves, to the chosen monitor", async () => {
  const placed: Array<{ x: number; y: number; width: number; height: number; max: boolean }> = [];
  let fg: { rect: { x: number; y: number; width: number; height: number }; maximized: boolean } | undefined = { rect: { x: -1500, y: 400, width: 800, height: 600 }, maximized: false };
  let cursor: [number, number] | undefined = [-10, 500];
  const be = {
    foregroundRect: async () => fg,
    placeForeground: async (r: { x: number; y: number; width: number; height: number }, max: boolean) => (placed.push({ ...r, max }), true),
    cursor: async () => cursor,
  } as unknown as Backend;
  const list = [
    { id: "2", index: 1, label: "left", bounds: { x: -1920, y: 240, width: 1920, height: 1200 }, input: { x: -1920, y: 240, width: 1920, height: 1200 }, scaleFactor: 1, primary: false },
    { id: "1", index: 2, label: "main", bounds: { x: 0, y: 0, width: 1707, height: 960 }, input: { x: 0, y: 0, width: 2560, height: 1440 }, scaleFactor: 1.5, primary: true },
  ];
  const rd = new RemoteDesktop(() => ({ enabled: true, pinHash: hashPin("246810") }), () => be, () => ({ list: () => list, capture: async () => [] }));
  const s = rd.start("246810", "phone");
  assert.equal(await rd.pullWindow(s, "1"), "moved");
  assert.deepEqual(placed.at(-1), { x: 880, y: 420, width: 800, height: 600, max: false });
  assert.equal(await rd.pullWindow(s, "9"), "no-monitor");
  fg = { rect: { x: 100, y: 100, width: 800, height: 600 }, maximized: false };
  assert.equal(await rd.pullWindow(s, "1"), "here");
  fg = { rect: { x: -1920, y: 240, width: 1920, height: 1200 }, maximized: true };
  assert.equal(await rd.pullWindow(s, "1"), "moved");
  assert.deepEqual(placed.at(-1), { x: 0, y: 0, width: 2560, height: 1440, max: true });
  fg = undefined;
  assert.equal(await rd.pullWindow(s, "1"), "no-window");
  assert.equal(placed.length, 2, "nothing else was moved");
  assert.equal(await rd.cursorDisplay(s), "2");
  cursor = [100, 100];
  assert.equal(await rd.cursorDisplay(s), "1");
  cursor = [9000, 9000];
  assert.equal(await rd.cursorDisplay(s), undefined);
  cursor = undefined;
  assert.equal(await rd.cursorDisplay(s), undefined);
  await assert.rejects(() => rd.cursorDisplay("wrong-token"), /session ended/);
});

test("monitors off: a black picture is marked, no monitor is a capture error (not the end), wake nudges the mouse", async () => {
  const done: string[] = [];
  let shotFails = true;
  const be = {
    screenshot: async () => {
      if (shotFails) throw new Error("no screen");
      return { png: Buffer.from("x"), scale: 1, width: 800, height: 450 };
    },
    cursor: async () => [40, 50] as [number, number],
    move: async (x: number, y: number) => void done.push(`move ${x},${y}`),
  } as unknown as Backend;
  const one = [{ id: "1", index: 1, label: "main", bounds: { x: 0, y: 0, width: 1920, height: 1080 }, input: { x: 0, y: 0, width: 1920, height: 1080 }, scaleFactor: 1, primary: true }];
  let list = one;
  let views = 0;
  const screens = {
    list: () => list,
    capture: async (w: number) => [{ id: "1", image: Buffer.from("j"), type: "image/jpeg" as const, width: w, height: 450, dark: true }],
    viewing: () => void views++,
  };
  const rd = new RemoteDesktop(() => ({ enabled: true, pinHash: hashPin("246810") }), () => be, () => screens);
  const s = rd.start("246810", "phone");
  assert.equal((await rd.frame(s, 800)).dark, true);
  assert.equal(rd.status().screens, "off", "the chat card can say the screens are off");
  assert.equal(views, 1, "each picture tells the desktop app someone watches (keeps monitors awake)");
  list = [];
  const err = await rd.frame(s, 800).catch((e: unknown) => e);
  assert.ok(err instanceof CaptureError);
  assert.equal(err.reason, "no-display");
  assert.equal(rd.status().active, true, "the session goes on");
  assert.equal(rd.status().screens, "none");
  shotFails = false;
  assert.equal((await rd.frame(s, 800)).dark, undefined);
  assert.equal(rd.status().screens, undefined, "a lit picture clears the mark");
  assert.equal(await rd.wake(s), true);
  assert.deepEqual(done, ["move 40,50"], "the cursor stays where it was");
  await assert.rejects(rd.wake("nope"), /ended/);
});

test("nativeTarget: the monitor shown is recorded for taps and the monitors are kept awake; 'all' and no monitors are left to JPEG", () => {
  let viewing = 0;
  const mk = (id: string, primary: boolean) => ({ id, index: 1, label: id, bounds: { x: 0, y: 0, width: 800, height: 600 }, input: { x: 0, y: 0, width: 800, height: 600 }, scaleFactor: 1, primary });
  let list = [mk("a", true), mk("b", false)];
  const screens = { list: () => list, capture: async () => [], viewing: () => void viewing++ };
  const rd = new RemoteDesktop(() => ({ enabled: true, pinHash: hashPin("246810") }), () => ({}) as Backend, () => screens);
  const s = rd.start("246810", "phone");
  assert.throws(() => rd.nativeTarget("nope"), /ended/);
  assert.equal(rd.nativeTarget(s, "b")?.display, "b");
  assert.equal(rd.status().display, "b");
  assert.equal(rd.nativeTarget(s, "gone")?.display, "a", "a monitor that is gone falls back to the main one");
  assert.equal(rd.nativeTarget(s, "all"), undefined);
  assert.equal(viewing, 2);
  list = [];
  assert.equal(rd.nativeTarget(s, "a"), undefined);
});
