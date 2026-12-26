import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentSession } from "./session.js";

test("a session let go hands its file and tool-call limits to the next one", async (t) => {
  const workspace = await mkdtemp(join(tmpdir(), "kesher-carry-"));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  const make = (carried?: ReturnType<AgentSession["carry"]>) =>
    new AgentSession({ id: "s", modelId: "m", model: { chatWithTools: async () => ({ text: "", toolCalls: [] }) } as never, mode: "ask", workspace, tools: [], systemPrompt: "sys", carried });
  const first = make();
  const writeGuard = () => "outside";
  const callGate = () => "not now";
  first.setWriteGuard(writeGuard);
  first.setCallGate(callGate);
  const next = make(first.carry()).carry();
  assert.equal(next.writeGuard, writeGuard);
  assert.equal(next.callGate, callGate);
});
