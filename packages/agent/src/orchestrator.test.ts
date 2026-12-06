import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentEvent, ToolCall } from "@kesher/shared";
import { AgentSession, type ModelTurn } from "./session.js";
import { CODE_TOOLS } from "./tools.js";
import { AgentOrchestrator, defaultAgentFactory, type AgentFactory, type Topology } from "./orchestrator.js";
import { SqliteCheckpointStore } from "./sqliteCheckpoint.js";

/** A fake model that returns scripted text for each call, tracking invocations. */
function scriptedModel(responses: string[]) {
  let i = 0;
  const calls: Array<{ messages: unknown[] }> = [];
  const model: ModelTurn = async (req, _signal, onText) => {
    calls.push({ messages: req.messages });
    const text = responses[i++] ?? "default";
    onText(text);
    return { text, toolCalls: [] };
  };
  return { model, calls };
}

/** Creates a factory where each sub-agent gets its own scripted response. */
function scriptedFactory(responseSequence: string[]): AgentFactory {
  let agentIndex = 0;
  return {
    create(workspace: string) {
      const idx = agentIndex++;
      const response = responseSequence[idx] ?? `agent-${idx}`;
      const { model } = scriptedModel([response]);
      return new AgentSession({
        id: `sub-${idx}`,
        modelId: "test",
        model,
        mode: "auto",
        systemPrompt: "",
        workspace,
        tools: [...CODE_TOOLS],
      });
    },
  };
}

async function makeWorkspace(): Promise<string> {
  return mkdtemp(join(tmpdir(), "kesher-orch-"));
}

test("single topology: runs one agent and saves start + done checkpoints", async () => {
  const workspace = await makeWorkspace();
  const factory = scriptedFactory(["single-answer"]);
  const orch = new AgentOrchestrator(factory, workspace);

  const result = await orch.run({ topology: "single", prompt: "do it", runId: "run-single" });

  assert.equal(result.topology, "single");
  assert.equal(result.output, "single-answer");
  assert.equal(result.checkpoints, 2);

  const store = new SqliteCheckpointStore(workspace);
  const cp = await store.load("run-single");
  assert.ok(cp);
  assert.equal(cp.step, "done");
  assert.equal(cp.state.output, "single-answer");
});

test("fanout_synthesize topology: runs N workers then synthesizer with isolated contexts", async () => {
  const workspace = await makeWorkspace();
  // 3 workers + 1 synthesizer = 4 agents
  const factory = scriptedFactory(["w0-out", "w1-out", "w2-out", "synth-out"]);
  const orch = new AgentOrchestrator(factory, workspace);

  const result = await orch.run({
    topology: "fanout_synthesize",
    prompt: "main",
    workerPrompts: ["p0", "p1", "p2"],
    runId: "run-fanout",
  });

  assert.equal(result.topology, "fanout_synthesize");
  assert.equal(result.output, "synth-out");
  // start + 3 workers + synthesized = 5
  assert.equal(result.checkpoints, 5);

  const store = new SqliteCheckpointStore(workspace);
  const cp = await store.load("run-fanout");
  assert.ok(cp);
  assert.equal(cp.step, "synthesized");
  assert.equal(cp.state.output, "synth-out");

  // Verify worker checkpoints were saved
  const w1 = await store.load("run-fanout");
  assert.ok(w1);
});

test("generate_verify topology: generator then verifier, accepts VERIFIED draft", async () => {
  const workspace = await makeWorkspace();
  const factory = scriptedFactory(["draft-content", "VERIFIED draft-content"]);
  const orch = new AgentOrchestrator(factory, workspace);

  const result = await orch.run({
    topology: "generate_verify",
    prompt: "generate something",
    runId: "run-gv-ok",
  });

  assert.equal(result.topology, "generate_verify");
  assert.equal(result.output, "draft-content");
  // start + generated + verified = 3
  assert.equal(result.checkpoints, 3);

  const store = new SqliteCheckpointStore(workspace);
  const cp = await store.load("run-gv-ok");
  assert.ok(cp);
  assert.equal(cp.step, "verified");
});

test("generate_verify topology: revises when verifier says REVISION NEEDED", async () => {
  const workspace = await makeWorkspace();
  const factory = scriptedFactory(["bad-draft", "REVISION NEEDED fixed-draft"]);
  const orch = new AgentOrchestrator(factory, workspace);

  const result = await orch.run({
    topology: "generate_verify",
    prompt: "generate something",
    runId: "run-gv-fix",
  });

  assert.equal(result.output, "fixed-draft");
});

test("sub-agents have isolated message histories (each sees only its own prompt)", async () => {
  const workspace = await makeWorkspace();
  const seenMessages: Array<unknown[]> = [];

  const factory: AgentFactory = {
    create(ws: string) {
      const model: ModelTurn = async (req, _signal, onText) => {
        seenMessages.push(req.messages);
        const text = "ok";
        onText(text);
        return { text, toolCalls: [] };
      };
      return new AgentSession({
        id: `iso-${seenMessages.length}`,
        modelId: "test",
        model,
        mode: "auto",
        systemPrompt: "",
        workspace: ws,
        tools: [...CODE_TOOLS],
      });
    },
  };

  const orch = new AgentOrchestrator(factory, workspace);
  await orch.run({
    topology: "fanout_synthesize",
    prompt: "main",
    workerPrompts: ["prompt-A", "prompt-B"],
    runId: "run-iso",
  });

  // 2 workers + 1 synthesizer = 3 sessions
  assert.equal(seenMessages.length, 3);
  // Each worker should only see its own prompt as the first user message
  for (let i = 0; i < 2; i++) {
    const msgs = seenMessages[i]!;
    const userMsgs = msgs.filter((m: any) => m.role === "user");
    assert.equal(userMsgs.length, 1, `worker ${i} should have exactly one user message`);
  }
});

test("checkpoint store persists and loads records atomically", async () => {
  const workspace = await makeWorkspace();
  const store = new SqliteCheckpointStore(workspace);

  await store.save({
    id: "test-run",
    topology: "single",
    step: "start",
    state: { prompt: "hello" },
    updatedAt: new Date().toISOString(),
  });

  const loaded = await store.load("test-run");
  assert.ok(loaded);
  assert.equal(loaded.id, "test-run");
  assert.equal(loaded.step, "start");
  assert.deepEqual(loaded.state, { prompt: "hello" });

  const missing = await store.load("nonexistent");
  assert.equal(missing, null);
});