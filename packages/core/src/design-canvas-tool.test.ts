import assert from "node:assert/strict";
import { test } from "node:test";
import { designCanvasText, designCanvasTools } from "./design-canvas-tool.js";

test("design_canvas_status: counts by category, safe on broken items; opens the design-canvas surface; read only", async () => {
  const list = [
    { id: "a", screen: "Usage", state: "new", receivedAt: "2" },
    { id: "b", screen: "Usage › x", state: "accepted", receivedAt: "1" },
    { id: "c", screen: "Agents", state: "closed" },
    { nope: true },
    null,
  ];
  const text = designCanvasText(list);
  assert.match(text, /- Usage: 1 waiting for a decision, 1 approved, 2 on the canvas\./);
  assert.doesNotMatch(text, /Agents/);
  assert.match(designCanvasText(undefined), /empty/);
  const [tool] = designCanvasTools({ now: () => 7, store: () => ({ list: async () => list as never }) });
  assert.deepEqual([tool!.spec.name, tool!.risk], ["design_canvas_status", "read"]);
  const r = (await tool!.run({}, {} as never)) as { surface: unknown };
  assert.deepEqual(r.surface, { kind: "design-canvas", data: { at: 7 } });
  const [none] = designCanvasTools({ store: () => undefined });
  assert.match(((await none!.run({}, {} as never)) as { output: string }).output, /not ready/);
});
