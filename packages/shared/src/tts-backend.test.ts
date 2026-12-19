import { test } from "node:test";
import assert from "node:assert/strict";
import { FirstAudioMeter, TTS_FIRST_AUDIO_MS, TTS_MODELS, ttsBackendFor, ttsPlatformFrom } from "./tts-backend.js";

test("ttsBackendFor: Kokoro on a computer, Piper on a phone", () => {
  assert.equal(ttsBackendFor("windows"), "kokoro");
  assert.equal(ttsBackendFor("mac"), "kokoro");
  assert.equal(ttsBackendFor("linux"), "kokoro");
  assert.equal(ttsBackendFor("android"), "piper");
  assert.equal(ttsBackendFor("ios"), "piper");
  assert.equal(TTS_MODELS.kokoro.label, "Kokoro-82M");
  assert.ok(TTS_MODELS.piper.onnx.endsWith(".onnx"));
});

test("ttsPlatformFrom: reads the user agent", () => {
  assert.equal(ttsPlatformFrom("Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36"), "android");
  assert.equal(ttsPlatformFrom("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)"), "ios");
  assert.equal(ttsPlatformFrom("Mozilla/5.0 (Windows NT 10.0; Win64; x64)"), "windows");
  assert.equal(ttsPlatformFrom("Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)"), "mac");
});

test("FirstAudioMeter: counts only the first audio of a reply", () => {
  let t = 1000;
  const meter = new FirstAudioMeter("piper", () => t);
  assert.equal(meter.played(), undefined);
  meter.eou();
  t += 120;
  assert.deepEqual(meter.played(), { backend: "piper", ms: 120, ok: true });
  t += 500;
  assert.equal(meter.played(), undefined);
  meter.eou();
  t += TTS_FIRST_AUDIO_MS + 1;
  assert.equal(meter.played()?.ok, false);
  meter.eou();
  meter.reset();
  assert.equal(meter.played(), undefined);
});
