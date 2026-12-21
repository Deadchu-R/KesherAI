import { once } from "node:events";
import { test } from "node:test";
import assert from "node:assert/strict";
import websocket from "@fastify/websocket";
import Fastify from "fastify";
import { KokoroHebrew, kokoroHebrewChunks } from "../kokoro-hebrew.js";
import type { KesherServices } from "../services.js";
import { speechRoutes } from "./speech.js";

test("Kokoro splits Hebrew sentences and bounds long inputs", () => {
  assert.deepEqual(kokoroHebrewChunks("  שלום, מה שלומך? טוב מאוד.  "), ["שלום, מה שלומך?", "טוב מאוד."]);
  const long = "ש".repeat(5000);
  const chunks = kokoroHebrewChunks(long);
  assert.equal(chunks.join(""), long.slice(0, 4000));
  assert.ok(chunks.every((chunk) => chunk.length <= 280));
});

test("the Hebrew socket stays off until selected and streams queued WAV chunks in order", async (t) => {
  const app = Fastify();
  t.after(() => app.close());
  await app.register(websocket);
  const speech = { ttsHebrew: "system" };
  const s = { paths: { engines: "." }, config: { speech }, f5Hebrew: { stop() {} }, saveConfig: async () => {} };
  await speechRoutes(app, s as unknown as KesherServices);
  const url = "/api/speech/tts/hebrew/stream";
  let installed = false;
  t.mock.method(KokoroHebrew.prototype, "installed", () => installed);
  const select = () => app.inject({ method: "PUT", url: "/api/speech/tts/hebrew", payload: { engine: "kokoro" } });
  assert.equal((await select()).statusCode, 409);
  let off: Promise<unknown[]> | undefined;
  await app.injectWS(url, {}, { onInit: (socket) => { off = once(socket, "close"); } });
  assert.ok(off);
  assert.equal((await off)[0], 1008);
  assert.equal(speech.ttsHebrew, "system");

  installed = true;
  assert.equal((await select()).statusCode, 200);
  let signal: AbortSignal | undefined;
  t.mock.method(KokoroHebrew.prototype, "speak", async function* (text: string, stop: AbortSignal) {
    assert.equal(text, "שלום.");
    signal = stop;
    yield Buffer.from("first WAV");
    yield Buffer.from("second WAV");
  });
  const frames: string[] = [];
  const ws = await app.injectWS(url, {}, { onInit: (socket) => {
    socket.on("message", (data: Buffer, binary: boolean) => {
      assert.ok(binary);
      frames.push(String(data));
    });
  } });
  const closed = once(ws, "close");
  ws.send("שלום.");
  assert.equal((await closed)[0], 1000);
  assert.deepEqual(frames, ["first WAV", "second WAV"]);
  assert.ok(signal);
});

test("closing the Hebrew socket cancels an active utterance", async (t) => {
  const app = Fastify();
  t.after(() => app.close());
  await app.register(websocket);
  const s = { paths: { engines: "." }, config: { speech: { ttsHebrew: "kokoro" } } };
  await speechRoutes(app, s as unknown as KesherServices);
  const { promise: cancelled, resolve } = Promise.withResolvers<void>();
  t.mock.method(KokoroHebrew.prototype, "speak", async function* (_text: string, stop: AbortSignal) {
    stop.addEventListener("abort", () => resolve(), { once: true });
    yield Buffer.from("first WAV");
    await cancelled;
  });
  const ws = await app.injectWS("/api/speech/tts/hebrew/stream");
  const first = once(ws, "message");
  ws.send("שלום.");
  await first;
  ws.close();
  await cancelled;
});
