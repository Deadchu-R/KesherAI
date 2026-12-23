/** The ready ComfyUI flows kesherd carries (K133) are the app's: run tools/identity/fixtures/engine-speech.ts after a change. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { readyFlows } from "./comfy-flows.js";

test("kesherd's ready flows are the app's", async () => {
  const flows = readyFlows();
  for (const f of flows) for (const node of Object.values(f.flow)) if (typeof node.inputs.seed === "number") node.inputs.seed = 0;
  const saved = await readFile(new URL("../../../apps/kesherd/crates/kesher-core/src/engines/ready_flows.json", import.meta.url), "utf8");
  assert.deepEqual(JSON.parse(saved), JSON.parse(JSON.stringify(flows)));
});
