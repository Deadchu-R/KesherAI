import { test } from "node:test";
import assert from "node:assert/strict";
import { resumeChatTools } from "./chat-tools-resume.js";
import type { ResumeItem } from "./resume-board.js";

const item = (id: string, auto: boolean): ResumeItem => ({ id, source: "chat", kind: "chat", title: `Title ${id}`, at: "2026-12-22T10:00:00.000Z", auto, ref: id });

test("running_work: lists by default, asks first only to continue or drop, and acts as from the phone", async () => {
  const acts: string[] = [];
  const [tool] = resumeChatTools(() => ({
    list: async () => ({ items: [item("chat:a", false), item("download:b", true)] }),
    act: async (id, action, ctx) => (acts.push(`${action} ${id} ${ctx.local}`), true),
  }));
  assert.equal(tool!.askFirst?.({}), undefined);
  assert.match(tool!.askFirst?.({ action: "continue", id: "chat:a" }) ?? "", /chat:a/);
  assert.match(tool!.askFirst?.({ action: "drop", id: "chat:a" }) ?? "", /Drop/);
  assert.match((await tool!.run({}, {} as never)).output, /^2 waiting[^\n]*\n- chat:a: Title chat:a \(chat;/);
  await tool!.run({ action: "continue", id: "chat:a" }, {} as never);
  await tool!.run({ action: "drop", id: "download:b" }, {} as never);
  assert.deepEqual(acts, ["continue chat:a false", "drop download:b false"]);
  await assert.rejects(tool!.run({ action: "continue", id: "download:b" }, {} as never), /by itself/);
  await assert.rejects(tool!.run({ action: "drop", id: "nope" }, {} as never), /No such item/);
  await assert.rejects(tool!.run({ action: "wipe" }, {} as never), /list/);
});

test("running_work: an empty card, and no card at all", async () => {
  const [empty] = resumeChatTools(() => ({ list: async () => ({ items: [] }), act: async () => false }));
  assert.match((await empty!.run({}, {} as never)).output, /^Nothing was cut off/);
  const [none] = resumeChatTools(() => undefined);
  await assert.rejects(none!.run({}, {} as never), /no card/);
});
