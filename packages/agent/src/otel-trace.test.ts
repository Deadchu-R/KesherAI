import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  encodeAttributes,
  exportOtelTrace,
  generateSpanId,
  generateTraceId,
  TraceRecorder,
  validateOtelTrace,
} from "./otel-trace.js";

test("TraceRecorder builds valid nested OTLP/JSON spans", () => {
  let clock = 1_700_000_000_000;
  const recorder = new TraceRecorder({
    serviceName: "kesher-test",
    resourceAttributes: { env: "unit" },
    nowMs: () => (clock += 25),
  });

  assert.match(generateTraceId(), /^[0-9a-f]{32}$/);
  assert.match(generateSpanId(), /^[0-9a-f]{16}$/);

  const root = recorder.startSpan("team.run", { attributes: { "team.name": "demo" } });
  const child = recorder.startSpan("team.planner", {
    parentSpanId: root.spanId,
    attributes: { "team.subtasks": 2, "team.ok": true, "report.confidence": 0.85 },
  });
  child.addEvent("planned", { count: 2 });
  child.end({ ok: true });
  root.end({ ok: true });

  const payload = recorder.toOtlpJson();
  assert.deepEqual(validateOtelTrace(payload), []);
  const spans = payload.resourceSpans[0]!.scopeSpans[0]!.spans;
  assert.equal(spans.length, 2);
  assert.equal(spans[0]!.traceId, spans[1]!.traceId);
  assert.equal(spans[0]!.parentSpanId, root.spanId);
  assert.equal(spans[0]!.events.length, 1);

  const attrs = encodeAttributes({ s: "hi", i: 3, d: 1.5, b: false, u: undefined });
  assert.deepEqual(attrs, [
    { key: "s", value: { stringValue: "hi" } },
    { key: "i", value: { intValue: "3" } },
    { key: "d", value: { doubleValue: 1.5 } },
    { key: "b", value: { boolValue: false } },
  ]);
});

test("validateOtelTrace catches missing parent span references and exportOtelTrace tolerates failing exporter", async () => {
  const recorder = new TraceRecorder({ serviceName: "broken" });
  const orphan = recorder.startSpan("child", { parentSpanId: "0123456789abcdef" });
  orphan.end({ ok: false, message: "boom" });
  const problems = validateOtelTrace(recorder.toOtlpJson());
  assert.ok(problems.some((p) => p.includes("missing parentSpanId")));

  const dir = await mkdtemp(join(tmpdir(), "kesher-otel-"));
  const outFile = join(dir, "nested", "trace.json");
  const result = await exportOtelTrace(recorder.toOtlpJson(), {
    file: outFile,
    exporter: async () => {
      throw new Error("collector offline");
    },
  });
  assert.equal(result.fileWritten, outFile);
  assert.equal(result.exported, false);
  assert.equal(result.errors.length, 1);
  assert.match(result.errors[0]!, /collector offline/);

  const saved = JSON.parse(await readFile(outFile, "utf8")) as { resourceSpans: unknown[] };
  assert.equal(saved.resourceSpans.length, 1);
});
