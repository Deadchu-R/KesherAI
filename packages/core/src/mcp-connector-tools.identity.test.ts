/** Builds the connector tools' cases by calling the TypeScript; the Rust port must give the same (made-up data only). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { connectorTools } from "./mcp-connector-tools.js";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";

process.env.TZ = "UTC";
const NOW = 1_797_760_800_000;
Date.now = () => NOW;

const row = { taskId: "t1", title: "Fix the map", state: "running", executor: "claude", updatedAt: NOW };
const full = { ...row, stepLog: [{ tool: "read_file", target: "a.ts", at: NOW }] };
const ANSWERS: Record<string, Record<string, unknown>> = {
  plain: { ok: true },
  text: { ok: true, text: "מהמחשב" },
  no: { ok: false, text: "Not now." },
  silent: { ok: false },
  tasks: { ok: true, at: NOW + 5, tasks: [row], text: "page 1" },
  task: { ok: true, text: "Added as t1.", task: full, at: NOW },
  quotas: { ok: true, quotas: [{ name: "Claude", state: "ok", bars: [] }] },
  agents: { ok: true, agents: [{ kind: "claude", state: "idle" }] },
  update: { ok: true, text: "Set.", update: { installed: "1.0.0", source: "git", newer: false, notes: [], installing: false, whenFree: false, holding: 0, canForce: true, waits: [] } },
  ask: { ok: true, ask: { text: "כן", model: "example", ms: 5 } },
};

const CALLS: Array<[string, Record<string, unknown>, string?]> = [
  ["kesher_lead_inbox", {}], ["kesher_lead_inbox", { peek: true }], ["kesher_lead_reply", { text: "  " }], ["kesher_lead_reply", { text: " שלום ", replyTo: "m1" }], ["kesher_lead_reply", { text: "hi", replyTo: 3 }],
  ["kesher_tasks", {}, "tasks"], ["kesher_tasks", { filter: "open", executor: "claude", kind: "code", page: 3, categories: "16, 0a other 11+nope", deadline: " by\ttomorrow " }, "tasks"],
  ["kesher_tasks", { filter: "x", executor: "Bad!", kind: "x", page: 1, categories: ["engines", "1", 2], fields: ["id"], limit: 1 }, "tasks"],
  ["kesher_tasks", { since: "nope" }, "tasks"], ["kesher_tasks", { fields: ["x"] }, "tasks"], ["kesher_tasks", { summary: true, since: 123456789 }, "plain"],
  ["kesher_task", { taskId: "t1" }, "task"], ["kesher_task", { taskId: "t1", fields: ["steps", "latest_steps"] }, "task"], ["kesher_task", { taskId: "t1", since: NOW - 1 }, "task"], ["kesher_task", { taskId: "bad id" }, "task"], ["kesher_task", { taskId: "t1" }, "text"], ["kesher_task", { taskId: "t1" }, "plain"], ["kesher_task", {}, "plain"],
  ["kesher_add_task", { title: "A\u0001\u0002B", goal: "line\nnext\u0007", executor: "claude-code", urgent: true }, "task"], ["kesher_add_task", { title: " " }, "plain"], ["kesher_add_task", { title: "T", executor: "nobody", urgent: "yes" }, "no"], ["kesher_add_task", { title: "T" }, "silent"],
  ["kesher_add_design", { screen: "ModelMenu", change: "Bigger", refs: "a,\n  b   c ,," }, "task"], ["kesher_add_design", { screen: "A \"B\"", change: " x ", executor: "local" }, "plain"],
  ["kesher_batch_items", {}, "tasks"], ["kesher_batch_items", { scope: "waiting", kinds: ["design", "design"], ids: ["design:a", "design:a"] }, "plain"], ["kesher_batch_items", { scope: "category" }, "plain"], ["kesher_batch_items", { scope: "category", category: " 0a " }, "text"], ["kesher_batch_items", { kinds: ["x"] }, "plain"], ["kesher_batch_items", { ids: ["design:a b"] }, "plain"], ["kesher_batch_items", { scope: null }, "plain"],
  ["kesher_batch_plan", { kinds: [] }, "plain"], ["kesher_batch_plan", {}, "text"],
  ["kesher_add_research", { topic: "Maps", context: "now\u0001here", deep: true }, "plain"], ["kesher_add_research", { topic: "Maps", deep: "true" }, "text"], ["kesher_add_research", {}, "plain"],
  ["kesher_research_move", { taskId: "15", deep: false }, "plain"], ["kesher_research_move", { taskId: "15" }, "plain"],
  ["kesher_cancel", { taskId: "t1", confirm: true }, "plain"], ["kesher_cancel", { taskId: "t1", confirm: "yes" }, "text"],
  ["kesher_add_code", { title: "T", goal: "G", check: " pnpm test ", paths: ["a.ts", "a.ts", "src/**"], max_files: 3, risk: "low", executor: "claude-code" }, "task"], ["kesher_add_code", { title: "T", goal: "G", executor: "opus", paths: [] }, "plain"],
  ["kesher_add_code", { title: "T", paths: "a" }], ["kesher_add_code", { title: "T", paths: ["../a"] }], ["kesher_add_code", { title: "T", paths: ["/a"] }], ["kesher_add_code", { title: "T", paths: ["a/.GIT/x"] }], ["kesher_add_code", { title: "T", paths: ["C:/a"] }], ["kesher_add_code", { title: "T", paths: [3] }], ["kesher_add_code", { title: "T", check: "a $b" }], ["kesher_add_code", { title: "T", max_files: 61 }], ["kesher_add_code", { title: "T", risk: null }],
  ["kesher_task_action", { taskId: "t1", action: "run", to: "local" }, "plain"], ["kesher_task_action", { taskId: "t1", action: "assign", to: "codex", confirm: true }, "text"], ["kesher_task_action", { taskId: "t1", action: "assign", to: "auto" }, "plain"], ["kesher_task_action", { taskId: "t1", action: "done", note: "  abc\n def " }, "plain"], ["kesher_task_action", { taskId: "t1", action: "model", model: "m@high" }, "plain"], ["kesher_task_action", { taskId: "t1", action: "model", model: "a b" }, "plain"], ["kesher_task_action", { taskId: "t1", action: "fly" }, "plain"],
  ["kesher_task_batch", { actions: [] }], ["kesher_task_batch", { actions: [{ taskId: "t1", action: "run" }, { taskId: "no id", action: "stop" }, {}] }, "text"], ["kesher_task_batch", { actions: [{ taskId: "t1", action: "stop" }] }, "no"],
  ["kesher_quotas", {}, "quotas"], ["kesher_quotas", {}, "plain"],
  ["kesher_usage_stop", {}, "text"], ["kesher_usage_stop", { fiveHourMax: 50, weekMax: 100 }, "plain"], ["kesher_usage_stop", { fiveHourMax: 9 }], ["kesher_usage_stop", { weekMax: "90" }], ["kesher_usage_stop", { weekMax: 50.5 }],
  ["kesher_agents", {}, "agents"], ["kesher_night_report", {}, "plain"], ["kesher_night_report", {}, "text"],
  ["kesher_updates", {}, "update"], ["kesher_updates", { action: "when_free", confirm: true }, "update"], ["kesher_updates", { action: "now" }, "text"], ["kesher_updates", { action: "check" }, "plain"], ["kesher_updates", { action: "when-free" }],
  ["kesher_quick_large", {}, "plain"], ["kesher_quick_large", { action: "off" }, "text"], ["kesher_quick_large", { action: "on", until: " 18:00 " }, "plain"], ["kesher_quick_large", { action: "on", hours: 1.5 }, "plain"], ["kesher_quick_large", { action: "on" }], ["kesher_quick_large", { action: "on", until: "18:00", hours: 1 }], ["kesher_quick_large", { action: "on", until: "25:00" }], ["kesher_quick_large", { action: "on", hours: 13 }], ["kesher_quick_large", { action: "go" }],
  ["kesher_ask", { prompt: "מה?" }, "ask"], ["kesher_ask", { prompt: " q\u0001 ", system: "s", maxTokens: 7, prefer: "codex", model: "gpt-x" }, "text"], ["kesher_ask", { prompt: "q" }, "plain"], ["kesher_ask", { prompt: " " }], ["kesher_ask", { prompt: "q", system: 3 }], ["kesher_ask", { prompt: "q", maxTokens: 2001 }], ["kesher_ask", { prompt: "q", prefer: "X" }], ["kesher_ask", { prompt: "q", model: "a b" }],
];

async function cases(): Promise<unknown[]> {
  const out: unknown[] = [];
  const list = connectorTools(undefined, { inbox: {} as never, allowed: () => true }).map(({ name, description, inputSchema, annotations }) => ({ name, description, inputSchema, annotations }));
  out.push({ specs: list });
  for (const [tool, args, answer] of CALLS) {
    for (const state of answer || tool.includes("lead") ? (tool.includes("lead") ? ["on", "off"] : ["on"]) : ["on", "nodesk"]) {
      const queries: unknown[] = [];
      const inbox = {
        pending: (peek: boolean) => (peek ? [] : [{ id: "m1", kind: "question", text: "איך?" }, { id: "m2", kind: "decision", text: "x" }]),
        reply: (text: string, replyTo?: string) => (queries.push({ reply: text, ...(replyTo === undefined ? {} : { replyTo }) }), { id: "r1" }),
      };
      const ask = async (q: unknown) => {
        const { queryId, ...rest } = q as Record<string, unknown>;
        assert.ok(queryId);
        queries.push(rest);
        return ANSWERS[answer ?? "plain"] as never;
      };
      const t = connectorTools(state === "nodesk" ? undefined : ask, { inbox: inbox as never, allowed: () => state !== "off" }).find((x) => x.name === tool)!;
      let result: Record<string, unknown>;
      try {
        result = { text: (await t.run(args, new AbortController().signal))[0]!.text };
      } catch (e) {
        result = { error: (e as Error).message };
      }
      out.push({ tool, args, state, answer: ANSWERS[answer ?? "plain"], queries, ...result });
    }
  }
  return out;
}

test("connector tool cases are the recorded ones", async () => {
  const made = await cases();
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("mcp_connector_tools", made);
  assert.deepEqual(readGolden("mcp_connector_tools").map((c) => JSON.stringify(c)), made.map((c) => JSON.stringify(c)));
  const specs = JSON.parse(readFileSync(new URL("../../../apps/kesherd/crates/kesher-tools/src/mcp_connector_specs.json", import.meta.url), "utf8")) as unknown;
  assert.equal(JSON.stringify(specs), JSON.stringify((made[0] as { specs: unknown }).specs));
});
