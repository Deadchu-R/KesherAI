import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { MODEL_SETTING_KEYS, applyModelSettings } from "./models-settings.js";

test("the keys are kesherd's", async () => {
  const source = await readFile(new URL("../../../../apps/kesherd/crates/kesher-core/src/engines/model_settings.rs", import.meta.url), "utf8");
  const list = /const KEYS[^=]*= &\[\n([\s\S]*?)\n\];/.exec(source)![1]!;
  const rust = [...list.matchAll(/&\[([^\]]*)\]/g)].map((m) => [...m[1]!.matchAll(/"([^"]*)"/g)].map((p) => p[1]).join("."));
  assert.deepEqual(rust, [...MODEL_SETTING_KEYS]);
});

test("changes are made and removed, and again changes nothing", () => {
  const config = { remoteToken: "made-up", engines: { parallel: 2, lastModel: "old" } };
  const outbox = {
    seq: 4,
    changes: [
      { seq: 1, path: ["engines", "lastModel"], value: "new" },
      { seq: 2, path: ["engines", "parallel"] },
      { seq: 3, path: ["engines", "calibrations", "m.v2.gguf"], value: { rows: [] } },
      { seq: 4, path: ["comfyui", "gpu"] },
    ],
  };
  const want = { remoteToken: "made-up", engines: { lastModel: "new", calibrations: { "m.v2.gguf": { rows: [] } } } };
  assert.equal(applyModelSettings(config, outbox), 4);
  assert.deepEqual(config, want);
  assert.equal(applyModelSettings(config, outbox), 4);
  assert.deepEqual(config, want);
});

test("a value of another shape is not taken, and the chat model stays a local one", () => {
  const config: Record<string, unknown> = { activeModels: { chat: "llamacpp/a" } };
  const bad: [string[], unknown][] = [
    [["activeModels", "chat"], "anthropic/x"],
    [["engines", "parallel"], "2"],
    [["engines", "noDayLoads"], 0],
    [["engines", "gpus", "use"], ["0"]],
    [["engines", "calibrations", "m"], [1]],
    [["engines", "lastModel"], { path: "x" }],
  ];
  assert.equal(applyModelSettings(config, { changes: bad.map(([path, value], i) => ({ seq: i + 1, path, value })) }), 0);
  assert.deepEqual(config, { activeModels: { chat: "llamacpp/a" } });
  assert.equal(applyModelSettings(config, { changes: [{ seq: 7, path: ["activeModels", "chat"], value: "llamacpp/b" }] }), 7);
});

test("a path, an argument, another key and a prototype are not taken", () => {
  const config: Record<string, unknown> = {};
  const changes = [["engines", "draftModel"], ["engines", "modelSettings", "m"], ["engines", "llamaServerPath"], ["modelFolders"], ["remoteToken"], ["engines", "calibrations", "__proto__"]].map((path, i) => ({ seq: i + 1, path, value: "x" }));
  assert.equal(applyModelSettings(config, { changes }), 0);
  assert.deepEqual(config, {});
  assert.equal(applyModelSettings(config, null), 0);
});
