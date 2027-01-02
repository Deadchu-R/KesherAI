import { test } from "node:test";
import assert from "node:assert/strict";
import { PluginProcess, type PluginParts } from "./plugin-process.js";
import { approvePlugin, runningPlugin, stopKesherdPlugins, type PluginLink, type PluginOptions, type RunningPlugin } from "./kesherd-plugins.js";

const options: PluginOptions = { id: "made-up", dir: "/made/plugin", main: "main.js", dataDir: "/made/data", settings: { a: 1 }, permissions: [], log: () => undefined };
const approval = { fingerprint: "f", permissions: [] };

/** A made-up kesherd. */
function fake(answers: Record<string, unknown>) {
  const sent: Array<Record<string, unknown>> = [];
  const link: PluginLink = async (command) => {
    sent.push(command);
    return answers[command.op as string] ?? { ok: true };
  };
  return { sent, link };
}

/** A made-up plugin in the app. */
function local() {
  const seen: string[] = [];
  const parts: PluginParts = { tools: [], categories: [], factories: [] };
  const make = (): RunningPlugin => ({ sandboxedFiles: true, start: async () => (seen.push("start"), parts), stop: async () => void seen.push("stop") });
  return { seen, parts, make };
}

test("the setting is off unless it says kesherd: the app's own process, and nothing is sent", () => {
  const k = fake({});
  for (const kesherd of [undefined, {}, { where: "app" as const, link: k.link }, { where: "kesherd" as const }]) assert.ok(runningPlugin(options, kesherd) instanceof PluginProcess);
  assert.equal(k.sent.length, 0);
});

test("kesherd starts, answers a tool with bytes, is told of a cancel, and stops", async () => {
  const k = fake({ start: { ok: true, files: true, tools: [{ name: "say" }], categories: [] }, call: { ok: true, value: { data: { $bytes: "AQID" } } } });
  const plugin = runningPlugin(options, { where: "kesherd", link: k.link, approval }, () => assert.fail("not in the app"));
  const parts = await plugin.start();
  assert.equal(plugin.sandboxedFiles, true);
  assert.deepEqual(k.sent[0], { op: "start", id: "made-up", dir: "/made/plugin", dataDir: "/made/data", settings: { a: 1 }, approval });
  const abort = new AbortController();
  const running = parts.tools[0]!.run({ word: "x" }, abort.signal);
  abort.abort();
  assert.deepEqual(await running, { data: Buffer.from([1, 2, 3]) });
  assert.equal(k.sent[2]!.callId, k.sent[1]!.callId);
  assert.equal(k.sent[2]!.op, "cancel");
  await plugin.stop();
  await stopKesherdPlugins(k.link);
  assert.deepEqual(k.sent.slice(-2).map((c) => c.op), ["stop", "stopAll"]);
});

test("a refusal is final; no answer or \"the app's\" runs it in the app", async () => {
  const refused = fake({ start: { ok: false, error: "The files changed." } });
  await assert.rejects(runningPlugin(options, { where: "kesherd", link: refused.link }, () => assert.fail("not in the app")).start(), /files changed/);

  for (const link of [fake({ start: { ok: true, app: true } }).link, async () => Promise.reject(new Error("no kesherd"))]) {
    const app = local();
    const plugin = runningPlugin(options, { where: "kesherd", link, approval }, app.make);
    assert.equal(await plugin.start(), app.parts);
    await plugin.stop();
    assert.deepEqual(app.seen, ["start", "stop"]);
  }

  // No answer: kesherd is told to stop before the app runs it, so a start on its way does not run twice.
  const sent: unknown[] = [];
  const silent: PluginLink = async (command) => {
    sent.push(command.op);
    if (command.op === "start") throw new Error("no answer");
    return { ok: true };
  };
  await runningPlugin(options, { where: "kesherd", link: silent, approval }, local().make).start();
  assert.deepEqual(sent, ["start", "stop"]);

  const k = fake({ approve: { ok: true, ...approval } });
  assert.deepEqual(await approvePlugin(k.link, "/made/plugin"), approval);
});
