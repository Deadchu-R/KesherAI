import assert from "node:assert/strict";
import { test } from "node:test";
import { applyOutbox, parseLeaseEvents, parseOutbox, type AgentHubState } from "./research-agents.js";
import { checkCodeDiff, closeCodeLease, CODE_LIMITS, codeAgentPrompt, codeKey, codeRules, codeTaskId, codeTitle, manualCodePrompt, packCode, parseCodeSubmission, parsePackedCode, pullCodes, safeDiffPath, scheduleCodePrompt } from "./code-agents.js";
import { unpackGeminiSubmission } from "./design-submit.js";

const GOOD = "diff --git a/apps/web/src/a.ts b/apps/web/src/a.ts\n--- a/apps/web/src/a.ts\n+++ b/apps/web/src/a.ts\n@@ -1 +1,2 @@\n-const a = 1;\n+const a = 2;\n+const b = 3;\n";
const outbox = parseOutbox({ rev: "r1", at: 1, agents: 2, leaseHours: 3, ending: "", items: [], codes: [{ id: "t1", title: "KesherAI-C#t1 One", prompt: "task one\n  indented" }, { id: "t2", title: "KesherAI-C#t2 Two", prompt: "task two" }], codeEnding: "RULES" })!;
const fresh = (): AgentHubState => applyOutbox({ leases: {}, done: [] }, outbox);

test("a clean diff: its files and the lines it adds", () => {
  const r = checkCodeDiff(GOOD);
  assert.ok(r.ok);
  assert.deepEqual(r.files, [{ path: "apps/web/src/a.ts", status: "modify", added: ["const a = 2;", "const b = 3;"] }]);
  assert.ok(r.diff.endsWith("\n"));
});

test("a Markdown fence and CRLF around a diff are taken off; words before it are refused", () => {
  const r = checkCodeDiff("```diff\n" + GOOD.replace(/\n/g, "\r\n") + "```");
  assert.ok(r.ok && r.diff === GOOD);
  const w = checkCodeDiff("Here is the diff:\n" + GOOD);
  assert.ok(!w.ok && /must start with a "diff --git/.test(w.error));
  assert.ok(!checkCodeDiff("   ").ok);
  assert.ok(!checkCodeDiff(42).ok);
});

test("new files and deletions are told apart; the added lines of a new file are all there", () => {
  const add = checkCodeDiff("diff --git a/src/n.ts b/src/n.ts\nnew file mode 100644\nindex 0000000..e69de29\n--- /dev/null\n+++ b/src/n.ts\n@@ -0,0 +1,2 @@\n+export const n = 1;\n+++ not a header\n");
  assert.ok(add.ok && add.files[0]!.status === "add" && add.files[0]!.added.length === 2, "a hunk line that starts with +++ is content");
  const del = checkCodeDiff("diff --git a/src/o.ts b/src/o.ts\ndeleted file mode 100644\nindex e69de29..0000000\n--- a/src/o.ts\n+++ /dev/null\n@@ -1 +0,0 @@\n-x\n");
  assert.ok(del.ok && del.files[0]!.status === "delete");
});

test("refused shapes: binary, rename, copy, mode changes, symlink or executable files, too many files, a file twice, a path outside", () => {
  const no = (diff: string, re: RegExp) => {
    const r = checkCodeDiff(diff);
    assert.ok(!r.ok && re.test(r.error), r.ok ? "accepted" : r.error);
  };
  no("diff --git a/i.png b/i.png\nnew file mode 100644\nGIT binary patch\nliteral 1\n", /binary/);
  no("diff --git a/i.png b/i.png\nBinary files a/i.png and b/i.png differ\n", /binary/);
  no("diff --git a/a.ts b/b.ts\nsimilarity index 90%\nrename from a.ts\nrename to b.ts\n", /rename or copy/);
  no("diff --git a/a.ts b/a.ts\nold mode 100644\nnew mode 100755\n", /mode change/);
  no("diff --git a/l b/l\nnew file mode 120000\n--- /dev/null\n+++ b/l\n@@ -0,0 +1 @@\n+x\n", /plain file/);
  no("diff --git a/x.sh b/x.sh\nnew file mode 100755\n--- /dev/null\n+++ b/x.sh\n@@ -0,0 +1 @@\n+x\n", /plain file/);
  no(GOOD.replace(/apps\/web\/src\/a\.ts/g, "../etc/passwd"), /not accepted/);
  no(GOOD.replace(/apps\/web\/src\/a\.ts/g, ".git/hooks/pre-commit"), /not accepted/);
  no(GOOD.replace(/apps\/web\/src\/a\.ts/g, "/abs/a.ts").replace("a//abs", "a/abs"), /./);
  no(GOOD + GOOD, /appears twice/);
  const many = Array.from({ length: 5 }, (_, i) => GOOD.replace(/a\.ts/g, `f${i}.ts`)).join("");
  no(many, /5 files; this task allows at most 4/);
  assert.ok(!checkCodeDiff(GOOD, 0).ok, "the task's own maxFiles counts");
  no(`${GOOD}${"+x\n".repeat(CODE_LIMITS.diffChars)}`, /the most is 60000/);
});

test("safe paths: plain repository paths only", () => {
  for (const p of ["a.ts", "apps/web/src/a.tsx", ".github/x.yml", "packages/core/src/a-b_c.test.ts"]) assert.ok(safeDiffPath(p), p);
  for (const p of ["", "../a", "a/../b", "/a", "a//b", ".git/config", "x/.GIT/y", "a b", "a\\b", "é.ts", "a/./b"]) assert.ok(!safeDiffPath(p), p);
});

test("kesher_submit_code arguments: task_id, diff and the agent letter; nothing else", () => {
  assert.deepEqual(parseCodeSubmission({ task_id: " t1 ", agent: "e", diff: GOOD }), { ok: true, value: { taskId: "t1", agent: "E", diff: GOOD } });
  for (const bad of [{ diff: GOOD }, { task_id: "a b", diff: GOOD }, { task_id: "t1" }, { task_id: "t1", diff: GOOD, extra: 1 }, { task_id: "t1", diff: GOOD, agent: "Z" }, null, []]) assert.ok(!parseCodeSubmission(bad).ok, JSON.stringify(bad));
});

test("a code submission is packed, marked as code and read back by the PC; research and design parsing do not take it", async () => {
  const parts = await packCode({ taskId: "t1", agent: "E", diff: GOOD });
  assert.ok(parts);
  const back = await unpackGeminiSubmission(parts!);
  assert.deepEqual(back, { kind: "code", value: { taskId: "t1", agent: "E", diff: GOOD } });
  assert.equal(parsePackedCode({ taskId: "t1", diff: "not a diff" }), undefined);
  assert.equal(await codeKey({ taskId: "t1", diff: GOOD }), await codeKey({ taskId: "t1", diff: GOOD }));
  assert.notEqual(await codeKey({ taskId: "t1", diff: GOOD }), await codeKey({ taskId: "t2", diff: GOOD }));
});

test("the outbox keeps code items with their line breaks and indentation; broken ones are dropped; at most 3", () => {
  assert.equal(outbox.codes?.[0]?.prompt, "task one\n  indented");
  const broken = parseOutbox({ rev: "r", items: [], codes: [{ id: "a", title: "t", prompt: "x" }, { id: "a", title: "t", prompt: "dup" }, { id: "b c", title: "t", prompt: "x" }] })!;
  assert.deepEqual(broken.codes?.map((c) => c.id), ["a"], "a repeated id and a bad id are dropped");
  assert.equal(parseOutbox({ rev: "r", items: [], codes: [{ id: "c", title: "", prompt: "x" }, { id: "d", title: "t", prompt: "  " }] })?.codes, undefined, "no title or no prompt: dropped");
  const many = parseOutbox({ rev: "r", items: [], codes: ["a", "b", "c", "d", "e"].map((id) => ({ id, title: "t", prompt: "x" })) })!;
  assert.deepEqual(many.codes?.map((c) => c.id), ["a", "b", "c"]);
  assert.equal(parseOutbox({ rev: "r", items: [] })?.codes, undefined);
});

test("kesher_next_code: one task per agent, the same task again, never a task another agent leases, idle when none", () => {
  let s = fresh();
  const a = pullCodes(s, "E", 1000);
  assert.equal(a.items.length, 1);
  assert.equal(a.items[0]!.id, "t1");
  assert.match(a.items[0]!.prompt, /task one\n {2}indented[\s\S]*RULES[\s\S]*kesher_submit_code once with task_id "t1", agent "E"/);
  assert.deepEqual(a.events.map((e) => [e.event, e.queue, e.agent, e.id]), [["leased", "code", "E", "t1"]]);
  s = a.state;
  assert.equal(pullCodes(s, "E", 2000).items[0]!.id, "t1", "idempotent for the holder");
  assert.equal(pullCodes(s, "F", 2000).items[0]!.id, "t2", "another agent gets the next free task, not t1");
  const taken = pullCodes(pullCodes(s, "F", 2000).state, "G", 2000);
  assert.deepEqual(taken.items, [], "nothing left: idle");
  assert.equal(taken.events[0]!.event, "idle");
  assert.deepEqual(pullCodes({ leases: {}, done: [] }, "E", 1).items, [], "no outbox: idle");
});

test("a lease is 3 hours; it expires back to the queue; design and research leases are not code leases", () => {
  const a = pullCodes(fresh(), "E", 0);
  assert.equal(a.items[0]!.until, 3 * 3_600_000);
  const later = pullCodes(a.state, "F", 3 * 3_600_000 + 1);
  assert.ok(later.events.some((e) => e.event === "expired" && e.id === "t1"));
  assert.equal(later.items[0]!.id, "t1", "the expired task is offered again");
  assert.deepEqual(a.state.leases, {}, "code leases are kept apart from research leases");
  assert.deepEqual(Object.keys(a.state.codeLeases ?? {}), ["t1"]);
});

test("closing a lease: only the holder, only while it lasts; the task is then done and not offered again", () => {
  const a = pullCodes(fresh(), "E", 0);
  const wrong = closeCodeLease(a.state, "t1", "F", 10);
  assert.ok("error" in wrong && /leased to agent E, not F/.test(wrong.error));
  const stale = closeCodeLease(a.state, "t1", "E", 4 * 3_600_000);
  assert.ok("error" in stale && /not leased to you/.test(stale.error));
  assert.ok("error" in closeCodeLease(a.state, "t2", "E", 10));
  const ok = closeCodeLease(a.state, "t1", undefined, 10);
  assert.ok(!("error" in ok));
  assert.deepEqual(ok.events.map((e) => [e.event, e.queue, e.agent, e.id]), [["done", "code", "E", "t1"]]);
  assert.equal(pullCodes(ok.state, "E", 20).items[0]!.id, "t2");
});

test("lease events of the code queue are read by the PC with their queue", () => {
  const ev = parseLeaseEvents([{ event: "leased", agent: "E", id: "t1", at: 1, queue: "code" }, { event: "done", agent: "A", id: "d", at: 2, queue: "design" }, { event: "idle", agent: "A", at: 3 }]);
  assert.deepEqual(ev.map((e) => e.queue), ["code", "design", undefined]);
});

test("ids, titles, rules and the chat prompts", () => {
  assert.equal(codeTaskId("r-20261202-87-r2"), "r-20261202-87");
  assert.equal(codeTaskId("r-20261202-87"), "r-20261202-87");
  assert.equal(codeTitle("t1", "Fix   the\nlabel"), "KesherAI-C#t1 Fix the label");
  const rules = codeRules();
  assert.match(rules, /ONE unified diff/);
  assert.match(rules, /Hebrew and English/);
  assert.match(rules, /secrets/);
  assert.match(codeAgentPrompt({ id: "t1", title: "T", prompt: "P" }, "R", "F"), /^P\n\nR\n\nWhen the diff is ready/);
  for (const p of [manualCodePrompt("E"), scheduleCodePrompt("F")]) {
    assert.match(p, /kesher_next_code with agent "[EF]"/);
    assert.match(p, /kesher_submit_code/);
    assert.match(p, /If it returns idle, reply only "idle"\./);
  }
});
