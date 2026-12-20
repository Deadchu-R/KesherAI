import assert from "node:assert/strict";
import test from "node:test";
import { taskText } from "./connector-text.js";
import type { ConnectorAnswer } from "./hub-connector.js";

test("taskText shows the tokens and the reason for the place in line", () => {
  const task = { taskId: "t1", title: "x", state: "waiting", executor: "claude", tokens: 42_000, lineReason: "next in the code line", stepLog: [] };
  const text = taskText({ task } as unknown as ConnectorAnswer);
  assert.match(text, /42000 tok · Line: next in the code line/);
  assert.doesNotMatch(taskText({ task: { ...task, tokens: undefined, lineReason: undefined } } as unknown as ConnectorAnswer), /tok|Line:/);
});
