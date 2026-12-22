import assert from "node:assert/strict";
import { test } from "node:test";
import { inboxIdOf, inboxRef, needingPrompt, researchRows, ADOPT_LIMIT } from "./research-adopt.js";

test("researchRows: a reader prompt with no inbox task is listed once with its KesherAI#n", () => {
  const rows = researchRows([{ id: 7, title: "Unity automation", status: "not-sent" }], new Set(["t1"]));
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.title, "KesherAI#7 Unity automation");
  assert.equal(rows[0]!.state, "waiting");
  assert.equal(rows[0]!.where, "research");
});

test("researchRows: states, deep mode and the report file", () => {
  const rows = researchRows([
    { id: 1, title: "KesherAI#1 a", status: "sent" },
    { id: 2, title: "KesherAI#2 b", status: "done", deep: true, file: "docs/r.md" },
    { id: 3, title: "KesherAI#3 c", status: "failed" },
  ], new Set());
  assert.deepEqual(rows.map((r) => [r.id, r.state, r.where, r.file]), [[3, "failed", "research", undefined], [2, "done", "deep-research", "docs/r.md"], [1, "running", "research", undefined]]);
  assert.equal(rows[1]!.title, "KesherAI#2 b");
});

test("researchRows: a prompt linked to an existing inbox task is not listed twice", () => {
  const ps = [{ id: 4, title: "KesherAI#4 x", status: "done", ref: "inbox:t9" }];
  assert.equal(researchRows(ps, new Set(["t9"])).length, 0);
  assert.equal(researchRows(ps, new Set()).length, 1);
});

test("research adopt: the ref round-trips and other refs are not inbox links", () => {
  assert.equal(inboxIdOf(inboxRef("r-20261205-80")), "r-20261205-80");
  assert.equal(inboxIdOf("Sync"), undefined);
  assert.equal(inboxIdOf(undefined), undefined);
});

test("research adopt: only waiting Gemini research tasks without a prompt, capped", () => {
  const t = (id: string, o: object = {}) => ({ id, title: `T ${id}`, kind: "research", executor: "gemini", status: "waiting", ...o });
  const tasks = [t("a"), t("b", { status: "running" }), t("c", { kind: "code" }), t("d", { executor: "claude" }), t("e", { title: " " }), t("f")];
  assert.deepEqual(needingPrompt(tasks, new Set(["f"])).map((x) => x.id), ["a"]);
  const many = Array.from({ length: ADOPT_LIMIT + 5 }, (_, i) => t(`m${i}`));
  assert.equal(needingPrompt(many, new Set()).length, ADOPT_LIMIT);
});
