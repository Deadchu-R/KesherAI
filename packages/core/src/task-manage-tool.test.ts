import { test } from "node:test";
import assert from "node:assert/strict";
import type { TaskChatAnswer, TaskChatAsk } from "@kesher/shared";
import { manageTasksTool } from "./task-manage-tool.js";

test("manage_tasks: say goes to the task chat, a proposal shows its id and the bulk note, apply carries the confirm", async () => {
  const seen: TaskChatAsk[] = [];
  const tool = manageTasksTool(async (ask): Promise<TaskChatAnswer> => {
    seen.push(ask);
    return ask.op === "say"
      ? { chatId: ask.chatId, kind: "reply", text: "Skip duplicates (2)", proposal: { id: "p1", destructive: true, actions: [{ op: "skip", taskId: "a", title: "Dup" }] } }
      : { chatId: ask.chatId, kind: "applied", text: "1/1", proposalId: "p1", done: 1, failed: 0 };
  });
  assert.equal(tool.risk, "write", "the chat's permission mode asks before it changes anything");
  const said = await tool.run({ op: "say", text: "skip duplicates" }, {} as never);
  assert.match(said.output, /proposalId: p1 \(closes several tasks: apply needs confirm_bulk=true/);
  const applied = await tool.run({ op: "apply", proposal_id: "p1", confirm_bulk: true }, {} as never);
  assert.equal(applied.output, "1/1");
  assert.deepEqual([seen[1]!.op, seen[1]!.proposalId, seen[1]!.confirmBulk], ["apply", "p1", true]);
});

test("manage_tasks: a bad op or a missing proposal id is explained, and a desk that fails does not throw", async () => {
  const tool = manageTasksTool(async () => {
    throw new Error("no hub");
  });
  assert.match((await tool.run({ op: "dance" }, {} as never)).output, /Not understood/);
  assert.match((await tool.run({ op: "apply" }, {} as never)).output, /Not understood/);
  assert.match((await tool.run({ op: "log" }, {} as never)).output, /not available: no hub/);
});
