import { test } from "node:test";
import assert from "node:assert/strict";
import { BARGE_IN_MAX_FRAMES, DuplexEngine, EchoCanceller, rms, type DuplexJob } from "./duplex-engine.js";

const N = 160;
/** Speaker-to-mic delay in samples (one frame of output buffering plus 40 samples of air and converter). */
const DELAY = 200;

/** Deterministic white noise in [-amp, amp]. */
function noise(len: number, amp: number, seed = 1): Float32Array {
  const out = new Float32Array(len);
  let s = seed;
  for (let i = 0; i < len; i++) {
    s = (s * 1664525 + 1013904223) >>> 0;
    out[i] = (s / 0xffffffff * 2 - 1) * amp;
  }
  return out;
}

/** A voiced-speech stand-in: two tones. */
function voice(start: number, len: number): Float32Array {
  const out = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    const t = (start + i) / 16000;
    out[i] = 0.2 * Math.sin(2 * Math.PI * 220 * t) + 0.12 * Math.sin(2 * Math.PI * 660 * t);
  }
  return out;
}

/** Drives an engine with a room: mic = echo of what the engine played + the user's voice. */
class Room {
  readonly played: number[] = [];
  constructor(readonly engine: DuplexEngine) {}
  /** Runs one tick; `near` is the user's voice for this frame (or none). */
  step(near?: Float32Array): { out: Float32Array; clean: Float32Array; mic: Float32Array } {
    const base = this.engine.frame * N;
    const mic = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      const t = base + i;
      const a = this.played[t - DELAY] ?? 0;
      const b = this.played[t - DELAY - 1] ?? 0;
      mic[i] = 0.3 * a + 0.1 * b + (near?.[i] ?? 0);
    }
    const r = this.engine.tick(mic);
    for (let i = 0; i < N; i++) this.played.push(r.out[i]);
    return { ...r, mic };
  }
}

test("EchoCanceller: cancels speaker echo during TTS playback (ERLE over 20 dB)", () => {
  const engine = new DuplexEngine({ aec: new EchoCanceller({ taps: 256 }) });
  engine.play(noise(N * 200, 0.5));
  const room = new Room(engine);
  let mic = 0;
  let clean = 0;
  for (let f = 0; f < 200; f++) {
    const r = room.step();
    if (f >= 180) {
      mic += rms(r.mic) ** 2;
      clean += rms(r.clean) ** 2;
    }
  }
  const erle = 10 * Math.log10(mic / clean);
  assert.ok(erle > 20, `ERLE ${erle.toFixed(1)} dB`);
  assert.ok(engine.aec.erleDb() > 20);
});

test("DuplexEngine: barge-in aborts TTS, LLM and clicks within 2 frames; echo alone never barges in", () => {
  const events: Array<{ frame: number; latency: number; aborted: DuplexJob[] }> = [];
  const engine = new DuplexEngine({ aec: new EchoCanceller({ taps: 256 }), onBargeIn: (e) => events.push(e) });
  engine.play(noise(N * 400, 0.5, 7));
  const llm = new AbortController();
  const clicks = new AbortController();
  engine.register("llm", llm);
  engine.register("clicks", clicks);
  const room = new Room(engine);
  const S = 150;
  for (let f = 0; f < S; f++) room.step();
  assert.equal(events.length, 0, "echo of the TTS was taken for the user");
  assert.ok(engine.playing);

  let torn = -1;
  for (let f = S; f < S + 10; f++) {
    room.step(voice(f * N, N));
    if (torn < 0 && events.length) torn = f;
  }
  assert.equal(events.length, 1);
  assert.ok(torn - S < BARGE_IN_MAX_FRAMES, `teardown ${torn - S + 1} frames after speech`);
  assert.ok(events[0].latency < BARGE_IN_MAX_FRAMES);
  assert.deepEqual([...events[0].aborted].sort(), ["clicks", "llm", "tts"]);
  assert.ok(llm.signal.aborted && clicks.signal.aborted);
  assert.equal(engine.playing, false);
  // The speaker is silent from the next frame on.
  const after = room.step(voice((S + 10) * N, N));
  assert.equal(rms(after.out), 0);
});

test("DuplexEngine: streaming partials while the user talks, then the final text", async () => {
  const partials: string[] = [];
  const finals: string[] = [];
  const engine = new DuplexEngine({
    partialEvery: 20,
    hangFrames: 20,
    stt: { transcribe: (s, final) => `${final ? "final" : "partial"}:${Math.round(s.length / N)}` },
    onPartial: (t) => partials.push(t),
    onFinal: (t) => finals.push(t),
  });
  const room = new Room(engine);
  for (let f = 0; f < 5; f++) room.step();
  for (let f = 5; f < 85; f++) {
    room.step(voice(f * N, N));
    await new Promise((r) => setImmediate(r));
  }
  for (let f = 85; f < 110; f++) {
    room.step();
    await new Promise((r) => setImmediate(r));
  }
  assert.ok(partials.length >= 3, partials.join(","));
  assert.ok(partials.every((p) => p.startsWith("partial:")));
  assert.equal(finals.length, 1);
  assert.match(finals[0], /^final:\d+$/);
  assert.ok(Number(finals[0].split(":")[1]) >= 80);
  assert.equal(engine.speaking, false);
});
