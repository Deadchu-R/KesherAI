import assert from "node:assert/strict";
import test from "node:test";
import { connectorCompatTools } from "./connector-compat-tool.js";

test("connector_compat is read only, answers in text and opens its surface", async () => {
  const [tool] = connectorCompatTools({ input: async () => ({ plugins: [], extensions: [], connectors: [{ id: "c", name: "Cloud", transport: "http", enabled: true, status: { id: "c", state: "needs-sign-in", tools: [] } }] }), now: () => 42 });
  assert.equal(tool!.risk, "read");
  assert.equal(tool!.spec.name, "connector_compat");
  const r = await tool!.run({} as never, {} as never);
  assert.match(String(r.output), /connector Cloud: not.*to do: sign-in/);
  assert.deepEqual(r.surface, { kind: "connector-compat", data: { at: 42 } });
});
