import { test } from "node:test";
import assert from "node:assert/strict";
import { SITES_TEXT_MAX, sitesText, sitesTools } from "./sites-tools.js";

test("sites tool: read only, lists both lists and opens its card with the read time", async () => {
  const tools = sitesTools({ allowed: () => [{ site: "example.com", level: "act", source: "always" }, { site: "*.docs.dev", level: "open", source: "always" }], blocked: () => ["bad.example"], now: () => 7 });
  assert.deepEqual(tools.map((t) => [t.spec.name, t.risk]), [["sites_status", "read"]]);
  const out = await tools[0]!.run({}, {} as never);
  assert.deepEqual(out.surface, { kind: "sites", data: { at: 7 } });
  assert.match(out.output, /Allowed sites \(2\)/);
  assert.match(out.output, /Open, click and type: example\.com/);
  assert.match(out.output, /Open and read only: \*\.docs\.dev/);
  assert.match(out.output, /Blocked sites \(1\), never opened: bad\.example/);
});

test("sites text: empty lists say so, the owner rule is named, long lists are cut", () => {
  const empty = sitesText([], []);
  assert.match(empty, /No allowed sites/);
  assert.match(empty, /No blocked sites/);
  assert.match(empty, /Only the owner/);
  const many = Array.from({ length: SITES_TEXT_MAX + 3 }, (_, i) => `s${i}.com`);
  assert.match(sitesText([], many), /and 3 more$/m);
  assert.doesNotMatch(sitesText([], many), new RegExp(`s${SITES_TEXT_MAX}\\.com`));
});
