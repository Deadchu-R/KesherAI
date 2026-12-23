/** Golden cases for agent/usage.rs (K109). Made-up data only. */
import { AgentSession } from "../../../packages/agent/src/session.js";
import { PrefixWatch, prefixTokens } from "../../../packages/agent/src/prefix-watch.js";
import { pinnedOutputs } from "../../../packages/agent/src/budget.js";
import { sizeOf } from "../../../packages/agent/src/context.js";
import { writeGolden } from "../golden.mjs";

/* eslint-disable @typescript-eslint/no-explicit-any */
const proto = AgentSession.prototype as any;
const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });
const msg = (role: string, content: string, extra: object = {}) => ({ role, content, ...extra });
const sent = [msg("system", "You are שלום " + "s".repeat(900)), msg("user", "look", { images: [{ mimeType: "image/png", data: "x" }] }), msg("assistant", "", { toolCalls: [{ id: "1", name: "a", arguments: { p: "q\n" } }] }), msg("tool", "r".repeat(3000), { toolCallId: "1" })];
const specs = [{ name: "a", description: "d".repeat(100), inputSchema: { type: "object" } }];
add("size", sent, sizeOf(sent as any));

// One session through several calls: the ratio and the saved tokens carry over.
const pushed: any[] = [];
const fake = Object.assign(Object.create(proto), { id: "c", modelId: "m1", charsPerToken: 4, savedTokens: 0, lastPrunedChars: 0, lastCappedChars: 0, contextTokens: 8000, specs: () => specs, push: (e: any) => pushed.push(e) });
for (const [modelId, role, usage, timing, prefix, left, toolCalls] of [
  ["m1", "main", undefined, undefined, undefined, 0, []],
  ["m1", "main", { inputTokens: 1200, outputTokens: 30, cachedTokens: 1100, cacheWriteTokens: 5000, cacheTtlMs: 300000 }, { waitMs: 12, writeMs: 340 }, 250, 900, [{ id: "2", name: "read_file", arguments: {} }]],
  ["m1", "main", { inputTokens: 400, cachedTokens: -1, cacheWriteTokens: 0, cacheTtlMs: 0 }, undefined, 0, 7, []],
  ["m2", "planner", { inputTokens: 9000, outputTokens: 1, cachedTokens: 3 }, undefined, undefined, 5000, []],
  ["m1", "main", { inputTokens: 100000, outputTokens: 2, cachedTokens: 0, cacheTtlMs: 100 }, undefined, undefined, 100, []],
] as any[]) {
  fake.lastPrunedChars = left;
  pushed.length = 0;
  const reply = { text: "answer שלום", toolCalls, ...(usage ? { usage } : {}) };
  fake.recordUsage(modelId, role, sent, reply, timing, prefix);
  const { type: _type, ...members } = pushed[0];
  add("record", { modelId, role, reply, timing: timing ? [timing.waitMs, timing.writeMs] : null, prefix: prefix ?? null, left }, { members, ratio: fake.charsPerToken, saved: fake.savedTokens });
}

const watch = new PrefixWatch();
for (const [system, tools] of [["a", "t"], ["a", "t"], ["b", "t"], ["c", "u"]] as const) {
  const blocks = { "system prompt": system, tools };
  add("watch", [system, tools], [watch.check(blocks), prefixTokens(blocks, 0.5)]);
}
const pins = [["1", true], ["2", true], ["1", false], ["", true]].map(([callId, pinned], i) => ({ type: "tool_pin", callId, pinned, seq: i + 1, at: "2026-01-01T00:00:00.000Z" }));
add("pins", pins, [...pinnedOutputs(pins as any)]);
writeGolden("agent-usage", cases);
