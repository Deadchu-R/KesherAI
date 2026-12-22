import { test } from "node:test";
import assert from "node:assert/strict";
import type { AgentMessage } from "@kesher/shared";
import { checkText, guardMessages, isPrivacySkip, readLeaks, setPrivacyGuard } from "./privacy-guard.js";

// Built from parts, so no scanner mistakes this test file for a real token.
const key = "ghp" + "_" + "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8";
const msgs: AgentMessage[] = [
  { role: "system", content: "You are a coder." },
  { role: "user", content: `use ${key} to push` },
  { role: "assistant", content: "", toolCalls: [{ id: "1", name: "read_file", arguments: { path: "/home/dana/app/.env" } }] },
  { role: "tool", toolCallId: "1", content: "DB_PASSWORD=hunter2hunter" },
];
const set = (mode: "ask" | "auto-hide" | "block-training-providers") => setPrivacyGuard(() => ({ mode, neverSend: [], username: "dana", home: "/home/dana" }));

test("models that do not train get the messages unchanged", () => {
  set("ask");
  const r = guardMessages("llamacpp/qwen", msgs);
  assert.equal(r.hidden, 0);
  assert.deepEqual(r.messages, msgs);
});

test("training services get the secrets hidden, tool calls and results included", () => {
  set("auto-hide");
  const r = guardMessages("gemini/gemini-2.5-flash", msgs);
  assert.equal(r.hidden, 3);
  const all = JSON.stringify(r.messages);
  assert.ok(!all.includes(key) && !all.includes("hunter2hunter") && !all.includes("/home/dana"));
  assert.match(r.messages[0]!.content, /privacy guard/);
  assert.equal(r.messages[3]!.content, "DB_PASSWORD=[password hidden]");
  assert.equal((r.messages[2]!.toolCalls![0]!.arguments as { path: string }).path, "[home hidden]/app/.env");
  // The caller's messages are never changed.
  assert.equal(msgs[1]!.content, `use ${key} to push`);
});

test("block mode stops the request; unattended runs skip when a file they read holds a secret", () => {
  set("block-training-providers");
  assert.throws(() => guardMessages("nvidia-nim/x", msgs), /Privacy guard: blocked/);
  set("ask");
  try {
    guardMessages("opencode-go/big-pickle-contributor-free", msgs, { unattended: true });
    assert.fail("should skip");
  } catch (e) {
    assert.ok(isPrivacySkip((e as Error).message));
  }
  // Only the user's prompt holds a secret: an unattended run hides it and goes on.
  const r = guardMessages("opencode-go/big-pickle-contributor-free", msgs.slice(0, 2), { unattended: true });
  assert.equal(r.hidden, 1);
});

test("the chat's check says what was found and gives the hidden text", () => {
  set("ask");
  const c = checkText("mistral/devstral", `my key ${key}, mail me at dana.levi@gmail.com`);
  assert.equal(c.risk, "may");
  assert.equal(c.mode, "ask");
  assert.deepEqual(c.found.map((f) => f.kind).sort(), ["email", "key"]);
  assert.equal(c.hidden, "my key [key hidden], mail me at [email hidden]");
  assert.deepEqual(checkText("ollama/llama3", key).found, []);
  setPrivacyGuard(undefined);
});

test("an unattended run is not stopped by the user folder alone in what it read (it is hidden)", () => {
  set("ask");
  const read: AgentMessage[] = [
    { role: "user", content: "fix the test" },
    { role: "tool", toolCallId: "a1", toolName: "bash", content: "at /home/dana/app/src/x.ts:3\nat /home/dana/app/src/y.ts:9" },
  ];
  const r = guardMessages("opencode-go/big-pickle-contributor-free", read, { unattended: true });
  assert.equal(r.hidden, 2);
  assert.ok(!JSON.stringify(r.messages).includes("/home/dana"));
});

test("a made-up key in a file an unattended run read is hidden but does not stop it", () => {
  set("ask");
  const fake = ["ghp", "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"].join("_");
  const read: AgentMessage[] = [
    { role: "user", content: "fix the test" },
    { role: "tool", toolCallId: "a1", toolName: "read", content: `const token = "${fake}";` },
  ];
  const r = guardMessages("opencode-go/big-pickle-contributor-free", read, { unattended: true });
  assert.ok(r.hidden >= 1);
  assert.ok(!JSON.stringify(r.messages).includes(fake));
});

test("readLeaks: what a command printed stops an outside coder for a password or key, not for the user's folder", () => {
  set("ask");
  assert.match(readLeaks("DB_PASSWORD=hunter2hunter")!, /password/);
  assert.ok(readLeaks(`token ${key}`));
  assert.equal(readLeaks("/home/dana/app/src/a.ts:1: export const a = 1;"), undefined);
  assert.equal(readLeaks(""), undefined);
});

test("made-up passwords and empty private-key headers in a file do not stop a run; real-looking ones still do", () => {
  set("ask");
  const run = (content: string) => guardMessages("opencode-go/big-pickle-contributor-free", [{ role: "user", content: "fix" }, { role: "tool", toolCallId: "a1", content }], { unattended: true });
  const header = ["-----BEGIN", "PRIVATE KEY-----"].join(" ");
  const footer = ["-----END", "PRIVATE KEY-----"].join(" ");
  const skip = (e: unknown) => isPrivacySkip((e as Error).message);
  assert.doesNotThrow(() => run('const password = "test-password-1";'));
  assert.doesNotThrow(() => run(`const sample = "${header}\\nabc\\n${footer}";`));
  assert.throws(() => run('const password = "q8Zr2LpX7vNw4";'), skip);
  const body = Array.from({ length: 30 }, (_, i) => `MIIEvQIBADANBgkqhkiG9w0BAQEFAASC${i.toString(36)}q${(i * 7919).toString(36)}Zx`).join("\n");
  assert.throws(() => run(`${header}\n${body}\n${footer}`), skip);
});
