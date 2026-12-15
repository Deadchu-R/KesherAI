import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import websocket from "@fastify/websocket";
import Fastify from "fastify";
import type { KesherServices } from "../services.js";
import { phoneRoutes } from "./phones.js";

test("logcat streams filtered, redacted rows and an independently extracted crash", { timeout: 8000 }, async (t) => {
  const app = Fastify();
  t.after(() => app.close());
  await app.register(websocket);
  const output = new PassThrough().setEncoding("utf8");
  await phoneRoutes(app, {} as KesherServices, async (signal) => {
    signal.addEventListener("abort", () => output.destroy(), { once: true });
    return output;
  });
  await app.ready();

  const frames: Array<{ type: string; lines?: string[]; report?: string }> = [];
  const ready = new EventEmitter();
  const ws = await app.injectWS("/api/phones/logcat?pid=42&tag=App&level=W&regex=ready", {}, {
    onInit: (client) => client.on("message", (data: Buffer) => {
      const frame = JSON.parse(String(data)) as typeof frames[number];
      frames.push(frame);
      if (frame.type === "lines") ready.emit("lines");
    }),
  });
  const stopped = once(output, "close", { signal: AbortSignal.timeout(6500) });
  try {
    const sample = "example".repeat(2);
    const received = once(ready, "lines", { signal: AbortSignal.timeout(4000) });
    output.write("12-15 12:00:00.000 42 1 E AndroidRuntime: FATAL EXCEPTION: main\n" +
      `12-15 12:00:00.001 42 1 E AndroidRuntime: token=${sample}\n` +
      "12-15 12:00:00.002 42 1 E Other: ready\n" +
      "12-15 12:00:00.003 43 1 E App: ready\n" +
      "12-15 12:00:00.004 42 1 I App: ready\n" +
      "12-15 12:00:00.005 42 1 W App: starting\n" +
      "12-15 12:00:00.006 42 1 W App: rea");
    await new Promise<void>((resolve) => setImmediate(resolve));
    output.write(`dy token=${sample}\n`);
    await received.catch(() => assert.fail(`No logcat rows arrived. Frame types: ${frames.map((frame) => frame.type).join(", ")}`));
    assert.deepEqual(frames.flatMap((frame) => frame.lines ?? []), ["12-15 12:00:00.006 42 1 W App: ready token=…"]);
    assert.match(frames.find((frame) => frame.type === "crash")?.report ?? "", /FATAL EXCEPTION: main[\s\S]*token=…/);
    assert.ok(!JSON.stringify(frames).includes(sample));
  } finally {
    ws.terminate();
  }
  await stopped;
});
