import { test } from "node:test";
import assert from "node:assert/strict";
import type { FailureSummary, ProviderQuota } from "@kesher/shared";
import { failuresLine, usageTools } from "./provider-usage-tool.js";

const sides = (o: Partial<Record<"ours" | "provider" | "model" | "user" | "unknown", number>>) => ({ ours: 0, provider: 0, model: 0, user: 0, unknown: 0, ...o });
const sum: FailureSummary = { days: 7, total: 3, bySide: sides({ provider: 2, model: 1 }), byCode: [], top: [], byExecutor: [{ executor: "opencode", total: 3, bySide: sides({ provider: 2, model: 1 }), topCode: "rate-limit" }] };
const rows: ProviderQuota[] = [{ id: "opencode", kind: "opencode", group: "tasks", name: "OpenCode Go", state: "low", bars: [{ label: "day", used: 27, limit: 30 }] }];

test("provider_usage: read only; its text has the quotas and the failures; its surface carries both", async () => {
  const [tool] = usageTools({ quotas: async () => rows, failures: async (days) => ({ ...sum, days }) });
  assert.equal(tool!.risk, "read");
  const r = (await tool!.run({}, {} as never)) as { output: string; surface: { kind: string; data: { items: unknown[]; failures?: FailureSummary; at: number } } };
  assert.match(r.output, /OpenCode Go/);
  assert.match(r.output, /Failures \(7 days\): 3 — provider 2, ours 0, model 1/);
  assert.equal(r.surface.kind, "provider-usage");
  assert.equal(r.surface.data.items.length, 1);
  assert.equal(r.surface.data.failures?.days, 7);
});

test("provider_usage: no failure source or a failing one still shows the quotas", async () => {
  const [a] = usageTools({ quotas: async () => rows });
  assert.doesNotMatch(((await a!.run({}, {} as never)) as { output: string }).output, /Failures/);
  const [b] = usageTools({ quotas: async () => rows, failures: async () => Promise.reject(new Error("x")) });
  assert.equal(((await b!.run({}, {} as never)) as { surface: { data: { failures?: unknown } } }).surface.data.failures, undefined);
  assert.equal(failuresLine({ ...sum, total: 0 }), "No failures in the last 7 days.");
});
