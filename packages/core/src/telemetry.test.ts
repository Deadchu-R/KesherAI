import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  TelemetryAdapter,
  TELEMETRY_SCHEMA,
  internalSpanName,
  isInternalSpanName,
  filterInternalAttributes,
  fileSink,
  INTERNAL_SPAN_PREFIX,
  type InternalSpanRecord,
} from "./telemetry.js";

test("internal span names are registered under kesher.internal. and external conventions are refused", () => {
  assert.equal(internalSpanName("chat.turn"), "kesher.internal.chat.turn");
  assert.ok(isInternalSpanName("watch.command"));
  assert.ok(!isInternalSpanName("gen_ai.client.chat"));
  assert.throws(() => internalSpanName("gen_ai.client.chat"), /Not an internal span name/);
  assert.throws(() => internalSpanName("http.server.request" as never), /Not an internal span name/);
  assert.throws(() => internalSpanName("gen_ai.chat" as never), /Not an internal span name/);
});

test("attributes keep only the allowlist, so post-v1.42.0 OTel GenAI attributes never enter a record", () => {
  const attrs = filterInternalAttributes({
    "kesher.component": "core",
    "kesher.outcome": "ok",
    "kesher.duration_ms": 12,
    "gen_ai.usage.input_tokens": 900, // external convention attribute: dropped
    "gen_ai.system": "openai",
    "user.prompt": "secret prompt text",
    "file.path": "/home/user/secret",
  });
  assert.deepEqual(attrs, { "kesher.component": "core", "kesher.outcome": "ok", "kesher.duration_ms": 12 });
});

test("span records the duration and outcome, and rethrows errors after recording them", async () => {
  let t = 1000;
  const records: InternalSpanRecord[] = [];
  const telemetry = new TelemetryAdapter({ sink: { write: (r) => void records.push(r) }, now: () => t });
  const out = await telemetry.span("tool.call", { "kesher.tool": "read_file", "gen_ai.usage.input_tokens": 5 }, async () => {
    t += 150;
    return 42;
  });
  assert.equal(out, 42);
  assert.equal(records.length, 1);
  const r = records[0]!;
  assert.equal(r.schema, TELEMETRY_SCHEMA);
  assert.equal(r.name, INTERNAL_SPAN_PREFIX + "tool.call");
  assert.equal(r.outcome, "ok");
  assert.equal(r.durationMs, 150);
  assert.deepEqual(r.attributes, { "kesher.tool": "read_file" });
  await assert.rejects(() => telemetry.span("agent.run", {}, async () => {
    throw new Error("boom");
  }), /boom/);
  assert.equal(records[1]!.outcome, "error");
  assert.equal(records[1]!.name, "kesher.internal.agent.run");
});

test("record() writes instant events and the file sink appends JSONL under our schema", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-tel-"));
  const file = join(dir, "telemetry.jsonl");
  let t = 5;
  const telemetry = new TelemetryAdapter({ file, now: () => t });
  telemetry.record("sync.event", { "kesher.operation": "push" });
  telemetry.record("companion.call", { "kesher.outcome": "error" });
  await telemetry.span("chat.turn", {}, async () => {
    t += 10;
    return "answered";
  });
  // The file sink appends without awaiting; give it a tick.
  await new Promise((r) => setTimeout(r, 50));
  const lines = (await readFile(file, "utf8")).trim().split("\n").map((l) => JSON.parse(l) as InternalSpanRecord);
  assert.equal(lines.length, 3);
  assert.deepEqual([...lines.map((l) => l.name)].sort(), [
    "kesher.internal.chat.turn",
    "kesher.internal.companion.call",
    "kesher.internal.sync.event",
  ]);
  assert.equal(lines[0]!.durationMs, 0);
  assert.equal(lines[1]!.outcome, "error");
  assert.equal(lines[2]!.durationMs, 10);
  for (const l of lines) assert.equal(l.schema, TELEMETRY_SCHEMA);
  assert.ok(fileSink(file));
});

test("a disabled adapter runs the work but records nothing", async () => {
  const records: InternalSpanRecord[] = [];
  const telemetry = new TelemetryAdapter({ enabled: false, sink: { write: (r) => void records.push(r) } });
  assert.equal(await telemetry.span("provider.request", {}, async () => "ok"), "ok");
  telemetry.record("watch.command");
  assert.equal(records.length, 0);
  assert.equal(telemetry.list().length, 0);
});
