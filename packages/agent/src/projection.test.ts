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
  PRUNED_TASK_LINE,
  maskLine,
  maskObservations,
  mustKeep,
  pruneTaskBoundary,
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
  test("the same call with the same result: the later copy folds into the first (already-sent bytes stay)", () => {
    const msgs = [
      user("start"),
      call("c1", "run_command", { command: "pnpm test" }),
      result("c1", "all tests passed"),
      call("c2", "run_command", { command: "pnpm test" }),
      result("c2", "all tests passed"),
    ];
    const snapshot = JSON.parse(JSON.stringify(msgs)) as AgentMessage[];
    const r = dedupeToolCalls(msgs);
    assert.deepEqual(r.ids, ["c2"]);
    assert.equal(r.messages[2]!.content, "all tests passed");
    assert.ok(r.messages[4]!.content.startsWith(DEDUPED_MARK), r.messages[4]!.content);
    assert.ok(r.messages[4]!.content.includes('"c1"'));
    assert.deepEqual(msgs, snapshot, "the stored conversation was changed");
  });

  test("a changed result folds the older one only once it is before the task boundary", () => {
    const msgs = [
      user("task A"),
      call("c1", "run_command", { command: "pnpm test" }),
      result("c1", "1 failed"),
      call("c2", "run_command", { command: "pnpm test" }),
      result("c2", "all tests passed"),
    ];
    // Inside the current task the older result stays as it was sent.
    assert.deepEqual(dedupeToolCalls(msgs).ids, []);
    // At the next task's start the older one folds into the fresher result.
    const next = [...msgs, user("task B")];
    const r = dedupeToolCalls(next);
    assert.deepEqual(r.ids, ["c1"]);
    assert.ok(r.messages[2]!.content.includes('"c2"'));
    assert.equal(r.messages[4]!.content, "all tests passed");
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
    const r = dedupeToolCalls(msgs, { pinned: new Set(["c1"]) });
    assert.ok(!r.ids.includes("c1"));
    assert.equal(r.messages[2]!.content, "all tests passed");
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
  test("the line moves once every M observations: 15 keep all, 20 mask the oldest 10", () => {
    assert.deepEqual(maskObservations(observations(15)).ids, []);
    const r = maskObservations(observations(20));
    assert.deepEqual(r.ids, ["c1", "c2", "c3", "c4", "c5", "c6", "c7", "c8", "c9", "c10"]);
    for (const id of ["c11", "c20"]) assert.ok(r.messages.find((x) => x.toolCallId === id)!.content.startsWith("output "));
    assert.equal(maskLine(19, 0, 10, 10), 0);
    assert.equal(maskLine(29, 0, 10, 10), 10);
    assert.equal(maskLine(30, 0, 10, 10), 20);
  });

  test("with step 1 only the observations outside the newest M = 10 are masked", () => {
    const msgs = observations(15);
    const r = maskObservations(msgs, { step: 1 });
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

  test("at a task boundary the line is drawn there and frozen while the task grows", () => {
    const msgs: AgentMessage[] = [user("task A")];
    for (let i = 1; i <= 13; i++) msgs.push(result(`a${i}`, `a${i} `.padEnd(500, ".")));
    msgs.push(user("task B"));
    // Task A's 13 observations: all but its newest ten are masked at B's start, and stay so as B grows.
    for (let i = 1; i <= 6; i++) {
      msgs.push(result(`b${i}`, `b${i} `.padEnd(500, ".")));
      assert.deepEqual(maskObservations(msgs).ids, ["a1", "a2", "a3"], `after b${i}`);
    }
  });

  test("pinned and already-marked observations are left alone", () => {
    const msgs = observations(15);
    msgs[2] = result("c1", "[pruned output 900 → 300 chars] (id \"c1\")");
    const r = maskObservations(msgs, { step: 1, pinned: new Set(["c2"]) });
    assert.ok(!r.ids.includes("c1"), "an already-marked result was masked again");
    assert.ok(!r.ids.includes("c2"), "a pinned result was masked");
    assert.equal(r.ids.length, 3);
  });

  test("M can be raised", () => {
    const r = maskObservations(observations(15), { m: 4, step: 1 });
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
    const r = projectProviderHistory(all, { modelId: "claude-haiku-5-5", step: 1 });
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

describe("pruneTaskBoundary", () => {
  test("the previous task's tool steps go in pairs, its summary stays", () => {
    const msgs: AgentMessage[] = [
      user("task A"),
      call("a1", "run_command", { command: "ls" }),
      result("a1", "a.ts b.ts"),
      { role: "assistant", content: "Looking further.", toolCalls: [{ id: "a2", name: "read_file", arguments: { path: "a.ts" } }] },
      result("a2", "export const a = 1;", "read_file"),
      { role: "assistant", content: "Task A done: a.ts exports a." },
      user("task B"),
      call("b1", "run_command", { command: "pnpm test" }),
      result("b1", "ok"),
    ];
    const snapshot = JSON.parse(JSON.stringify(msgs)) as AgentMessage[];
    const r = pruneTaskBoundary(msgs, { keepTasks: 0 });
    assert.deepEqual(r.ids.sort(), ["a1", "a2"]);
    assert.deepEqual(
      r.messages.map((m) => m.content),
      ["task A", "Looking further.", "Task A done: a.ts exports a.", "task B", "", "ok"],
    );
    assert.equal(r.messages[1]!.toolCalls, undefined, "a dropped call is still there");
    // The current task is untouched, and no result is left without its call.
    assert.equal(r.messages.at(-1)!.toolCallId, "b1");
    assert.deepEqual(msgs, snapshot, "the stored conversation was changed");
    // By default the previous task stays; only the ones before it are pruned.
    assert.deepEqual(pruneTaskBoundary(msgs).ids, []);
    assert.deepEqual(pruneTaskBoundary([...msgs, user("task C")]).ids.sort(), ["a1", "a2"]);
  });

  test("pinned and must-keep results keep their call; a silent task gets one fixed line", () => {
    const msgs: AgentMessage[] = [
      user("task A"),
      call("p", "run_command", { command: "cat x" }),
      result("p", "permission denied"),
      call("q", "run_command", { command: "echo" }),
      result("q", "hi"),
      user("task B"),
    ];
    const r = pruneTaskBoundary(msgs, { keepTasks: 0 });
    assert.deepEqual(r.ids, ["q"]);
    assert.ok(r.messages.some((m) => m.toolCallId === "p"));
    const silent: AgentMessage[] = [user("task A"), call("s", "run_command", { command: "x" }), result("s", "y"), user("task B")];
    const s = pruneTaskBoundary(silent, { keepTasks: 0 });
    assert.deepEqual(s.messages.map((m) => m.role), ["user", "assistant", "user"]);
    assert.equal(s.messages[1]!.content, PRUNED_TASK_LINE);
  });
});

describe("the prompt's start stays byte-identical between turns", () => {
  /** The projection's messages as the bytes the engine caches. */
  const bytes = (msgs: AgentMessage[]): string[] => projectProviderHistory(msgs).messages.map((m) => JSON.stringify(m));

  /** How many turns' projections did not start with the previous turn's projection, over a growing history. */
  function breaks(history: AgentMessage[], steps: AgentMessage[][]): number {
    let count = 0;
    let before = bytes(history);
    for (const step of steps) {
      history.push(...step);
      const now = bytes(history);
      if (!before.every((b, i) => now[i] === b)) count++;
      before = now;
    }
    return count;
  }

  test("over 30 steps of one task the start changes only where the mask line moves", () => {
    const steps = Array.from({ length: 30 }, (_, i) => [call(`c${i}`, "run_command", { command: `echo ${i}` }), result(`c${i}`, `output ${i} `.padEnd(500, "."))]);
    // Step 1 would change it on 20 of 30 steps; M = 10 in steps changes it twice (at 20 and 30 observations).
    assert.equal(breaks([user("go")], steps), 2);
  });

  test("repeated calls and a growing next task never change what was already sent", () => {
    const history: AgentMessage[] = [user("task A")];
    for (let i = 0; i < 13; i++) history.push(call(`a${i}`, "run_command", { command: `echo ${i}` }), result(`a${i}`, `a ${i}`.padEnd(400, ".")));
    history.push({ role: "assistant", content: "A done." }, user("task B"));
    // Six steps: 13 + 6 observations stay under the next step of the mask line (20).
    const steps = Array.from({ length: 6 }, (_, i) => [
      // The same call as task A's first one, sometimes with the same result and sometimes not.
      call(`b${i}`, "run_command", { command: "echo 0" }),
      result(`b${i}`, i % 2 ? `changed ${i}` : `a 0`.padEnd(400, ".")),
    ]);
    assert.equal(breaks(history, steps), 0);
  });
});
