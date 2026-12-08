import assert from "node:assert/strict";
import { test } from "node:test";
import { groupByKind, personaKind, PERSONA_KINDS, promptKind, PROMPT_KINDS } from "./editable-groups";
import { categoryHue } from "./category-hue";

test("personaKind: agent beats knowledge beats chat; blanks do not count", () => {
  assert.equal(personaKind({ agentWhen: "review code", knowledge: "docs" }), "agent");
  assert.equal(personaKind({ agentWhen: "  ", knowledge: "docs" }), "knowledge");
  assert.equal(personaKind({ knowledge: "" }), "chat");
  assert.equal(personaKind({}), "chat");
});

test("promptKind tells forms, input and fixed text apart", () => {
  assert.equal(promptKind({ text: "Translate {{input}}" }), "input");
  assert.equal(promptKind({ text: "Write in {{tone | select:options=[\"a\"]}} {{input}}" }), "form");
  assert.equal(promptKind({ text: "Hello {{ name }}" }), "form");
  assert.equal(promptKind({ text: "Just text" }), "fixed");
});

test("groupByKind keeps order, drops empty groups and filters", () => {
  const ps = [{ id: 1, text: "a" }, { id: 2, text: "{{input}}" }, { id: 3, text: "b" }];
  assert.deepEqual(groupByKind(ps, PROMPT_KINDS, promptKind).map((g) => [g.kind, g.items.map((i) => i.id)]), [["input", [2]], ["fixed", [1, 3]]]);
  assert.deepEqual(groupByKind(ps, PROMPT_KINDS, promptKind, "fixed").map((g) => g.kind), ["fixed"]);
  assert.deepEqual(groupByKind([], PERSONA_KINDS, personaKind), []);
});

test("every group has its own hue", () => {
  assert.equal(new Set(PERSONA_KINDS.map(categoryHue)).size, 3);
  assert.equal(new Set(PROMPT_KINDS.map(categoryHue)).size, 3);
});
