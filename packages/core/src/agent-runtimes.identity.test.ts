/** The cases agent_runtimes.rs replays (CLI status and dispatch ask). Made-up data only. `KESHER_GOLDEN_WRITE=1` writes. */
import assert from "node:assert/strict";
import { delimiter } from "node:path";
import { test } from "node:test";
import type { DispatchPick, DispatchRanking, TaskClass } from "@kesher/shared";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { agentStatus } from "./agent-runtimes.js";
import { DispatchAsk, measureDispatch } from "./dispatch-ask.js";
import type { AskJson } from "./tool-router.js";

const pick = (executor: DispatchPick["executor"], score: number): DispatchPick => ({ executor, score, rate: score, runs: 3, reason: { he: "סיבה", en: `scorer: ${executor}` } });

/** Answers in turn; `throw` is a failed call, `hang` never answers. */
function scripted(answers: string[], calls: unknown[]): AskJson {
  return async (system, user, schema, _signal, o) => {
    calls.push({ system, user, schema, strict: o?.strict === true });
    const a = answers.shift() ?? "throw";
    if (a === "throw") throw new Error("down");
    if (a === "hang") return new Promise<string>((r) => setTimeout(() => r("{}"), 1500).unref());
    return a;
  };
}

async function cases(): Promise<unknown[]> {
  const out: unknown[] = [];
  const hosts: Array<Record<string, [string, number, string] | null>> = [
    { "Codex CLI": null, "Claude Code": null },
    { "Codex CLI": ["/usr/local/bin/codex", 0, "codex-cli 1.2.3\n"], "Claude Code": ["/opt/x/claude", 0, "2.0.14-beta.1+x (Claude Code)"] },
    { "Codex CLI": ["/a/codex", 1, "1.2.3"], "Claude Code": ["/a/claude", 0, "v1.2 and x1.2.3"] },
  ];
  for (const h of hosts) {
    const paths = new Set(Object.values(h).flatMap((v) => (v ? [v[0]] : [])));
    const env = { PATH: [...new Set([...paths].map((p) => p.slice(0, p.lastIndexOf("/"))))].join(delimiter) };
    const value = await agentStatus({ platform: "linux", env, home: "/home/none", exists: (p) => paths.has(p.replaceAll("\\", "/")) }, (cli) => async () => {
      const v = Object.values(h).find((x) => x && x[0] === (cli.pre[0] ?? cli.program).replaceAll("\\", "/"))!;
      return { code: v[1], out: v[2] } as never;
    });
    out.push({ fn: "status", hosts: h, value: value.replaceAll("\\", "/") });
  }
  const ok = '{"he":"הסבר\\nקצר","en":"short\\texplanation"}';
  const two = [pick("ghostcli", 1), pick("opencode", 0.96)];
  const clear = [pick("ghostcli", 0.875), pick("opencode", 0.125)];
  const list: Array<{ base: TaskClass; picks: DispatchPick[]; answers: string[]; paused?: "yes" | "throw"; off?: boolean; later?: boolean; budget?: number; title?: string; goal?: string }> = [
    { base: "code", picks: two, answers: [], off: true },
    { base: "code", picks: two, answers: [], paused: "yes" },
    { base: "code", picks: two, answers: [], paused: "throw" },
    { base: "code", picks: two, answers: ['{"cls":"docs"}', '```json\n{"pick":"opencode","he":"א","en":"b"}\n```'], title: `T\u0001\n ${"x".repeat(300)}`, goal: "g ".repeat(400) },
    { base: "code", picks: two, answers: ["not json", '{"cls":"nope"}', 'Here: {"pick":"codex","he":"א","en":"b"}'] },
    { base: "fix", picks: two, answers: ['{"pick":"ghostcli","he":"א","en":""}'] },
    { base: "fix", picks: clear, answers: [ok] },
    { base: "fix", picks: clear, answers: ["[1]", "5"] },
    { base: "fix", picks: clear, answers: ["throw"] },
    { base: "docs", picks: clear, answers: [ok], later: true },
    { base: "docs", picks: clear, answers: ["junk", "junk"], later: true },
    { base: "test", picks: two, answers: [ok], later: true },
    { base: "test", picks: [], answers: [] },
    { base: "test", picks: [pick("ghostcli", 0)], answers: [ok] },
    { base: "code", picks: two, answers: ["hang"], budget: 200 },
  ];
  for (const c of list) {
    const calls: unknown[] = [];
    const answers = [...c.answers];
    const d = new DispatchAsk({
      ask: c.off ? undefined : scripted(answers, calls), now: () => 1000,
      paused: async () => { if (c.paused === "throw") throw new Error("x"); return c.paused === "yes"; },
      ...(c.budget ? { budgetMs: c.budget } : {}), ...(c.later ? { reasonLater: true } : {}),
    });
    const scored: string[] = [];
    const r = await d.decide({ title: c.title ?? "Add a thing", ...(c.goal ? { goal: c.goal } : {}) }, c.base, (cls) => (scored.push(cls), { cls, picks: c.picks, excluded: [] } as DispatchRanking));
    const { later, ...rest } = r;
    const after = later ? ((await later) ?? null) : undefined;
    out.push({ fn: "decide", ...c, value: rest, ...(after !== undefined ? { after } : {}), scored, calls, counts: { ...d.counts } });
  }
  const answer: AskJson = async (system) => (system.startsWith("You sort") ? '{"cls":"docs"}' : '{"pick":"opencode","he":"א","en":"b"}');
  const m = await measureDispatch(answer, { model: "small.gguf", threads: 4, peakRssMb: async () => 812 });
  out.push({ fn: "measure", value: { ...m, ms: { p50: 0, p95: 0 } } });
  return out;
}

test("agent runtimes and dispatch ask Rust identity", async () => {
  const c = await cases();
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("agent_runtimes", c);
  assert.deepEqual(readGolden("agent_runtimes").map((x) => JSON.stringify(x)), c.map((x) => JSON.stringify(x)));
});
