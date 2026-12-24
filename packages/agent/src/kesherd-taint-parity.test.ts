/**
 * Checks that the taint fixture kesherd's Rust port replays (apps/kesherd/crates/kesher-core/tests/agent_safety.rs)
 * still holds every tool's labels, so a tool added to taint.ts cannot be missed there. After a change:
 * `node --conditions=source --import tsx tools/identity/fixtures/agent-safety.ts`, then `cargo test` in apps/kesherd.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { TOOL_TAINT_LIST, toolTaint } from "./taint.js";

const FIXTURE = new URL("../../../apps/kesherd/crates/kesher-core/tests/fixtures/agent-safety.jsonl", import.meta.url);

test("kesherd's taint fixture has every tool with the labels taint.ts gives it", async () => {
  const cases = (await readFile(FIXTURE, "utf8")).split("\n").filter(Boolean).map((line) => JSON.parse(line) as { fn: string; in: unknown; out: unknown });
  const written = new Map(cases.filter((c) => c.fn === "tool").map((c) => [c.in, c.out]));
  for (const [name] of TOOL_TAINT_LIST) {
    const taint = toolTaint(name);
    assert.deepEqual(written.get(name), [taint.output.integrity, taint.output.confidentiality, ...taint.sinks], name);
  }
});
