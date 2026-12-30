/** A task with a model set by hand keeps it: on a rate limit, a failure, a retry, a requeue and a restart. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { isClaudeModelId, modelChain, pickClaudeModel, pinnedModel, CLAUDE_DEFAULTS, type InboxModel } from "@kesher/shared";
import { inboxFor, setup, syncAndRun, fakeCoder, TASK } from "./inbox-test-kit.js";
import { ghostcliModelOrder } from "./inbox-agent-send.js";
import { rmRetry } from "./test-util.js";

const PIN = "ghostcli/claude-fable-5-2";
const OTHER = "ghostcli/claude-opus-5-6";
const FREE = { ghostcli: [OTHER, PIN] };
const SETTINGS = { opencode: { enabled: true, useFree: false, useRelay: false, dailyCap: 60 }, ghostcli: { enabled: true, takeHeavy: false, dailyCap: 30, models: [] } };

async function ghostcliRun(extra: string, fail: (model: string) => Error | undefined) {
  const env = await setup({ "c-20261230-01": TASK("c-20261230-01", "ghostcli", extra) });
  const { coder, runs } = fakeCoder({ free: FREE, fail });
  let now = Date.now();
  const make = () => inboxFor(env.repo, env.root, coder, SETTINGS, () => now).inbox;
  const inbox = make();
  const run = async (i = inbox) => {
    await i.sync();
    await i.pumpGhostcli();
    await i.idle();
    return (await i.state()).tasks[0]!;
  };
  return { ...env, inbox, make, run, runs, later: (ms: number) => void (now += ms) };
}

test("a set model waits out its rate limit and runs again on itself, also after a restart", async () => {
  let limited = true;
  const s = await ghostcliRun("model: claude-fable-5-2\n", (m) => (limited && m === PIN ? new Error("429 too many requests, rate limit") : undefined));
  try {
    const first = await s.run();
    assert.deepEqual(s.runs.map((r) => r.model), [PIN]);
    assert.equal(first.status, "deferred-quota", first.note);
    assert.equal(first.runBy, "ghostcli");
    assert.match(first.note ?? "", /נקבע ידנית[\s\S]*set by hand/);
    limited = false;
    s.later(6 * 3_600_000);
    const after = await s.run(s.make());
    assert.deepEqual([...new Set(s.runs.map((r) => r.model))], [PIN]);
    assert.equal(pinnedModel(after), "claude-fable-5-2");
  } finally {
    await rmRetry(s.root);
  }
});

test("a set model that fails or is not offered ends the task with a reason, never another model", async () => {
  const s = await ghostcliRun(`model: ${PIN}\n`, () => new Error("model not found"));
  try {
    const t = await s.run();
    assert.ok(s.runs.length && s.runs.every((r) => r.model === PIN), s.runs.map((r) => r.model).join());
    assert.equal(t.runBy, "ghostcli");
    assert.match(t.note ?? "", /set by hand/);
  } finally {
    await rmRetry(s.root);
  }
  const none = await ghostcliRun("model: claude-fable-9\n", () => undefined);
  try {
    const t = await none.run();
    assert.equal(t.status, "failed", t.note);
    assert.equal(none.runs.length, 0);
    assert.match(t.note ?? "", /נקבע ידנית[\s\S]*does not offer it/);
  } finally {
    await rmRetry(none.root);
  }
});

test("without a set model the next model takes a rate-limited run", async () => {
  const s = await ghostcliRun("", (m) => (s.runs.length === 1 ? new Error(`429 rate limit on ${m}`) : undefined));
  try {
    await s.run();
    assert.equal(new Set(s.runs.map((r) => r.model)).size, 2);
  } finally {
    await rmRetry(s.root);
  }
});

test("a set OpenCode Go model: no free model before it, none after its failure", async () => {
  const env = await setup({ "c-20261230-02": TASK("c-20261230-02", "opencode", "model: opencode-go/mimo-v2.6-pro\n") });
  try {
    const { coder, runs } = fakeCoder({ fail: () => new Error("429 rate limit"), free: { zai: ["zai/glm-4.7-flash"] } });
    const { inbox } = inboxFor(env.repo, env.root, coder);
    await syncAndRun(inbox);
    const t = (await inbox.state()).tasks[0]!;
    assert.deepEqual(runs.map((r) => r.model), ["opencode-go/mimo-v2.6-pro"]);
    assert.equal(t.status, "deferred-quota", t.note);
    assert.equal(t.runBy, "opencode");
  } finally {
    await rmRetry(env.root);
  }
});

test("the model choices keep a set model", () => {
  const list: InboxModel[] = [{ id: "o", name: "Claude Opus 4.6", available: true }, { id: "s", name: "Claude Sonnet 4.6", available: true }];
  assert.deepEqual(modelChain(list, "Claude Opus 4.6", "opus", true).map((m) => m.id), ["o"]);
  assert.deepEqual(modelChain(list, "claude-opus-9", "opus", true), [], "not the family's other version");
  assert.deepEqual(ghostcliModelOrder([OTHER], [OTHER, PIN], PIN), [PIN]);
  assert.deepEqual(ghostcliModelOrder([OTHER], [OTHER], "claude-fable-5-2"), []);
  const small = { title: "typo", allowedPaths: ["docs/a.md"], maxFiles: 1 };
  assert.equal(pickClaudeModel({ ...small, model: "claude-fable-5-2" }, CLAUDE_DEFAULTS).model, "claude-fable-5-2");
  assert.equal(isClaudeModelId(PIN), false);
  assert.equal(pinnedModel({ model: "@high" }), undefined);
});
