import { test } from "node:test";
import assert from "node:assert/strict";
import { Writable } from "node:stream";
import Fastify from "fastify";
import websocket from "@fastify/websocket";
import { BrowserBridge, USER_DRIVING_MESSAGE } from "./browser-bridge.js";
import type { CdpTransport } from "./cdp.js";
import { RemoteBrowserSession, mapTap, parseInput, type RemoteBrowserHost, type RemoteBrowserSink } from "./remote-browser.js";
import { remoteBrowserRoutes } from "./routes/remote-browser.js";
import { markPairedDevice } from "./request-origin.js";

/** A fake tab: records every CDP command and lets the test send events. */
function fakeTab() {
  const sent: Array<{ method: string; params?: Record<string, unknown> }> = [];
  let listener: ((m: string, p: Record<string, unknown>) => void) | undefined;
  const transport: CdpTransport = {
    send: async (method, params) => {
      sent.push({ method, params });
      if (method === "Page.getLayoutMetrics") return { cssLayoutViewport: { clientWidth: 400, clientHeight: 800 } };
      if (method === "Page.captureScreenshot") return { data: Buffer.from("shot").toString("base64") };
      return {};
    },
    onEvent: (fn) => ((listener = fn), () => (listener = undefined)),
  };
  const frame = (sessionId: number) => listener?.("Page.screencastFrame", { sessionId, data: Buffer.from(`f${sessionId}`).toString("base64"), metadata: { deviceWidth: 400, deviceHeight: 800 } });
  return { sent, transport, frame };
}

function fakeHost(t: CdpTransport): RemoteBrowserHost & { calls: string[] } {
  const calls: string[] = [];
  return { calls, transport: () => t, painted: (_id, fn) => fn(), go: async (_id, url) => void calls.push(`go ${url}`), nav: async (_id, w) => void calls.push(`nav ${w}`) };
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

test("session: taps, text (Hebrew too) and keys go to the tab", async () => {
  const tab = fakeTab();
  const host = fakeHost(tab.transport);
  const s = new RemoteBrowserSession(host, 1, fakeSink(), { fallbackMs: 60_000 });
  await s.start();
  tab.frame(1);
  await new Promise((r) => setImmediate(r));
  await s.input({ type: "tap", x: 195, y: 390, w: 390, h: 780 });
  const press = tab.sent.find((c) => c.params?.type === "mousePressed");
  assert.equal(press?.params?.x, 200);
  assert.equal(press?.params?.y, 400);
  await s.input({ type: "text", text: "שלום pass" });
  assert.deepEqual(tab.sent.find((c) => c.method === "Input.insertText")?.params, { text: "שלום pass" });
  await s.input({ type: "key", key: "Enter" });
  assert.equal(tab.sent.find((c) => c.method === "Input.dispatchKeyEvent")?.params?.text, "\r");
  await s.input({ type: "go", url: "accounts.google.com" });
  assert.deepEqual(host.calls, ["go accounts.google.com"]);
  await s.stop();
  assert.ok(tab.sent.some((c) => c.method === "Page.stopScreencast"));
});

test("session: at most 10 frames a second, none while the phone's view is hidden, every frame acknowledged", async () => {
  const tab = fakeTab();
  const sink = fakeSink();
  let now = 1000;
  const s = new RemoteBrowserSession(fakeHost(tab.transport), 1, sink, { now: () => now, fallbackMs: 60_000 });
  await s.start();
  assert.ok(tab.sent.some((c) => c.method === "Page.startScreencast"));
  tab.frame(1);
  now += 20;
  tab.frame(2); // too soon: dropped
  now += 100;
  tab.frame(3);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(sink.frames.map(String), ["f1", "f3"]);
  assert.equal(tab.sent.filter((c) => c.method === "Page.screencastFrameAck").length, 3);
  assert.deepEqual(sink.messages[0], { type: "view", width: 400, height: 800 });
  await s.input({ type: "visible", on: false });
  assert.ok(tab.sent.some((c) => c.method === "Page.stopScreencast"));
  now += 1000;
  tab.frame(4); // one already on its way: not sent while hidden
  await new Promise((r) => setImmediate(r));
  assert.equal(sink.frames.length, 2);
  await s.input({ type: "visible", on: true });
  assert.equal(tab.sent.filter((c) => c.method === "Page.startScreencast").length, 2);
  await s.stop();
});

test("bridge: the model's browser tools are refused while the user drives the pane", async () => {
  const b = new BrowserBridge();
  b.attachPane(async () => []);
  b.setDriving({ device: "Phone", tabId: 1 });
  await assert.rejects(b.call("read", {}), (e: Error) => e.message === USER_DRIVING_MESSAGE);
  await assert.rejects(b.withCdp({}, async () => 1), (e: Error) => e.message === USER_DRIVING_MESSAGE);
  b.setDriving(undefined);
  assert.deepEqual(await b.call("tabs", {}), []);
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
  const tab = fakeTab();
  b.attachPane(async (action) => (action === "pane-state" ? { tabs: [{ id: 7, active: true }] } : true));
  b.attachCdpTab(7, tab.transport);
  await remoteBrowserRoutes(app, b);
  await app.ready();
  return { app, b, tab, logged };
}

/** Opens the live view and collects its JSON messages. */
async function open(app: Awaited<ReturnType<typeof server>>["app"], headers: Record<string, string>) {
  const msgs: Array<Record<string, unknown>> = [];
  const ws = await app.injectWS("/api/browser/remote?w=780", { headers }, { onInit: (w) => void w.on("message", (d: Buffer, bin: boolean) => !bin && msgs.push(JSON.parse(String(d)))) });
  const until = async (type: string) => {
    for (let i = 0; i < 100 && !msgs.some((m) => m.type === type); i++) await new Promise((r) => setTimeout(r, 10));
    return msgs.find((m) => m.type === type);
  };
  return { ws, msgs, until };
}

test("route: only the owner's paired phone may drive the pane; what it types is never logged", async () => {
  const { app, b, tab, logged } = await server();
  // Through a tunnel without a device key (the shared token, a stranger): refused.
  const stranger = await open(app, { "x-forwarded-for": "203.0.113.9" });
  assert.match(String((await stranger.until("error"))?.error), /paired phone/);
  assert.equal(b.driving(), undefined);
  // The paired phone: allowed, the model is held off, and text reaches the page.
  const phone = await open(app, { "x-forwarded-for": "203.0.113.9", "x-test-device": "1" });
  assert.ok(await phone.until("started"));
  assert.equal(b.driving()?.device, "My phone");
  const secret = "hunter2-סיסמה";
  phone.ws.send(JSON.stringify({ type: "text", text: secret }));
  for (let i = 0; i < 100 && !tab.sent.some((c) => c.method === "Input.insertText"); i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(tab.sent.find((c) => c.method === "Input.insertText")?.params?.text, secret);
  phone.ws.terminate();
  for (let i = 0; i < 100 && b.driving(); i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(b.driving(), undefined);
  const everything = logged.join("\n") + JSON.stringify(b.log.last(300));
  assert.ok(!everything.includes(secret) && !everything.includes("hunter2"));
  await app.close();
});
