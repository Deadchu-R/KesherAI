import { test } from "node:test";
import assert from "node:assert/strict";
import { Writable } from "node:stream";
import Fastify from "fastify";
import websocket from "@fastify/websocket";
import { BrowserBridge, USER_DRIVING_MESSAGE } from "./browser-bridge.js";
import { GAME_FPS, KEYFRAME_MS, MAX_FRAME_BYTES, MIN_FRAME_WIDTH, NO_VIEW_MESSAGE, RemoteBrowserSession, WAIT_MS, WATCH_ONLY_MESSAGE, mapTap, parseInput, safeLogText, type PaneInput, type RemoteBrowserHost, type RemoteBrowserSink } from "./remote-browser.js";
import { remoteBrowserRoutes, statsLine } from "./routes/remote-browser.js";
import { markPairedDevice } from "./request-origin.js";

/** A fake pane host: records every input event (no CDP anywhere) and gives pictures the test chooses. */
function fakeHost(): RemoteBrowserHost & { calls: string[]; inputs: Array<{ tabId: number; ev: PaneInput }>; picture: string } {
  const calls: string[] = [];
  const inputs: Array<{ tabId: number; ev: PaneInput }> = [];
  const host = {
    calls,
    inputs,
    picture: "f1",
    frame: async () => ({ jpg: Buffer.from(host.picture), width: 400, height: 800 }),
    input: async (tabId: number, ev: PaneInput) => void inputs.push({ tabId, ev }),
    go: async (_id: number, url: string) => void calls.push(`go ${url}`),
    nav: async (_id: number, w: string) => void calls.push(`nav ${w}`),
  };
  return host;
}
function fakeSink(): RemoteBrowserSink & { frames: Buffer[]; messages: Array<Record<string, unknown>> } {
  const frames: Buffer[] = [];
  const messages: Array<Record<string, unknown>> = [];
  return { frames, messages, frame: (j) => void frames.push(j), message: (m) => void messages.push(m), ready: () => true };
}

test("mapTap: phone pixels (with zoom) become the page's CSS pixels", () => {
  const view = { width: 400, height: 800 };
  // No zoom: the picture is 390 px wide on the phone.
  assert.deepEqual(mapTap({ x: 195, y: 390, w: 390, h: 780 }, view), { x: 200, y: 400 });
  // Zoomed 2x: the picture is 780 px wide; the same page point is twice as far in.
  assert.deepEqual(mapTap({ x: 390, y: 780, w: 780, h: 1560 }, view), { x: 200, y: 400 });
  // Outside the picture is clamped into the page; bad input is refused.
  assert.deepEqual(mapTap({ x: -5, y: 5000, w: 390, h: 780 }, view), { x: 0, y: 799 });
  assert.equal(mapTap({ x: 1, y: 1, w: 0, h: 780 }, view), undefined);
  assert.equal(mapTap({ x: 1, y: 1, w: 390, h: 780 }, { width: 0, height: 0 }), undefined);
});

test("parseInput: only known messages, limited sizes", () => {
  assert.equal(parseInput({ type: "key", key: "F12" }), undefined);
  assert.equal(parseInput({ type: "tap", x: "1" }), undefined);
  assert.equal(parseInput({ type: "eval", code: "x" }), undefined);
  assert.equal((parseInput({ type: "text", text: "a".repeat(5000) }) as { text: string }).text.length, 2000);
  assert.deepEqual(parseInput({ type: "nav", what: "reload" }), { type: "nav", what: "reload" });
});

test("parseInput: tab and instance messages", () => {
  assert.deepEqual(parseInput({ type: "tab", op: "new" }), { type: "tab", op: "new" });
  assert.deepEqual(parseInput({ type: "tab", op: "select", id: 4 }), { type: "tab", op: "select", id: 4 });
  assert.equal(parseInput({ type: "tab", op: "close" }), undefined);
  assert.equal(parseInput({ type: "tab", op: "select", id: -1 }), undefined);
  assert.deepEqual(parseInput({ type: "instance", op: "use", id: "default" }), { type: "instance", op: "use", id: "default" });
  assert.equal(parseInput({ type: "instance", op: "delete", id: "../x" }), undefined);
  assert.deepEqual(parseInput({ type: "instance", op: "add", name: " Work ", color: "#2fbf71" }), { type: "instance", op: "add", name: "Work", color: "#2fbf71" });
  assert.deepEqual(parseInput({ type: "instance", op: "add", name: "x".repeat(99), color: "red" }), { type: "instance", op: "add", name: "x".repeat(40) });
  assert.equal(parseInput({ type: "instance", op: "rename", id: "0a1b2c3d" }), undefined);
});

test("session: taps, text (Hebrew too) and keys go to the tab as the app's own input (no debugger)", async () => {
  const host = fakeHost();
  const s = new RemoteBrowserSession(host, 1, fakeSink(), { frameMs: 60_000 });
  await s.start();
  await s.input({ type: "tap", x: 195, y: 390, w: 390, h: 780 });
  assert.deepEqual(host.inputs[0], { tabId: 1, ev: { kind: "tap", x: 200, y: 400 } });
  await s.input({ type: "scroll", x: 195, y: 390, w: 390, h: 780, dx: 0, dy: 120 });
  assert.deepEqual(host.inputs[1]?.ev, { kind: "wheel", x: 200, y: 400, dx: 0, dy: 120 });
  await s.input({ type: "text", text: "שלום pass" });
  assert.deepEqual(host.inputs[2]?.ev, { kind: "text", text: "שלום pass" });
  await s.input({ type: "key", key: "Enter" });
  assert.deepEqual(host.inputs[3]?.ev, { kind: "key", key: "Enter" });
  await s.input({ type: "go", url: "accounts.google.com" });
  assert.deepEqual(host.calls, ["go accounts.google.com"]);
  // Watching one of the model's tabs: shown, but the phone cannot act on it.
  s.switchTo(5, true);
  await assert.rejects(s.input({ type: "tap", x: 1, y: 1, w: 390, h: 780 }), (e: Error) => e.message === WATCH_ONLY_MESSAGE);
  await s.stop();
});

test("session: at most 10 frames a second, none while hidden, an unchanged picture is not sent again", async () => {
  const host = fakeHost();
  const sink = fakeSink();
  let now = 1000;
  const s = new RemoteBrowserSession(host, 1, sink, { now: () => now, frameMs: 60_000 });
  await s.start();
  now += 20;
  host.picture = "f2";
  await s.tick(); // too soon: not even captured
  now += 100;
  await s.tick();
  now += 100;
  await s.tick(); // the same picture: not sent
  assert.deepEqual(sink.frames.map(String), ["f1", "f2"]);
  assert.deepEqual(sink.messages[0], { type: "view", width: 400, height: 800 });
  await s.input({ type: "visible", on: false });
  now += 1000;
  host.picture = "f3";
  await s.tick();
  assert.equal(sink.frames.length, 2);
  await s.input({ type: "visible", on: true });
  now += 1000;
  await s.tick();
  assert.deepEqual(sink.frames.map(String), ["f1", "f2", "f3"]);
  await s.stop();
});

test("session: the game mode lowers the frame rate (the browser still works)", async () => {
  const host = fakeHost();
  const sink = fakeSink();
  let now = 1000;
  let game = true;
  const s = new RemoteBrowserSession(host, 1, sink, { now: () => now, frameMs: 60_000, fps: () => (game ? GAME_FPS : 10) });
  await s.start();
  host.picture = "f2";
  now += 150;
  await s.tick(); // 150 ms: too soon at 3 fps
  assert.deepEqual(sink.frames.map(String), ["f1"]);
  now += 200;
  await s.tick();
  assert.deepEqual(sink.frames.map(String), ["f1", "f2"]);
  game = false;
  host.picture = "f3";
  now += 120;
  await s.tick(); // back to 10 fps
  assert.deepEqual(sink.frames.map(String), ["f1", "f2", "f3"]);
  assert.equal(new RemoteBrowserSession(host, 1, sink, { fps: () => 99 }).fps(), 10);
  await s.stop();
});

test("bridge: the model keeps working in its own tab while the user drives theirs; the user's tab is refused", async () => {
  const b = new BrowserBridge();
  const seen: Array<{ action: string; args: Record<string, unknown> }> = [];
  b.attachPane(async (action, args) => (seen.push({ action, args }), action === "tabs" ? [{ id: 2, title: "", url: "", active: true }] : { ok: true }));
  b.setDriving({ device: "Phone", tabId: 1 });
  assert.deepEqual(await b.call("read", {}), { ok: true }, "no blanket refusal during a remote session");
  assert.deepEqual(await b.call("open", { url: "http://127.0.0.1:9/article" }), { ok: true }, "a chat check's page opens in the model's own tab");
  await assert.rejects(b.call("click", { tabId: 1, ref: 3 }), (e: Error) => e.message === USER_DRIVING_MESSAGE);
  await assert.rejects(b.withCdp({ tabId: 1 }, async () => 1), (e: Error) => e.message === USER_DRIVING_MESSAGE);
  assert.ok(!seen.some((c) => c.args.tabId === 1), "the user's tab never reached the pane");
  b.setDriving(undefined);
});

/** A server with the route, a fake pane with one tab, and a log that records everything. */
async function server() {
  const logged: string[] = [];
  const stream = new Writable({ write: (chunk, _e, cb) => (logged.push(String(chunk)), cb()) });
  const app = Fastify({ logger: { level: "trace", stream } });
  await app.register(websocket);
  // Stands in for auth.ts: a request with this header came with the paired phone's own key.
  app.addHook("onRequest", async (req) => {
    if (req.headers["x-test-device"]) markPairedDevice(req.raw, "My phone", "dev1");
  });
  const b = new BrowserBridge();
  // A fake pane: the user's tab 7 and the model's tab 8; tab 9 is the user's new one.
  const pane = { tabs: [{ id: 7, active: true, owner: "user", instance: "default" }, { id: 8, active: false, owner: "agent", instance: "default" }], calls: [] as Array<{ action: string; a: Record<string, unknown> }> };
  b.attachPane(async (action, a) => {
    pane.calls.push({ action, a });
    if (action === "pane-state") return { tabs: pane.tabs, instances: { list: [{ id: "default", name: "", color: "#4f8cff" }], current: "default" } };
    if (action === "pane-user-tab") return 7;
    if (action === "pane-new") return (pane.tabs.push({ id: 9, active: true, owner: "user", instance: "default" }), 9);
    if (action === "pane-frame") return { jpg: Buffer.from(`pic${a.id}`), width: 400, height: 800 };
    return true;
  });
  await remoteBrowserRoutes(app, b);
  await app.ready();
  return { app, b, pane, logged };
}

/** Opens the live view and collects its JSON messages. */
async function open(app: Awaited<ReturnType<typeof server>>["app"], headers: Record<string, string>) {
  const msgs: Array<Record<string, unknown>> = [];
  const frames: string[] = [];
  // injectWS sends the version as a number, which ws 8.23 refuses; a real client sends the text.
  app.server.prependOnceListener("upgrade", (req: { headers: Record<string, unknown> }) => void (req.headers["sec-websocket-version"] = "13"));
  const ws = await app.injectWS("/api/browser/remote?w=780", { headers }, { onInit: (w) => void w.on("message", (d: Buffer, bin: boolean) => (bin ? frames.push(String(d)) : msgs.push(JSON.parse(String(d))))) });
  const until = async (type: string) => {
    for (let i = 0; i < 100 && !msgs.some((m) => m.type === type); i++) await new Promise((r) => setTimeout(r, 10));
    return msgs.find((m) => m.type === type);
  };
  const frame = async (want: string) => {
    for (let i = 0; i < 100 && !frames.includes(want); i++) await new Promise((r) => setTimeout(r, 10));
    return frames.includes(want);
  };
  return { ws, msgs, frames, until, frame };
}

test("route: only the owner's paired phone may drive the pane; what it types is never logged", async () => {
  const { app, b, pane, logged } = await server();
  // Through a tunnel without a device key (the shared token, a stranger): refused.
  const stranger = await open(app, { "x-forwarded-for": "203.0.113.9" });
  assert.match(String((await stranger.until("error"))?.error), /paired phone/);
  assert.equal(b.driving(), undefined);
  // The paired phone: allowed (its own tab, the model goes on in its own), and text reaches the page.
  const phone = await open(app, { "x-forwarded-for": "203.0.113.9", "x-test-device": "1" });
  assert.ok(await phone.until("started"));
  assert.equal(b.driving()?.device, "My phone");
  const secret = "hunter2-סיסמה";
  phone.ws.send(JSON.stringify({ type: "text", text: secret }));
  const typed = () => pane.calls.find((c) => c.action === "pane-input" && (c.a.ev as PaneInput).kind === "text");
  for (let i = 0; i < 100 && !typed(); i++) await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(typed()?.a, { id: 7, ev: { kind: "text", text: secret } });
  // The tabs and instances reach the phone; selecting the model's tab only watches it, a new tab is the user's.
  assert.equal(((await phone.until("tabs")) as { current?: number }).current, 7);
  phone.ws.send(JSON.stringify({ type: "tab", op: "select", id: 8 }));
  for (let i = 0; i < 100 && b.driving()?.tabId !== -1; i++) await new Promise((r) => setTimeout(r, 10));
  assert.ok(!pane.calls.some((c) => c.action === "pane-select" && c.a.id === 8), "the model's tab is not brought to the front");
  phone.ws.send(JSON.stringify({ type: "tab", op: "new" }));
  for (let i = 0; i < 100 && b.driving()?.tabId !== 9; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(b.driving()?.tabId, 9);
  assert.ok(!pane.calls.some((c) => c.action === "pane-input" && c.a.id === 8), "no input ever went to the model's tab");
  phone.ws.terminate();
  for (let i = 0; i < 100 && b.driving(); i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(b.driving(), undefined);
  const everything = logged.join("\n") + JSON.stringify(b.log.last(300));
  assert.ok(!everything.includes(secret) && !everything.includes("hunter2"));
  await app.close();
});

/** Lets the session's own background ticks (keyframe after a switch or reconnect) finish. */
const settle = () => new Promise((r) => setImmediate(r));

test("session: a tab switch sends a fresh picture of the new tab at once; input reaches the new tab", async () => {
  const pictures: Record<number, string> = { 1: "tab1", 2: "tab2" };
  const host = { ...fakeHost(), frame: async (id: number) => ({ jpg: Buffer.from(pictures[id] ?? ""), width: 400, height: 800 }) };
  const sink = fakeSink();
  let now = 1000;
  const s = new RemoteBrowserSession(host, 1, sink, { now: () => now, frameMs: 60_000 });
  await s.start();
  now += 20; // sooner than 1/MAX_FPS: the switch still gets its picture at once
  s.switchTo(2);
  await settle();
  assert.deepEqual(sink.frames.map(String), ["tab1", "tab2"]);
  // A tap right after the switch is not lost (the page's size is kept) and goes to tab 2.
  await s.input({ type: "tap", x: 195, y: 390, w: 390, h: 780 });
  assert.deepEqual(host.inputs.at(-1), { tabId: 2, ev: { kind: "tap", x: 200, y: 400 } });
  await s.stop();
});

test("session: the watchdog re-sends an unchanged picture; the phone can ask for a keyframe", async () => {
  const host = fakeHost();
  const sink = fakeSink();
  let now = 1000;
  const s = new RemoteBrowserSession(host, 1, sink, { now: () => now, frameMs: 60_000 });
  await s.start();
  now += 500;
  await s.tick();
  assert.equal(sink.frames.length, 1);
  now += KEYFRAME_MS;
  await s.tick();
  assert.equal(sink.frames.length, 2);
  await s.input({ type: "keyframe" });
  await settle();
  assert.equal(sink.frames.length, 3);
  await s.stop();
});

test("session: the pane skips encoding an unchanged page; keyframes and the watchdog force a fresh JPEG", async () => {
  const forced: boolean[] = [];
  let same = false;
  const host = { ...fakeHost(), frame: async (_id: number, _w: number, force?: boolean) => (forced.push(force === true), same && !force ? { unchanged: true, width: 400, height: 800 } : { jpg: Buffer.from(`p${forced.length}`), width: 400, height: 800 }) };
  const sink = fakeSink();
  let now = 1000;
  const s = new RemoteBrowserSession(host, 1, sink, { now: () => now, frameMs: 60_000 });
  await s.start();
  assert.equal(forced[0], true, "the first picture is a keyframe");
  same = true;
  now += 500;
  await s.tick();
  assert.equal(forced.at(-1), false, "a normal tick lets the pane skip");
  assert.equal(sink.frames.length, 1, "nothing is sent for an unchanged page");
  assert.ok(sink.messages.some((m) => m.type === "view"), "the status still updates");
  now += KEYFRAME_MS;
  await s.tick();
  assert.equal(forced.at(-1), true, "the watchdog forces an encode");
  assert.equal(sink.frames.length, 2);
  await s.input({ type: "keyframe" });
  await settle();
  assert.equal(forced.at(-1), true, "the phone's keyframe forces an encode");
  assert.equal(sink.frames.length, 3);
  await s.stop();
});

test("session: an oversize frame is not sent; the next ones are captured narrower", async () => {
  const widths: number[] = [];
  const host = { ...fakeHost(), frame: async (_id: number, w: number) => (widths.push(w), { jpg: Buffer.alloc(w >= 700 ? MAX_FRAME_BYTES * 2 : 1000, w % 251), width: 400, height: 800 }) };
  const sink = fakeSink();
  let now = 1000;
  const s = new RemoteBrowserSession(host, 1, sink, { now: () => now, frameMs: 60_000, width: 1000 });
  await s.start();
  assert.equal(sink.frames.length, 0);
  now += 200;
  await s.tick();
  assert.equal(sink.frames.length, 1);
  assert.ok(sink.frames[0]!.length <= MAX_FRAME_BYTES);
  assert.ok(widths[1]! < 1000 && widths[1]! >= MIN_FRAME_WIDTH);
  assert.equal(s.takeStats().shrunk, 1);
  await s.stop();
});

test("session: a blank or missing picture tells the phone (never a silent white screen); a tap with no picture says so", async () => {
  let blank = true;
  let none = false;
  const host = { ...fakeHost(), frame: async () => (none ? undefined : { jpg: Buffer.from(blank ? "white" : "page"), width: 400, height: 800, blank }) };
  const sink = fakeSink();
  const logs: string[] = [];
  let now = 1000;
  const s = new RemoteBrowserSession(host, 1, sink, { now: () => now, frameMs: 60_000, log: (l) => logs.push(l) });
  await s.start();
  assert.deepEqual(sink.messages.filter((m) => m.type === "status"), [{ type: "status", status: "blank" }]);
  blank = false;
  now += 200;
  await s.tick();
  assert.equal(sink.messages.filter((m) => m.type === "status").at(-1)?.status, "live");
  // A new session whose tab never paints: "waiting" after WAIT_MS, and a tap is refused with a message.
  none = true;
  const sink2 = fakeSink();
  const s2 = new RemoteBrowserSession(host, 3, sink2, { now: () => now, frameMs: 60_000, log: (l) => logs.push(l) });
  await s2.start();
  await assert.rejects(s2.input({ type: "tap", x: 1, y: 1, w: 390, h: 780 }), (e: Error) => e.message === NO_VIEW_MESSAGE);
  now += WAIT_MS + 200;
  await s2.tick();
  assert.equal(sink2.messages.filter((m) => m.type === "status").at(-1)?.status, "waiting");
  assert.ok(logs.some((l) => l.includes("waiting")));
  await s.stop();
  await s2.stop();
});

test("safeLogText: addresses keep only their origin; statsLine sums up sizes only", () => {
  assert.equal(safeLogText("Could not open https://accounts.google.com/signin?code=abc#x now"), "Could not open https://accounts.google.com now");
  assert.equal(safeLogText("a\nb"), "a b");
  const line = statsLine({ frames: 30, bytes: 30 * 40 * 1024, maxBytes: 80 * 1024, empty: 1, captureErrors: 0, shrunk: 0, width: 780, status: "live" }, 30_000, 2);
  assert.match(line, /30 frames \(1\.0\/s, avg 40 KB, max 80 KB\), width 780, status live/);
  assert.match(line, /send errors 2/);
});

test("route (simulated remote session): frames after a tab switch, input to the right tab, a reconnect gets a keyframe, the main log has it", async () => {
  const lines: string[] = [];
  const orig = console.log;
  console.log = (...a: unknown[]) => void lines.push(a.map(String).join(" "));
  try {
    const { app, pane } = await server();
    const phone = await open(app, { "x-forwarded-for": "203.0.113.9", "x-test-device": "1" });
    assert.ok(await phone.frame("pic7"), "the first picture comes at once");
    phone.ws.send(JSON.stringify({ type: "tab", op: "new" }));
    assert.ok(await phone.frame("pic9"), "the new tab's picture comes right after the switch");
    phone.ws.send(JSON.stringify({ type: "tap", x: 195, y: 390, w: 390, h: 780 }));
    const tap = () => pane.calls.find((c) => c.action === "pane-input" && (c.a.ev as PaneInput).kind === "tap");
    for (let i = 0; i < 100 && !tap(); i++) await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(tap()?.a, { id: 9, ev: { kind: "tap", x: 200, y: 400 } });
    // The phone's link dropped and it reconnects: the old one is ended, the new one gets a picture at once.
    const again = await open(app, { "x-forwarded-for": "203.0.113.9", "x-test-device": "1" });
    assert.equal((await phone.until("ended"))?.reason, "replaced");
    assert.ok(await again.frame("pic7"));
    again.ws.terminate();
    for (let i = 0; i < 100 && !lines.some((l) => l.includes("session ended (closed")); i++) await new Promise((r) => setTimeout(r, 10));
    const log = lines.filter((l) => l.startsWith("[remote-browser]")).join("\n");
    assert.match(log, /session started \(paired phone, tab 7, width 780\)/);
    assert.match(log, /switched to tab 9/);
    assert.match(log, /session ended \(replaced by a newer connection\)/);
    assert.match(log, /session ended \(closed, code \d+\) after \d+ s; last: \d+ frames/);
    assert.ok(!log.includes("My phone"), "the device's name stays out of the log");
    await app.close();
  } finally {
    console.log = orig;
  }
});
