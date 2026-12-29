import { test } from "node:test";
import assert from "node:assert/strict";
import type { FailureSummary, ProviderQuota } from "@kesher/shared";
import { quotasText } from "@kesher/shared";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { USAGE_NOTE, failuresLine, usageTools } from "./provider-usage-tool.js";

type Sides = Partial<Record<"ours" | "provider" | "model" | "user" | "unknown", number>>;
const sides = (o: Sides) => ({ ours: 0, provider: 0, model: 0, user: 0, unknown: 0, ...o });
const ex = (executor: string, total: number, o: Sides) => ({ executor, total, bySide: sides(o), topCode: "x" });
const sum = (days: number, total: number, o: Sides, byExecutor: ReturnType<typeof ex>[]): FailureSummary => ({ days, total, bySide: sides(o), byCode: [], top: [], byExecutor });
const rows: ProviderQuota[] = [{ id: "opencode", kind: "opencode", group: "tasks", name: "OpenCode Go", state: "low", bars: [{ label: "day", used: 27, limit: 30 }] }];

const summaries: FailureSummary[] = [
  sum(7, 3, { provider: 2, model: 1 }, [ex("opencode", 3, { provider: 2, model: 1 })]),
  sum(7, 0, {}, []),
  sum(3, 5, { provider: 2, ours: 1, model: 2 }, [ex("סוכן", 5, { provider: 2, ours: 1, model: 2 })]),
  sum(7, 9, { ours: 9 }, Array.from({ length: 10 }, (_, i) => ex(`a${i}`, 1, { ours: 1 }))),
  sum(7, 2, { model: 2 }, []),
];

async function cases(): Promise<unknown[]> {
  const out: unknown[] = [{ fn: "usageNote", in: null, out: USAGE_NOTE }];
  for (const s of summaries) out.push({ fn: "failuresLine", in: s, out: failuresLine(s) });
  const [spec] = usageTools({ quotas: async () => [] });
  out.push({ fn: "spec", in: null, out: { risk: spec!.risk, spec: spec!.spec } });
  const runs: Array<[ProviderQuota[], FailureSummary | undefined]> = [[rows, summaries[0]], [rows, undefined], [[], undefined], [[], summaries[2]]];
  for (const [items, failures] of runs) {
    const [tool] = usageTools({ quotas: async () => items, ...(failures ? { failures: async (days: number) => ({ ...failures, days }) } : {}) });
    const r = (await tool!.run({}, {} as never)) as { output: string };
    out.push({ fn: "run", in: { quotasText: quotasText(items), ...(failures ? { failures: { ...failures, days: 7 } } : {}) }, out: r.output });
  }
  return out;
}

test("provider-usage-tool: the golden fixture matches the TypeScript", async () => {
  const made = await cases();
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("provider_usage_tool", made);
  const read = readGolden("provider_usage_tool") as unknown[];
  assert.equal(read.length, made.length);
  read.forEach((c, i) => assert.equal(JSON.stringify(c), JSON.stringify(made[i])));
});
