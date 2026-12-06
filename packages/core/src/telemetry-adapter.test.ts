import assert from "node:assert/strict";
import test from "node:test";
import { internalSpanName, MemorySpanSink, TelemetryAdapter, TELEMETRY_ADAPTER_VERSION } from "./telemetry-adapter.js";

test("spans get our kesherai.* names and our adapter version, not OTel convention keys", () => {
  let at = 1_000;
  const sink = new MemorySpanSink();
  const adapter = new TelemetryAdapter(sink, () => at);
  const handle = adapter.start("model.call", { surface: "main" });
  at = 1_500;
  handle.end("ok", undefined, { tokens: 42 });

  assert.equal(sink.spans.length, 1);
  const span = sink.spans[0]!;
  assert.equal(span.name, "kesherai.model.call");
  assert.equal(span.kind, "model.call");
  assert.equal(span.at, 1_000);
  assert.equal(span.durationMs, 500);
  assert.equal(span.status, "ok");
  assert.equal(span.attributes.surface, "main");
  assert.equal(span.attributes.tokens, 42);
  assert.equal(span.attributes["kesherai.adapter_version"], TELEMETRY_ADAPTER_VERSION);
  // The internal name is isolated from OTel churn: no gen_ai.* / otel.* keys are emitted.
  assert.ok(!span.name.startsWith("gen_ai."));
  assert.ok(internalSpanName("tool.call") === "kesherai.tool.call");
  assert.equal(adapter.openSpans, 0);
});

test("end is idempotent and a throwing sink never breaks the caller", () => {
  let at = 0;
  const sink = new MemorySpanSink();
  const adapter = new TelemetryAdapter(sink, () => at);
  const handle = adapter.start("chat.turn");
  handle.end("error", "boom");
  handle.end("ok"); // second call: no-op
  assert.equal(sink.spans.length, 1);
  assert.equal(sink.spans[0]!.status, "error");
  assert.equal(sink.spans[0]!.error, "boom");

  const bad = new TelemetryAdapter({ record() { throw new Error("sink down"); } }, () => at);
  assert.doesNotThrow(() => bad.start("agent.loop").end());
});

test("run records ok and error, and re-throws the error", async () => {
  let at = 10;
  const sink = new MemorySpanSink();
  const adapter = new TelemetryAdapter(sink, () => at);

  const ok = await adapter.run("count_tokens", async () => {
    at = 30;
    return 7;
  });
  assert.equal(ok, 7);
  assert.equal(sink.spans[0]!.status, "ok");
  assert.equal(sink.spans[0]!.durationMs, 20);

  await assert.rejects(adapter.run("tool.call", async () => { throw new Error("nope"); }), /nope/);
  assert.equal(sink.spans[1]!.status, "error");
  assert.equal(sink.spans[1]!.error, "nope");
});
