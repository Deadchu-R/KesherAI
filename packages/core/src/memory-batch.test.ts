import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { consolidateMemory } from "./memory-batch.js";

describe("memory-batch consolidation", () => {
  it("deduplicates facts within a topic and reports removed count", async () => {
    const topics = [
      { title: "Work", facts: [{ text: "Works at KesherAI" }, { text: "Works at KesherAI" }, { text: "Lives in Tel Aviv" }] },
    ];
    const result = await consolidateMemory(topics, { dryRun: true });
    assert.equal(result.removed, 1);
    assert.equal(result.added, 2); // two unique facts survived
    assert.ok(!result.capped);
  });

  it("filters topics by validKeys whitelist", async () => {
    const topics = [
      { title: "Work", facts: [{ text: "Engineer" }] },
      { title: "Secrets", facts: [{ text: "API key sk-123" }] },
    ];
    const result = await consolidateMemory(topics, { validKeys: ["Work"], dryRun: true });
    // Secrets topic should be excluded entirely; only Work remains
    assert.equal(result.proposals?.filter((p) => p.topic === "Secrets").length ?? 0, 0);
    assert.ok(result.tokensUsed > 0);
  });

  it("caps tokens and drops lowest-value topics when over limit", async () => {
    const topics = [
      { title: "A", facts: [{ text: "Short" }] },
      { title: "B", facts: [{ text: "This is a much longer fact that consumes many tokens and should be dropped when the budget is very tight" }] },
    ];
    // Total tokens: A≈2, B≈27. Limit=10 forces Phase 3 to drop B so tokensUsed<=10 and capped=true.
    const result = await consolidateMemory(topics, { tokenLimit: 10, dryRun: true });
    assert.ok(result.tokensUsed <= 10);
    assert.equal(result.capped, true);
    assert.ok(result.removed >= 1);
  });

  it("returns zero changes for empty input", async () => {
    const result = await consolidateMemory([], {});
    assert.equal(result.added, 0);
    assert.equal(result.removed, 0);
    assert.equal(result.tokensUsed, 0);
    assert.ok(!result.capped);
  });
});