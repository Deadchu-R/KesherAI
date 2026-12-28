import assert from "node:assert/strict";
import { test } from "node:test";
import { quickChatTools } from "./chat-tools-quick.js";
import { changeQuickLarge, hhmm, QUICK_ASK_LIMITS, type AskInput } from "./quick-ask.js";

function rig() {
  const settings: { largeUntil?: number } = {};
  let saves = 0;
  const selections: Array<[string, string]> = [];
  const asked: AskInput[] = [];
  const tools = quickChatTools({
    async ask(input) {
      asked.push(input);
      if (input.prefer === "ghostcli") return { ok: false, error: "Daily limit reached.", ms: 1 };
      return { ok: true, text: "Up.", model: "codex/gpt-6-luna", ms: 2 };
    },
    async setModel(id, model) {
      selections.push([id, model]);
      return model ? { model } : {};
    },
    large: (action, end) => changeQuickLarge(settings, async () => void saves++, action, end),
  });
  return { tool: (name: string) => tools.find((tool) => tool.spec.name === name)!, asked, selections, settings, saves: () => saves };
}

test("set_task_model approves and forwards a task's override or reset to the inbox", async () => {
  const r = rig();
  const tool = r.tool("set_task_model");
  const override = { taskId: "r-1", model: "gpt-6.3-astra@high" };
  assert.match(tool.askFirst!(override)!, /r-1.*gpt-6\.3-astra@high/);
  assert.equal(r.selections.length, 0);
  assert.match((await tool.run(override, undefined as never)).output, /gpt-6\.3-astra@high/);
  assert.match((await tool.run({ ...override, model: "" }, undefined as never)).output, /executor default/);
  await assert.rejects(tool.run({ taskId: "r-1" }, undefined as never), /task ID and model/);
  assert.deepEqual(r.selections, [["r-1", "gpt-6.3-astra@high"], ["r-1", ""]]);
});

test("quick_ask checks the request and sends prefer and model through the quick-answer API service", async () => {
  const r = rig();
  const tool = r.tool("quick_ask");
  const result = await tool.run({ prompt: " Up or down? ", prefer: "codex", model: "gpt-6-luna" }, undefined as never);
  assert.deepEqual(JSON.parse(result.output), { ok: true, text: "Up.", model: "codex/gpt-6-luna", ms: 2 });
  assert.deepEqual(r.asked, [{ prompt: "Up or down?", prefer: "codex", model: "gpt-6-luna", maxTokens: QUICK_ASK_LIMITS.maxTokens }]);
  for (const input of [{ prompt: "x" }, { prompt: "x", prefer: "auto" }, { prompt: "", prefer: "codex" }, { prompt: "x", prefer: "codex", model: " " }]) {
    await assert.rejects(tool.run(input, undefined as never));
  }
  assert.equal(r.asked.length, 1);
  const limited = await tool.run({ prompt: "x", prefer: "ghostcli" }, undefined as never);
  assert.deepEqual(JSON.parse(limited.output), { ok: false, error: "Daily limit reached.", ms: 1 });
  assert.equal(r.asked[1]?.model, undefined);
});

test("quick_ask from a code chat sends the chat's folder, read at the time of the call", async () => {
  const asked: AskInput[] = [];
  let folder: string | undefined = "/projects/a";
  const tool = quickChatTools(
    { ask: async (input) => (asked.push(input), { ok: true, text: "Up.", model: "codex/m", ms: 1 }), setModel: async () => ({}), large: async () => ({ ok: true, text: "" }) },
    () => (folder === undefined ? undefined : { folder, unattended: false }),
  ).find((t) => t.spec.name === "quick_ask")!;
  await tool.run({ prompt: "x", prefer: "codex" }, undefined as never);
  folder = undefined;
  await tool.run({ prompt: "x", prefer: "codex" }, undefined as never);
  assert.deepEqual(asked[0]?.code, { folder: "/projects/a", unattended: false });
  assert.equal(asked[1]?.code, undefined);
});

test("quick_large shows status, requires an end to turn on, expires and turns off", async () => {
  const r = rig();
  const tool = r.tool("quick_large");
  const run = async (input: Record<string, unknown>) => (await tool.run(input, undefined as never)).output;
  assert.match(await run({ action: "show" }), /^Off/);
  assert.equal(tool.askFirst!({ action: "show" }), undefined);
  await assert.rejects(run({ action: "on" }), /needs when it ends/);
  await assert.rejects(run({ action: "on", until: "18:00", hours: 2 }), /Give until or hours/);
  await assert.rejects(run({ action: "on", hours: 13 }), /at most 12/);
  assert.equal(r.saves(), 0);
  assert.match(tool.askFirst!({ action: "on", hours: 2 })!, /2 hours/);
  assert.match(await run({ action: "on", hours: 2 }), /^On:.*until.*Never while a game plays/);
  assert.ok(r.settings.largeUntil! > Date.now());
  assert.ok((await run({ action: "status" })).includes(`On until ${hhmm(r.settings.largeUntil!)}`));
  assert.equal(r.saves(), 1);
  r.settings.largeUntil = Date.now() - 1;
  assert.match(await run({}), /^Off/);
  const clock = hhmm(Date.now() + 3_600_000);
  assert.ok((await run({ action: "on", until: clock })).includes(`until ${clock}`));
  assert.match(tool.askFirst!({ action: "off" })!, /Turn off/);
  assert.match(await run({ action: "off" }), /^Turned off/);
  assert.equal(r.settings.largeUntil, undefined);
  assert.equal(r.saves(), 3);
});

test("quick_ask asks first when the question holds a key: it leaves the computer to a provider", () => {
  const tool = rig().tool("quick_ask");
  assert.equal(tool.askFirst?.({ prompt: "Up or down?", prefer: "gemini" }), undefined);
  const key = `sk-ant-api03-${"a1B2c3D4".repeat(6)}`;
  assert.match(tool.askFirst?.({ prompt: `Why does ${key} fail?`, prefer: "gemini" }) ?? "", /gemini/);
  assert.match(tool.askFirst?.({ prompt: "Why?", system: key, prefer: "gemini" }) ?? "", /gemini/);
});
