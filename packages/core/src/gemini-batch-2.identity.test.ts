import assert from "node:assert/strict";
import { test } from "node:test";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { GeminiBatches, livePublished, savedLimits } from "./gemini-batch.js";

test("gemini batch part 2: Rust identity fixture", async () => {
  const limits: unknown[] = [
    undefined, null, 3, {}, { perCopy: 4 }, { perCopy: 4.9, maxInFlight: 0, copyChars: 1 }, { perCopy: 99, maxInFlight: 1000, copyChars: 1e9 },
    { perCopy: "3", maxInFlight: null, copyChars: 2500.7 }, { perCopy: -1 },
  ];
  const now = Date.parse("2026-03-10T12:00:00.000Z");
  const at = (hoursAgo: number): string => new Date(now - hoursAgo * 3600_000).toISOString();
  const marks = { a: { done: "2026-01-01" }, b: { done: "" }, c: {} };
  const published: unknown[] = [
    undefined, {},
    { old: { at: at(10_000), ids: ["x"] }, fresh: { at: at(1), ids: ["a", "b"] }, done: { at: at(1), ids: ["a"] }, none: { at: at(1), ids: [] }, bad: { at: "no", ids: ["x"] }, newer: { at: at(0), ids: ["c"] }, same: { at: at(1), ids: ["x"] } },
    Object.fromEntries(Array.from({ length: 70 }, (_, i) => [`p${i}`, { at: at(i / 100), ids: ["x"] }])),
  ];
  const cases = [
    ...limits.flatMap((l) => [undefined, 1, 2].map((v) => ({ kind: "limits", limits: l ?? null, version: v ?? null, result: savedLimits({ limits: l as never, limitsVersion: v }) }))),
    ...published.map((p) => ({ kind: "live", published: p ?? null, marks, now, result: livePublished(p as never, marks as never, now) })),
  ];
  {
    const now = Date.UTC(2026, 0, 2, 3, 4, 5, 6);
    const marks = {
      "design:a": { at: "x", copied: true, title: "T" },
      "code:b": { at: "x", claimedAt: "y", copy: "c1", by: "gemini" },
      "research:1": { at: "x", done: true },
      "deep:2": { at: "x", claimedAt: "y" },
      "code:c": { plan: "old", at: "x", by: "old", copied: true },
      "design:d": { at: "x", claimedAt: "y", copy: "c2", by: "other" },
    };
    const ids = ["design:a", "design:a", "code:b", "research:1", "deep:2", "code:c", "design:d", "code:none"];
    const asks = [{ ids }, { ids, copy: "c1" }, { ids, copy: "c2", by: "other", plan: "p" }, { ids, copy: "", plan: "", by: "" }, { ids: ["code:none"] }, { ids: ["code:b"], copy: "c1" }];
    for (const op of ["claim", "finish"] as const) {
      for (const args of asks) {
        let saved: unknown = null;
        const batches = new GeminiBatches({ load: async () => structuredClone({ v: 1, marks, mode: "link" }), save: async (s: unknown) => { saved = s; }, now: () => now } as never);
        const out = await batches[op](args as never);
        cases.push({ kind: op, marks, args, now, result: { out, saved } } as never);
      }
    }
    for (const order of [["design:a", "code:b", "design:a"], [], ["bad"], "x"]) {
      let saved: unknown = null;
      const batches = new GeminiBatches({ load: async () => ({ marks: {}, order: ["old:1"], mode: "text" }), save: async (s: unknown) => { saved = s; } } as never);
      const out = (await batches.setOrder(order)) ?? null;
      cases.push({ kind: "order", order, result: { out, saved } } as never);
    }
  }
  // Later parts of the port added rows of other kinds to the same file; this test owns only the kinds it makes.
  const mine = new Set(cases.map((c) => (c as { kind: string }).kind));
  const stored = readGolden("gemini_batch_2") as Array<{ kind: string }>;
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("gemini_batch_2", [...cases, ...stored.filter((c) => !mine.has(c.kind))]);
  else assert.deepEqual(stored.filter((c) => mine.has(c.kind)).map((c) => JSON.stringify(c)), cases.map((c) => JSON.stringify(c)));
});
