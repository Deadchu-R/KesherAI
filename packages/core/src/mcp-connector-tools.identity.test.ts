import assert from "node:assert/strict";
import { test } from "node:test";
import type { ConnectorAnswer, ConnectorQuery } from "@kesher/shared";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { connectorTools, type LeadChannel } from "./mcp-connector-tools.js";

type Answer = Omit<ConnectorAnswer, "queryId" | "at">;

test("connector tools match the Rust identity fixture", async () => {
  const signal = new AbortController().signal;
  const cases: unknown[] = [];
  const help = (lead?: LeadChannel) => connectorTools(undefined, lead)
    .map(({ name, description, inputSchema, annotations }) => ({ name, description, inputSchema, annotations }));
  const pending = [{ id: "m-1", kind: "decision", text: "לשלוח?" }];
  const lead = (allowed: boolean, messages = pending): LeadChannel => ({
    allowed: () => allowed,
    inbox: { pending: () => messages, reply: () => ({ id: "m-2" }) } as unknown as LeadChannel["inbox"],
  });
  cases.push({ catalog: "desk", result: help() }, { catalog: "lead", result: help(lead(true)) });

  const call = async (name: string, args: Record<string, unknown>, answers: Answer[] | null = [{ ok: true }], channel?: { allowed: boolean; empty?: boolean }) => {
    const queries: unknown[] = [];
    const leadCalls: unknown[] = [];
    const desk = answers === null ? undefined : async (query: ConnectorQuery) => {
      const { queryId, at } = query;
      assert.match(queryId, /^[\w-]{1,64}$/);
      assert.ok(at > 0);
      queries.push({ ...query, queryId: "fixture-query", at: 10 });
      return { queryId, at: 1, ...answers[queries.length - 1] };
    };
    const tools = connectorTools(desk, channel && {
      allowed: () => channel.allowed,
      inbox: {
        pending: (peek: boolean) => (leadCalls.push({ peek }), channel.empty ? [] : pending),
        reply: (text: string, replyTo?: string) => (leadCalls.push({ text, replyTo }), { id: "m-2" }),
      } as unknown as LeadChannel["inbox"],
    });
    const tool = tools.find((t) => t.name === name);
    assert.ok(tool, name);
    let result: unknown;
    try {
      result = await tool.run(args, signal);
    } catch (error) {
      assert.ok(error instanceof Error);
      result = { error: error.message };
    }
    cases.push({ name, args, answers, channel, result, queries, leadCalls });
  };

  const rows = [
    { taskId: "r-1", title: "Fix", state: "waiting-run", executor: "antigravity", queuePos: 1, updatedAt: 1000 },
    { taskId: "r-2", title: "חדש", state: "failed", executor: "local", updatedAt: 5000 },
    { taskId: "r-3", title: "Map", state: "waiting", executor: "gemini", kind: "deep-research", attention: "needs-you" },
  ] as ConnectorAnswer["tasks"];
  const task = { taskId: "r-1", title: "Fix", state: "running", executor: "local", updatedAt: 5000, stepLog: [{ tool: "read_file", target: "a.ts", at: 1000 }, { tool: "edit_file", target: "b.ts", at: 4000 }] } as ConnectorAnswer["task"];
  for (const args of [
    { filter: "open" }, { kind: "deep-research" }, { summary: true }, { limit: 1 }, { fields: ["id", "state"] },
    { fields: ["id", "colour"] }, { since: 2000 }, { since: "1970-01-01T00:00:00.500Z", fields: ["id"] },
    { since: 9000 }, { since: "yesterday-ish" }, { fields: ["id", "updatedAt"] }, { filter: 8, limit: "2" },
  ]) await call("kesher_tasks", args, [{ ok: true, tasks: rows }]);
  for (const args of [
    { taskId: "r-1", since: 5000 }, { taskId: "r-1", since: 2000 }, { taskId: "r-1", fields: ["id", "updatedAt"] },
    { taskId: "r-1", fields: ["nope"] }, { taskId: "r-1", since: "later" }, { taskId: "../etc" }, { taskId: "r-1" }, {},
  ]) await call("kesher_task", args, [{ ok: true, task }]);
  await call("kesher_task_action", { taskId: "r-1", action: "run" }, [{ ok: true, text: "Started on the PC." }]);
  await call("kesher_task_action", { taskId: "r-1", action: "approve" });
  await call("kesher_research_move", { taskId: "15", deep: true });
  await call("kesher_research_move", { taskId: "15" });
  await call("kesher_cancel", { taskId: "r-1", confirm: true });
  await call("kesher_add_research", { topic: "x".repeat(190) });
  await call("kesher_quotas", {}, [{ ok: false, text: "This PC does not let the Claude connector in (on the PC: Settings › Kesher Cloud › Claude connector may read and run)." }]);
  await call("kesher_agents", {}, null);
  await call("kesher_lead_inbox", {}, null, { allowed: true, empty: true });
  await call("kesher_lead_inbox", { peek: true }, null, { allowed: true });
  await call("kesher_lead_inbox", { peek: "true" }, null, { allowed: true });
  await call("kesher_lead_inbox", {}, null, { allowed: false });
  await call("kesher_lead_reply", { text: " כן ", replyTo: "m-1" }, null, { allowed: true });
  await call("kesher_lead_reply", { text: "  " }, null, { allowed: true });
  await call("kesher_lead_reply", { text: "x" }, null, { allowed: false });
  const update = { installed: "0.6.626", source: "package" as const, latest: "0.6.628", newer: true, notes: ["GhostCLI keeps a cut run's work"], installing: false, whenFree: true, holding: 1, canForce: true, waits: [{ what: "Chat working: Fix the hub", why: "It stops in the middle" }] };
  for (const args of [{}, { action: "when_free" }, { action: "now", confirm: true }, { action: "now" }, { action: "reinstall" }]) {
    await call("kesher_updates", args, [{ ok: true, update, text: "Install when free is on." }]);
  }
  await call("kesher_task_batch", { actions: ["r-1", "r-2", "r-3"].map((taskId) => ({ taskId, action: "queue" })) }, [
    { ok: true, text: "Queued." }, { ok: false, text: "No such task." }, { ok: true, text: "Queued." },
  ]);
  await call("kesher_task_batch", { actions: [] });
  await call("kesher_task_batch", { actions: [{ taskId: "r-1", action: "approve" }] });
  await call("kesher_task_batch", { actions: [{ taskId: "r-1", action: "approve" }, null] });
  await call("kesher_add_design", { screen: "Menu", change: "bigger" });
  await call("kesher_add_design", { screen: "תפריט", change: "גדול יותר", executor: "antigravity" });
  await call("kesher_add_design", { screen: 42 });
  await call("kesher_add_task", { title: "שלום", goal: "לבדוק", urgent: true });
  await call("kesher_add_code", { title: "Fix", goal: "Test", paths: ["src/a.ts"], max_files: 3, risk: "low" });
  await call("kesher_add_code", { paths: "src" });
  await call("kesher_batch_items", { kinds: ["design", "code"], scope: "waiting" }, [{ ok: true, tasks: rows }]);
  await call("kesher_batch_plan", { ids: ["design:1"], scope: "category", category: "0a" });
  await call("kesher_night_report", {});
  await call("kesher_quotas", {});
  await call("kesher_agents", {});
  await call("kesher_usage_stop", {});
  await call("kesher_usage_stop", { fiveHourMax: "80" });
  await call("kesher_usage_stop", { fiveHourMax: 80, weekMax: 90 });
  await call("kesher_quick_large", {});
  await call("kesher_quick_large", { action: "on", hours: 2 });
  await call("kesher_ask", {});
  await call("kesher_ask", { prompt: "שלום" }, [{ ok: true, ask: { text: "תשובה", model: "local", ms: 15 } }]);

  const name = "mcp_connector_tools";
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden(name, cases);
  assert.equal(JSON.stringify(readGolden(name)), JSON.stringify(cases));
});
