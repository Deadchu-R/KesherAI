import { test } from "node:test";
import assert from "node:assert/strict";
import { agentBoardOf, type AgentTaskLike } from "@kesher/shared";
import { boardWorthShowing, chipCount, DEFAULT_CHIPS, rowsFor } from "./agent-board-view.js";

const t = (id: string, status: string, allowedPaths: string[] = []): AgentTaskLike => ({ id, title: id, status, allowedPaths });
const board = () => agentBoardOf([t("a", "done"), t("b", "running"), t("c", "needs-approval"), t("d", "failed"), t("e", "waiting"), t("f", "skipped")], 0);

test("default chips hide finished tasks and keep the live ones, needs-you first", () => {
  assert.deepEqual(rowsFor(board(), DEFAULT_CHIPS, 10).map((r) => r.id), ["c", "d", "b", "e"]);
});

test("a skipped task shows and counts with done", () => {
  assert.deepEqual(rowsFor(board(), ["done"], 10).map((r) => r.id).sort(), ["a", "f"]);
  assert.equal(chipCount(board(), "done"), 2);
  assert.equal(chipCount(board(), "needs-you"), 1);
});

test("the row cap and an empty choice", () => {
  assert.equal(rowsFor(board(), DEFAULT_CHIPS, 2).length, 2);
  assert.equal(rowsFor(board(), [], 5).length, 0);
  assert.equal(rowsFor(board(), DEFAULT_CHIPS, -1).length, 0);
});

test("the strip shows only when something works, waits for the person, failed, or collides", () => {
  assert.equal(boardWorthShowing(agentBoardOf([t("a", "done"), t("b", "waiting")], 0)), false);
  assert.equal(boardWorthShowing(agentBoardOf([t("a", "waiting", ["x/**"]), t("b", "queued", ["x/y"])], 0)), true);
  assert.equal(boardWorthShowing(agentBoardOf([t("a", "running")], 0)), true);
  assert.equal(boardWorthShowing(agentBoardOf([], 0)), false);
});
