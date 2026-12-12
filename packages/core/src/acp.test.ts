import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import type { ChildProcess } from "node:child_process";
import { AcpAgent, guardAgentProcess, mapUpdate, type AcpUpdate } from "./acp.js";
import { fakeAgent } from "./acp-fake.test.js";
import { waitFor } from "./test-util.js";

test("ACP: KesherAI connects, signs in with the agent's own method, prompts, and answers its permission question", async () => {
  const seen: { auth?: string; cancelled?: boolean; caps?: unknown } = {};
  const updates: AcpUpdate[] = [];
  const asked: string[] = [];
  const a = await AcpAgent.connect(fakeAgent(seen), {
    update: (u) => updates.push(u),
    permission: async (p) => {
      asked.push(`${p.title}:${p.options.map((o) => o.kind).join(",")}`);
      return "yes";
    },
  });
  try {
    assert.equal(a.info?.name, "fake-agy");
    assert.deepEqual(a.info?.authMethods, [{ id: "oauth-personal", name: "Log in with Google" }]);
    const caps = seen.caps as { fs?: unknown; terminal?: unknown };
    assert.deepEqual([caps.fs, caps.terminal], [{ readTextFile: false, writeTextFile: false }, false], "the agent keeps its own files and terminal");
    await a.authenticate("oauth-personal");
    assert.equal(seen.auth, "oauth-personal");
    await a.newSession("/p");
    assert.equal(await a.prompt("change a to b"), "end_turn");
    assert.deepEqual(asked, ["Edit a.ts:allow_once,reject_once"]);
    assert.deepEqual(updates.map((u) => u.kind), ["thought", "tool", "tool", "text"]);
    const done = updates[2] as Extract<AcpUpdate, { kind: "tool" }>;
    assert.equal(done.status, "completed");
    assert.deepEqual(done.diffs, [{ path: "/p/a.ts", oldText: "a", newText: "b" }]);
    await a.cancel();
    await waitFor(async () => seen.cancelled === true);
    assert.equal(seen.cancelled, true);
  } finally {
    a.close();
  }
});

test("ACP: an unknown or missing answer to a permission question is a cancel, never an allow", async () => {
  const updates: AcpUpdate[] = [];
  const a = await AcpAgent.connect(fakeAgent({}), { update: (u) => updates.push(u), permission: async () => "allow-everything" });
  try {
    await a.newSession("/p");
    await a.prompt("x");
    assert.equal((updates.find((u) => u.kind === "text") as { text: string }).text, "Skipped.");
  } finally {
    a.close();
  }
});

test("ACP: updates the chat does not show are dropped", () => {
  assert.equal(mapUpdate({ sessionUpdate: "available_commands_update", availableCommands: [] }), undefined);
  assert.deepEqual(mapUpdate({ sessionUpdate: "plan", entries: [{ content: "Read", priority: "high", status: "pending" }] }), { kind: "plan", entries: [{ content: "Read", status: "pending" }] });
});

test("ACP: an agent's broken pipe or failed kill never throws, and its start and exit are logged as [acp]", () => {
  const child = Object.assign(new EventEmitter(), { pid: 4242, stdin: new EventEmitter(), stdout: new EventEmitter(), stderr: new EventEmitter() }) as unknown as ChildProcess;
  const lines: string[] = [];
  guardAgentProcess(child, "C:\\Users\\u\\.gemini\\bin\\agy.exe", (l) => lines.push(l), () => 9000);
  // Without listeners these would throw ("Unhandled 'error' event") and end the server process.
  child.stdin!.emit("error", Object.assign(new Error("write EPIPE"), { code: "EPIPE" }));
  child.stdout!.emit("error", new Error("read ECONNRESET"));
  child.emit("error", new Error("kill EPERM"));
  child.emit("exit", 3221225477, null);
  assert.equal(lines[0], "[acp] agy pid=4242 start (computer free 9000 MB)");
  assert.ok(lines.some((l) => l.includes("stdin error: write EPIPE")));
  assert.ok(lines.some((l) => l.includes("process error: kill EPERM")));
  assert.match(lines.at(-1)!, /^\[acp\] agy pid=4242 exit code=3221225477 signal=none after \d+ s \(computer free 9000 MB\)$/);
});
