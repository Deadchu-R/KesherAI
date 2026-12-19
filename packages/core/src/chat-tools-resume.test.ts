import assert from "node:assert/strict";
import { test } from "node:test";
import { groupOfTool, groupsByWords } from "./chat-tool-groups.js";
import { resumeChatTools } from "./chat-tools-resume.js";
import type { ResumeContext, ResumeItem } from "./resume-board.js";

function rig() {
  let items: ResumeItem[] = [
    { id: "chats:c-1", source: "chats", kind: "chat", title: "Trip plan", detail: "web_search", at: "2026-12-19T10:00:00Z", auto: false },
    { id: "downloads:d-1", source: "downloads", kind: "download", title: "model.gguf", at: "2026-12-19T09:00:00Z", auto: true },
  ];
  const acts: Array<[string, string, ResumeContext]> = [];
  const [tool] = resumeChatTools({
    async list() {
      return { reason: "update", items };
    },
    async act(id, action, ctx) {
      if (!items.some((i) => i.id === id)) return false;
      acts.push([id, action, ctx]);
      items = items.filter((i) => i.id !== id);
      return true;
    },
  });
  return { tool: tool!, acts };
}

test("resume_work lists the card's items with their ids and marks the ones that go on by themselves", async () => {
  const { tool } = rig();
  assert.equal(tool.askFirst!({ action: "list" }), undefined);
  const out = (await tool.run({ action: "list" }, undefined as never)).output;
  assert.match(out, /2 waiting \(after the update\)/);
  assert.match(out, /chats:c-1 \[chat\] Trip plan — web_search/);
  assert.match(out, /downloads:d-1 .*continues by itself/);
});

test("resume_work asks first, then continues or drops one item as a remote request", async () => {
  const r = rig();
  assert.match(r.tool.askFirst!({ action: "continue", id: "chats:c-1" })!, /Continue chats:c-1/);
  assert.match(r.tool.askFirst!({ action: "drop", id: "downloads:d-1" })!, /Drop downloads:d-1/);
  assert.match((await r.tool.run({ action: "continue", id: "chats:c-1" }, undefined as never)).output, /Continuing chats:c-1/);
  assert.match((await r.tool.run({ action: "drop", id: "downloads:d-1" }, undefined as never)).output, /Dropped/);
  assert.deepEqual(r.acts, [
    ["chats:c-1", "continue", { local: false }],
    ["downloads:d-1", "drop", { local: false }],
  ]);
  assert.match((await r.tool.run({ action: "drop", id: "chats:c-1" }, undefined as never)).output, /no longer waiting/);
  assert.match((await r.tool.run({ action: "list" }, undefined as never)).output, /Nothing waits/);
});

test("resume_work never continues an item that goes on by itself, and checks its input", async () => {
  const r = rig();
  await assert.rejects(r.tool.run({ action: "continue", id: "downloads:d-1" }, undefined as never), /only be dropped/);
  await assert.rejects(r.tool.run({ action: "continue" }, undefined as never), /item's id/);
  await assert.rejects(r.tool.run({ action: "stop", id: "chats:c-1" }, undefined as never), /list, continue or drop/);
  assert.equal(r.acts.length, 0);
});

test("resume_work has its own chat tool group, reached by Hebrew and English words", () => {
  assert.equal(groupOfTool("resume_work"), "resume");
  assert.ok(groupsByWords("תמשיך את מה שנעצר אחרי העדכון").includes("resume"));
  assert.ok(groupsByWords("continue what was running before the restart").includes("resume"));
});
