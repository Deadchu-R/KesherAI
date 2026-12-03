import type { AgentMessage } from "@kesher/shared";
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  DEDUPED_MARK,
  HAIKU_5_5_TOKENS,
  MASKED_MARK,
  OBSERVATION_MASK_M,
  dedupeToolCalls,
  isHaiku55,
  compactProjection,
  maskObservations,
  mustKeep,
  projectProviderHistory,
  projectionTokens,
} from "./projection.js";

/** A user turn. */
function user(content: string): AgentMessage {
  return { role: "user", content };
}

/** An assistant message that makes a tool call. */
function call(id: string, name: string, args: Record<string, unknown> = {}): AgentMessage {
  return { role: "assistant", content: "", toolCalls: [{ id, name, arguments: args }] };
}

/** A tool result. */
function result(id: string, content: string, toolName = "run_command"): AgentMessage {
  return { role: "tool", content, toolCallId: id, toolName };
}

describe("dedupeToolCalls", () => {
  test("the older result of the same call becomes a marker, the newest stays", () => {
    const msgs = [
      user("start"),
      call("c1", "run_command", { command: "pnpm test" }),
      result("c1", "all tests passed"),
      call("c2", "run_command", { command: "pnpm test" }),
      result("c2", "all tests passed"),
    ];
    const snapshot = JSON.parse(JSON.stringify(msgs)) as AgentMessage[];
    const r = dedupeToolCalls(msgs);
    assert.deepEqual(r.ids, ["c1"]);
    assert.ok(r.messages[2]!.content.startsWith(DEDUPED_MARK), r.messages[2]!.content);
    assert.ok(r.messages[2]!.content.includes('"c2"'));
    assert.equal(r.messages[4]!.content, "all tests passed");
    assert.deepEqual(msgs, snapshot, "the stored conversation was changed");
  });

  test("different arguments are not duplicates", () => {
    const msgs = [
      user("start"),
      call("c1", "run_command", { command: "ls" }),
      result("c1", "a.ts"),
      call("c2", "run_command", { command: "ls -la" }),
      result("c2", "a.ts b.ts"),
    ];
    assert.deepEqual(dedupeToolCalls(msgs).ids, []);
  });

  test("a pinned older duplicate stays in full", () => {
    const msgs = [
      user("start"),
      call("c1", "run_command", { command: "pnpm test" }),
      result("c1", "all tests passed"),
      call("c2", "run_command", { command: "pnpm test" }),
      result("c2", "all tests passed"),
    ];
    assert.deepEqual(dedupeToolCalls(msgs, { pinned: new Set(["c1"]) }).ids, []);
  });
});

/** `n` tool observations of 500 chars each, inside one task. */
function observations(n: number): AgentMessage[] {
  const msgs: AgentMessage[] = [user("go")];
  for (let i = 1; i <= n; i++) {
    msgs.push(call(`c${i}`, "run_command", { command: `echo ${i}` }), result(`c${i}`, `output ${i} `.padEnd(500, ".")));
  }
  return msgs;
}

describe("maskObservations", () => {
  test("only the observations outside the newest M = 10 are masked", () => {
    const msgs = observations(15);
    const r = maskObservations(msgs);
    assert.deepEqual(r.ids, ["c1", "c2", "c3", "c4", "c5"]);
    for (const id of r.ids) {
      const m = r.messages.find((x) => x.toolCallId === id);
      assert.ok(m?.content.startsWith(MASKED_MARK), m?.content);
      assert.ok(m?.content.includes(`"${id}"`));
    }
    // The newest ten stay in full, including the latest one.
    for (const id of ["c6", "c15"]) {
      const m = r.messages.find((x) => x.toolCallId === id);
      assert.ok(m?.content.startsWith("output "), m?.content);
    }
    assert.equal(r.messages.length, msgs.length, "the copy changed shape");
  });

  test("at a task boundary the line is drawn there and the current task is frozen", () => {
    const msgs: AgentMessage[] = [user("task A"), result("a1", "a1 ".padEnd(500, ".")), result("a2", "a2 ".padEnd(500, ".")), result("a3", "a3 ".padEnd(500, ".")), user("task B")];
    for (let i = 1; i <= 12; i++) msgs.push(result(`b${i}`, `b${i} `.padEnd(500, ".")));
    const r = maskObservations(msgs);
    // Three older observations are outside the newest ten; the current task's b1 and b2 are also outside
    // them, but stay: the mask is drawn at the boundary of task B and frozen until the next one.
    assert.deepEqual(r.ids, ["a1", "a2", "a3"]);
    assert.ok(r.messages.find((x) => x.toolCallId === "b1")!.content.startsWith("b1 "));
    assert.ok(r.messages.find((x) => x.toolCallId === "b2")!.content.startsWith("b2 "));
  });

  test("pinned and already-marked observations are left alone", () => {
    const msgs = observations(15);
    msgs[2] = result("c1", "[pruned output 900 → 300 chars] (id \"c1\")");
    const r = maskObservations(msgs, { pinned: new Set(["c2"]) });
    assert.ok(!r.ids.includes("c1"), "an already-marked result was masked again");
    assert.ok(!r.ids.includes("c2"), "a pinned result was masked");
    assert.equal(r.ids.length, 3);
  });

  test("M can be raised", () => {
    const r = maskObservations(observations(15), { m: 4 });
    assert.equal(r.ids.length, 11);
    assert.equal(OBSERVATION_MASK_M, 10);
  });
});

/** A compact history of `n` big messages: system, then alternating user/assistant turns of ~40K chars. */
function bigHistory(n: number, content = "x".repeat(40_000)): AgentMessage[] {
  const msgs: AgentMessage[] = [{ role: "system", content: "BASE PROMPT" }];
  for (let i = 0; i < n; i++) {
    msgs.push(user(`turn ${i}`.padEnd(500, ".")), { role: "assistant", content: `${i} `.padEnd(content.length, content) });
  }
  return msgs;
}

describe("compactProjection and projectProviderHistory", () => {
  test("Haiku 5.5 is recognised", () => {
    assert.ok(isHaiku55("claude-haiku-5-5"));
    assert.ok(isHaiku55("claude-haiku-5.5"));
    assert.ok(!isHaiku55("claude-sonnet-4-6"));
    assert.ok(!isHaiku55(undefined));
  });

  test("over 90K on Haiku 5.5 the older part becomes a summary, pinned results stay", () => {
    const msgs = bigHistory(10);
    const pinned: AgentMessage[] = [result("pin1", "PINNED EVIDENCE the fix was verified")];
    msgs.splice(2, 0, ...pinned);
    const snapshot = JSON.parse(JSON.stringify(msgs)) as AgentMessage[];
    const r = projectProviderHistory(msgs, {
      modelId: "claude-haiku-5-5",
      summary: "Earlier work: built the engine.",
      pinned: new Set(["pin1"]),
    });
    assert.ok(r.tokens < HAIKU_5_5_TOKENS, `tokens ${r.tokens}`);
    assert.ok(r.upTo > 0, "nothing was compacted");
    const text = r.messages.map((x) => x.content).join("\n");
    assert.ok(text.includes("Earlier work: built the engine."), "the summary is missing");
    assert.ok(text.includes("PINNED EVIDENCE"), "the pinned result was cut");
    assert.equal(r.messages[0]!.role, "system");
    assert.ok(r.messages[0]!.content.startsWith("BASE PROMPT"), "the base prompt was lost");
    assert.deepEqual(msgs, snapshot, "the stored conversation was changed");
    // The recent turns are still there word for word.
    const last = msgs.at(-1)!;
    assert.ok(r.messages.some((x) => x.content === last.content), "a recent turn was lost");
  });

  test("restore puts the pre-compaction view back", () => {
    const msgs = bigHistory(10);
    const r = projectProviderHistory(msgs, { modelId: "claude-haiku-5-5", summary: "sum" });
    assert.ok(r.upTo > 0, "nothing was compacted");
    const restored = r.restore();
    assert.equal(restored.length, msgs.length, "the cut messages did not come back");
    assert.deepEqual(restored, msgs, "the snapshot is not the stored conversation");
    assert.ok(projectionTokens(restored) > r.tokens, "restore did not bring the size back");
  });

  test("without Haiku 5.5 and no budget nothing is compacted", () => {
    const msgs = bigHistory(10);
    const r = projectProviderHistory(msgs, { modelId: "claude-sonnet-4-6" });
    assert.equal(r.upTo, 0);
    assert.equal(r.messages.length, msgs.length);
  });

  test("a given budget applies to any model", () => {
    const msgs = bigHistory(10);
    const r = projectProviderHistory(msgs, { tokens: 20_000, summary: "sum" });
    assert.ok(r.tokens <= 20_000, `tokens ${r.tokens}`);
    assert.ok(r.upTo > 0);
  });

  test("the three passes run together on one copy", () => {
    // One task of 15 observations, with one identical call+result issued twice.
    const all = observations(15);
    all.splice(2, 0, call("dup", "run_command", { command: "echo 1" }), result("dup", "output 1 ".padEnd(500, ".")));
    const r = projectProviderHistory(all, { modelId: "claude-haiku-5-5" });
    assert.equal(r.deduped.length, 1, `deduped: ${r.deduped.join(",")}`);
    assert.equal(r.masked.length, 5, `masked: ${r.masked.length}`);
    assert.ok(r.tokens < HAIKU_5_5_TOKENS, `tokens ${r.tokens}`);
  });
});

describe("what is never masked or deduplicated", () => {
  test("security errors, keys and output asked for in full are kept", () => {
    assert.equal(mustKeep("Error: permission denied: /etc/shadow"), true);
    assert.equal(mustKeep("OPENAI_API_KEY=sk-123"), true);
    assert.equal(mustKeep("-----BEGIN OPENSSH PRIVATE KEY-----"), true);
    assert.equal(mustKeep("anything", { name: "tool_output", arguments: { id: "c1" } }), true);
    assert.equal(mustKeep("anything", { name: "read_file", arguments: { path: "a", full: true } }), true);
    assert.equal(mustKeep("used 1200 tokens, all tests passed", { name: "run_command" }), false);
  });

  test("masking and deduplication leave them in full", () => {
    const msgs: AgentMessage[] = [user("old task"), call("s", "run_command", { command: "cat x" }), result("s", "permission denied")];
    msgs.push(call("f", "read_file", { path: "a", full: true }), result("f", "x".repeat(500), "read_file"));
    msgs.push(call("s2", "run_command", { command: "cat x" }), result("s2", "permission denied"));
    msgs.push(user("new task"));
    for (let i = 0; i < 12; i++) msgs.push(call(`n${i}`, "run_command", { command: `echo ${i}` }), result(`n${i}`, `out ${i}`));
    const p = projectProviderHistory(msgs, { m: 2, boundary: msgs.findIndex((m) => m.content === "new task") });
    const out = (id: string) => p.messages.find((m) => m.role === "tool" && m.toolCallId === id)!.content;
    assert.equal(out("s"), "permission denied");
    assert.equal(out("f"), "x".repeat(500));
    assert.equal(p.deduped.includes("s"), false);
    assert.equal(p.masked.includes("f"), false);
  });
});

describe("compaction never orphans a tool result", () => {
  test("the kept part does not start on a tool result", () => {
    const msgs: AgentMessage[] = [{ role: "system", content: "base" }];
    for (let i = 0; i < 40; i++) {
      msgs.push(user(`turn ${i} ` + "u".repeat(200)), call(`c${i}`, "run_command", { command: `x${i}` }));
      msgs.push(result(`c${i}`, "r".repeat(2000)), { role: "assistant", content: "done" });
    }
    for (const tokens of [3000, 5000, 9000, 15000]) {
      const c = compactProjection(msgs, { tokens });
      assert.notEqual(c.messages[1]?.role, "tool", `budget ${tokens}`);
      for (const [i, m] of c.messages.entries()) {
        if (m.role !== "tool") continue;
        assert.ok(c.messages.slice(0, i).some((x) => x.toolCalls?.some((t) => t.id === m.toolCallId)), `budget ${tokens}: ${m.toolCallId}`);
      }
    }
  });
});
