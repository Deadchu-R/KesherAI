import { test } from "node:test";
import assert from "node:assert/strict";
import { marketAddsLine, marketAddWords } from "./market-adds-view.js";

test("each part is worded in Hebrew and English with its count and names", () => {
  assert.equal(marketAddWords({ kind: "commands", count: 1 }, false), "1 command");
  assert.equal(marketAddWords({ kind: "commands", count: 2 }, true), "2 פקודות");
  assert.equal(marketAddWords({ kind: "hooks", count: 3, names: ["PreToolUse", "Stop"] }, false), "3 hooks (PreToolUse, Stop)");
  assert.equal(marketAddWords({ kind: "mcpServers", count: 5, names: ["a", "b", "c", "d", "e"] }, false), "5 MCP servers (a, b, c, d…)");
  assert.equal(marketAddWords({ kind: "nope" as never, count: 1 }, false), "", "an unknown kind says nothing");
});

test("the line is shown only when the entry defines something, and says when approval waits", () => {
  assert.equal(marketAddsLine(undefined, true), undefined);
  assert.equal(marketAddsLine([], false), undefined);
  assert.deepEqual(marketAddsLine([{ kind: "commands", count: 1 }], false), { text: "Defined by the marketplace: 1 command", needsApproval: false });
  const he = marketAddsLine([{ kind: "skills", count: 2 }, { kind: "mcpServers", count: 1, names: ["api"] }], true)!;
  assert.equal(he.text, "מוגדר בחנות עצמה: 2 מיומנויות · 1 שרת MCP (api)");
  assert.equal(he.needsApproval, true);
});
