import assert from "node:assert/strict";
import { test } from "node:test";
import { inboxIdOf, inboxRef, needingPrompt, ADOPT_LIMIT } from "./research-adopt.js";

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
