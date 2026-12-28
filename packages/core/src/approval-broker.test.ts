import { test } from "node:test";
import assert from "node:assert/strict";
import { POLICY_REASON } from "@kesher/agent";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ApprovalBroker, classifyApproval, phoneApproveBlocked, remoteMayApprove } from "./approval-broker.js";

// These tests only classify and sign strings: no command here is ever run.

test("classifyApproval: commands by every chain part, policy files blocked, browser steps HIGH", () => {
  assert.equal(classifyApproval({ name: "run_command", input: { command: "git status" } }).level, "LOW");
  assert.equal(classifyApproval({ name: "run_command", input: { command: "npm install left-pad" } }).level, "MEDIUM");
  assert.equal(classifyApproval({ name: "run_command", input: { command: "ls && rm -rf ~" } }).level, "HIGH");
  const policy = classifyApproval({ name: "write_file", input: { path: ".kesher/policy.json" } });
  assert.deepEqual([policy.level, policy.blocked], ["HIGH", true]);
  assert.equal(classifyApproval({ name: "edit_file", input: { path: "src/a.ts" } }).level, "MEDIUM");
  // A link to a policy file: the path does not show it, the card's reason does.
  assert.equal(classifyApproval({ name: "write_file", input: { path: "notes.txt" }, reason: `This step ${POLICY_REASON} (notes.txt), so it always needs your approval at the computer.` }).blocked, true);
  assert.equal(classifyApproval({ name: "browser_click", control: { kind: "browser" } }).level, "HIGH");
  assert.equal(classifyApproval({ name: "something_else" }).level, "MEDIUM");
  assert.equal(classifyApproval({ name: "run_command", input: { command: "git status" } }, true).level, "HIGH");
  assert.equal(remoteMayApprove({ level: "MEDIUM", blocked: false }), true);
  assert.equal(remoteMayApprove({ level: "HIGH", blocked: false }), false);
  assert.equal(remoteMayApprove({ level: "MEDIUM", blocked: true }), false);
});

test("a challenge works once, for its own task and step, within 120 s", async () => {
  let now = 1_000_000;
  const b = new ApprovalBroker(undefined, undefined, () => now);
  assert.equal(b.ttlMs, 120_000);
  const { token, claims } = await b.issue("chat1", "req1", { level: "MEDIUM", blocked: false });
  assert.equal(claims.e, now + 120_000);
  assert.equal(await b.verify(token, "allow", "remote", { taskId: "chat1", step: "req2" }), "mismatch");
  assert.equal(await b.verify(token, "allow", "remote", { taskId: "chat1", step: "req1" }), "ok");
  assert.equal(await b.verify(token, "allow", "remote", { taskId: "chat1", step: "req1" }), "replayed");
  const late = await b.issue("chat1", "req3", { level: "LOW", blocked: false });
  now += 120_001;
  assert.equal(await b.verify(late.token, "deny", "remote"), "expired");
});

test("a changed or forged challenge is refused", async () => {
  const b = new ApprovalBroker();
  const { token } = await b.issue("c", "r", { level: "HIGH", blocked: false });
  const [payload, sig] = token.split(".") as [string, string];
  const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as Record<string, unknown>;
  const lowered = Buffer.from(JSON.stringify({ ...claims, r: "LOW" })).toString("base64url");
  assert.equal(await b.verify(`${lowered}.${sig}`, "allow", "remote"), "bad-signature");
  assert.equal(await b.verify(`${payload}.${"A".repeat(43)}`, "allow", "remote"), "bad-signature");
  assert.equal(await b.verify("not a token", "allow", "remote"), "malformed");
  assert.equal(await b.verify(`${payload}.${sig}.x`, "allow", "remote"), "malformed");
  // Another computer's key does not verify.
  const other = new ApprovalBroker();
  assert.equal(await other.verify(token, "deny", "remote"), "bad-signature");
});

test("HIGH and blocked steps: a remote device may deny, never approve; the desktop may approve", async () => {
  const b = new ApprovalBroker();
  const high = await b.issue("c", "r1", { level: "HIGH", blocked: false });
  assert.equal(await b.verify(high.token, "allow", "remote"), "desktop-only");
  assert.equal(await b.verify(high.token, "deny", "remote"), "replayed", "the refused answer spent the nonce");
  const high2 = await b.issue("c", "r2", { level: "HIGH", blocked: false });
  assert.equal(await b.verify(high2.token, "deny", "remote"), "ok");
  const blocked = await b.issue("c", "r3", { level: "MEDIUM", blocked: true });
  assert.equal(await b.verify(blocked.token, "allow", "remote"), "desktop-only");
  const desk = await b.issue("c", "r4", { level: "HIGH", blocked: false });
  assert.equal(await b.verify(desk.token, "allow", "desktop"), "ok");
});

test("two answers at once: exactly one is accepted", async () => {
  const b = new ApprovalBroker();
  const { token } = await b.issue("c", "r", { level: "LOW", blocked: false });
  const results = await Promise.all(Array.from({ length: 8 }, () => b.verify(token, "allow", "remote")));
  assert.deepEqual([results.filter((r) => r === "ok").length, results.filter((r) => r === "replayed").length], [1, 7]);
});

test("the store survives a restart (atomic file, no temp files left): a replay is still refused", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-broker-"));
  try {
    const file = join(dir, "approval-broker.json");
    const first = new ApprovalBroker(file);
    const { token } = await first.issue("c", "r", { level: "MEDIUM", blocked: false });
    const unused = await first.issue("c", "r2", { level: "MEDIUM", blocked: false });
    assert.equal(await first.verify(token, "allow", "remote"), "ok");
    const saved = JSON.parse(await readFile(file, "utf8")) as { v: number; spent: Record<string, number> };
    assert.equal(saved.v, 1);
    assert.equal(Object.keys(saved.spent).length, 1);
    assert.deepEqual((await readdir(dir)).filter((f) => f.endsWith(".tmp")), []);
    const second = new ApprovalBroker(file);
    assert.equal(await second.verify(token, "allow", "remote"), "replayed");
    assert.equal(await second.verify(unused.token, "allow", "remote"), "ok", "the same key after a restart");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a broken store file starts fresh with a new key (old challenges no longer verify)", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-broker-"));
  try {
    const file = join(dir, "approval-broker.json");
    const { token } = await new ApprovalBroker(join(dir, "other.json")).issue("c", "r", { level: "LOW", blocked: false });
    const { writeFile } = await import("node:fs/promises");
    await writeFile(file, "{not json");
    assert.equal(await new ApprovalBroker(file).verify(token, "allow", "remote"), "bad-signature");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("phoneApproveBlocked: when on, a remote yes to a HIGH step is refused; off, LOW/MEDIUM, Deny and the computer are not", () => {
  const high = { name: "run_command", input: { command: "ls && rm -rf ~" } };
  const medium = { name: "run_command", input: { command: "npm install left-pad" } };
  const low = { name: "run_command", input: { command: "git status" } };
  const on = { setting: true, local: false, decision: "allow" };
  assert.equal(phoneApproveBlocked(high, on), true);
  assert.equal(phoneApproveBlocked(high, { ...on, decision: "always" }), true);
  assert.equal(phoneApproveBlocked({ name: "browser_click", control: { kind: "browser" } }, on), true);
  assert.equal(phoneApproveBlocked(low, { ...on, forceHigh: true }), true);
  // Off (the default): as today.
  assert.equal(phoneApproveBlocked(high, { ...on, setting: false }), false);
  // LOW and MEDIUM are unaffected.
  assert.equal(phoneApproveBlocked(medium, on), false);
  assert.equal(phoneApproveBlocked(low, on), false);
  // A Deny always works, and the computer itself may approve.
  assert.equal(phoneApproveBlocked(high, { ...on, decision: "deny" }), false);
  assert.equal(phoneApproveBlocked(high, { ...on, local: true }), false);
});

test("phone answers count only from the owner's own account (6-NT, D5)", async () => {
  const b = new ApprovalBroker();
  const { token } = await b.issue("c1", "r1", { level: "LOW", blocked: false });
  assert.equal(await b.verify(token, "allow", "remote", undefined, { owner: "me", session: "other" }), "wrong-account");
  assert.equal(await b.verify(token, "allow", "remote", undefined, { owner: "me" }), "wrong-account");
  assert.equal(await b.verify(token, "allow", "remote", undefined, { owner: "me", session: "me" }), "ok");
});
