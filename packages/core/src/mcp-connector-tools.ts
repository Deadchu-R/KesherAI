/**
 * The Claude connector's tools on KesherAI's own MCP server (`/mcp`, used by the Claude Desktop extension): the same
 * names, arguments and answers as the hub's connector (apps/hub/src/mcp.ts), answered by the same desk (hub-connector.ts)
 * with the same allow-list, rate limit, scrub and opt-in ("Claude connector may read and run", Settings › Kesher Cloud).
 * With the opt-in off every tool says so, as the hub's do. Nothing here reaches approvals (the server's own
 * `kesher_approve` does that, behind its own switch), settings or files.
 */
import { agentsText, askArgsFault, askQuery, ASK_TOOL, QUICK_LARGE_TOOL, quickLargeQuery, USAGE_STOP_TOOL, usageStopQuery, codeArgsFault, parseConnectorQuery, quotasText, taskBatchQueries, taskBatchText, TASK_BATCH_TOOL, taskText, taskShapedText, tasksShapedText, fieldsFault, FIELDS_SCHEMA, SINCE_SCHEMA, sinceFault, TASK_LIST_FIELDS, TASK_DETAIL_FIELDS, updateText, CODE_EXECUTORS, CONNECTOR_ACTIONS, CONNECTOR_EXECUTORS, CONNECTOR_KINDS, type ConnectorAnswer, type ConnectorQuery } from "@kesher/shared";
import { randomUUID } from "node:crypto";
import { designTaskGoal } from "@kesher/shared";
import type { LeadInbox } from "./lead-inbox.js";
import type { TaskChatAnswer, TaskChatAsk } from "@kesher/shared";

/** The arguments that pick items for "Copy many for Gemini" (`kesher_batch_items`, `kesher_batch_plan`). */
const BATCH_SELECT = {
  type: "object",
  properties: {
    kinds: { type: "array", items: { type: "string", enum: ["design", "research", "deep", "code"] }, description: "Only these kinds (default: all): design tasks, research, Deep Research, Gemini code." },
    scope: { type: "string", enum: ["all", "waiting", "category"], description: "all (default), only the waiting (never copied), or one category." },
    category: { type: "string", maxLength: 16, description: "For scope category: the task category id (e.g. 0a, 3, engines) or rev (sent back with a note)." },
    ids: { type: "array", items: { type: "string", pattern: "^(design|research|deep|code):[\\w-]{1,64}$" }, maxItems: 200, description: "Exact item keys <kind>:<id> (as kesher_batch_items shows them); they win over kinds and scope." },
  },
  additionalProperties: false,
} as const;

/** The selection fields of a design tool call, as the query carries them. */
function batchPick(args: Record<string, unknown>): Record<string, unknown> {
  return { scope: args.scope, category: args.category, kinds: args.kinds, ids: args.ids };
}

/** One tool of the MCP server (the shape routes/mcp-server.ts lists and calls). */
export interface ConnectorTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: Record<string, unknown>;
  run(args: Record<string, unknown>, signal: AbortSignal): Promise<Array<{ type: "text"; text: string }>>;
}

/** Asks the PC's connector desk (HubClient.askConnector); undefined when the hub client does not exist. */
export type ConnectorAsk = (q: ConnectorQuery) => Promise<ConnectorAnswer>;

const READ_ONLY = { readOnlyHint: true };
const URGENT_ARG = { type: "boolean", description: "true: put it at the head of its executor's line, not at the end. Only for work that cannot wait." } as const;
const TASK_ID = { type: "string", description: "The task's id (from kesher_tasks).", pattern: "^[\\w-]{1,64}$" } as const;

/**
 * Asks the desk one question and turns its answer into text.
 *
 * @param ask - The desk.
 * @param query - The query without `queryId` and `at` (made here, then checked like the hub's).
 * @param shape - The answer's text.
 * @returns The text, or an error in words (thrown) when the request is not allowed or the desk refuses.
 */
async function viaDesk(ask: ConnectorAsk | undefined, query: Record<string, unknown>, shape: (a: ConnectorAnswer) => string, fault?: string): Promise<Array<{ type: "text"; text: string }>> {
  if (fault) throw new Error(fault);
  if (!ask) throw new Error("KesherAI's task inbox is not available yet; try again in a moment.");
  const q = parseConnectorQuery({ ...query, queryId: randomUUID(), at: Date.now() });
  if (!q) throw new Error("That request is not allowed.");
  const a = await ask(q);
  if (!a.ok) throw new Error(a.text ?? "KesherAI refused.");
  return [{ type: "text", text: shape(a) }];
}

/** The lead chat's channel to Claude and the opt-in that gates it (the same switch as the other kesher_* tools). */
export interface LeadChannel {
  inbox: LeadInbox;
  allowed: () => boolean;
  /** The lead chat itself (`HubClient.leadChat`): the same desk the page uses, so approvals and rate limits are shared. */
  leadChat?: (ask: TaskChatAsk) => Promise<TaskChatAnswer>;
  /** Records a lead-chat failure the connector hit, for docs/LEAD_GAPS.md (what the lead still lacks). */
  logGap?: (entry: { asked: string; failed: string }) => void;
}

const NOT_ALLOWED = "Claude connector may read and run is off (KesherAI › Settings › Kesher Cloud).";

/** The two tools that talk to the lead chat itself: `kesher_lead_send` (a message) and `kesher_lead_read` (its latest replies and running actions). */
function leadChatTools(lead: LeadChannel): ConnectorTool[] {
  if (!lead.leadChat) return [];
  const send = lead.leadChat;
  const chatId = () => `connector-${randomUUID().slice(0, 8)}`;
  const fail = (asked: string, e: unknown) => {
    lead.logGap?.({ asked, failed: e instanceof Error ? e.message : String(e) });
    throw e;
  };
  return [
    {
      name: "kesher_lead_send",
      description: "Sends a message to KesherAI's lead chat (the same desk the page uses: approvals, rate limits and the opt-in are shared, never bypassed) and returns the message id. The lead answers with a proposal the owner confirms first; read the reply with kesher_lead_read. conversationId: reuse a conversation id from a previous send to keep the thread.",
      inputSchema: { type: "object", properties: { text: { type: "string", maxLength: 4000 }, conversationId: { type: "string", pattern: "^[\\w-]{1,64}$" } }, required: ["text"], additionalProperties: false },
      annotations: { readOnlyHint: false, destructiveHint: false },
      run: async (args) => {
        if (!lead.allowed()) throw new Error(NOT_ALLOWED);
        const text = typeof args.text === "string" ? args.text.trim() : "";
        if (!text) throw new Error("Write the message in `text`.");
        const id = typeof args.conversationId === "string" && args.conversationId ? args.conversationId : chatId();
        try {
          const a = await send({ chatId: id, op: "say", text, at: Date.now() });
          if (a.kind === "refused") fail(text, new Error(a.text));
          return [{ type: "text", text: `Sent to the lead chat (${id}).\n${a.text}` }];
        } catch (e) {
          fail(text, e);
          throw e;
        }
      },
    },
    {
      name: "kesher_lead_read",
      description: "Reads the lead chat's latest replies and running actions: its status summary, the changes of the last 24 hours (newest first), and what the lead last routed. sinceId: only rows newer than this log id (from a previous read).",
      inputSchema: { type: "object", properties: { sinceId: { type: "string", pattern: "^[\\w-]{1,64}$" } }, additionalProperties: false },
      annotations: { readOnlyHint: true, destructiveHint: false },
      run: async (args) => {
        if (!lead.allowed()) throw new Error(NOT_ALLOWED);
        const id = chatId();
        try {
          const [status, log] = await Promise.all([
            send({ chatId: id, op: "status", at: Date.now() }),
            send({ chatId: id, op: "log", at: Date.now() }),
          ]);
          const rows = (log.log ?? []).filter((r) => !args.sinceId || r.id !== args.sinceId);
          const lines = rows.length ? rows.map((r) => `[${r.id}] ${new Date(r.at).toISOString()} ${r.text}${r.undoable ? " (undoable)" : ""}${r.undone ? " (undone)" : ""}`) : "No changes since the last read.";
          return [{ type: "text", text: `${status.text}\n\n${lines}` }];
        } catch (e) {
          fail("read", e);
          throw e;
        }
      },
    },
  ];
}

/** The two tools of the lead chat's channel: `kesher_lead_inbox` (read, mark read) and `kesher_lead_reply` (answer). */
function leadTools(lead: LeadChannel | undefined): ConnectorTool[] {
  if (!lead) return [];
  const gate = (): LeadInbox => {
    if (!lead.allowed()) throw new Error(NOT_ALLOWED);
    return lead.inbox;
  };
  return [
    ...leadChatTools(lead),
    {
      name: "kesher_lead_inbox",
      description: "Reads what KesherAI's lead chat left for Claude (a question, a decision, a task too big, a task that failed on most providers) and marks it read. peek=true leaves it unread. Answer with kesher_lead_reply.",
      inputSchema: { type: "object", properties: { peek: { type: "boolean" } }, additionalProperties: false },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
      run: async (args) => {
        const list = gate().pending(args.peek === true);
        return [{ type: "text", text: list.length ? list.map((m) => `[${m.id}] ${m.kind}: ${m.text}`).join("\n") : "Nothing is waiting for Claude." }];
      },
    },
    {
      name: "kesher_lead_reply",
      description: "Posts Claude's answer or status into KesherAI's lead chat as a \"Claude\" card. replyTo: the id of the message it answers (from kesher_lead_inbox).",
      inputSchema: { type: "object", properties: { text: { type: "string", maxLength: 800 }, replyTo: { type: "string", pattern: "^[\\w-]{1,16}$" } }, required: ["text"], additionalProperties: false },
      annotations: { readOnlyHint: false, destructiveHint: false },
      run: async (args) => {
        const text = typeof args.text === "string" ? args.text.trim() : "";
        if (!text) throw new Error("Write the answer in `text`.");
        const m = gate().reply(text, typeof args.replyTo === "string" ? args.replyTo : undefined);
        return [{ type: "text", text: `Posted in the lead chat (${m.id}).` }];
      },
    },
  ];
}

/**
 * The connector's tools for the local MCP server.
 *
 * @param ask - The PC's connector desk.
 * @returns kesher_tasks, kesher_task, kesher_add_task, kesher_add_design, kesher_batch_items, kesher_batch_plan, kesher_add_research, kesher_research_move, kesher_cancel, kesher_add_code, kesher_task_action, kesher_task_batch, kesher_quotas, kesher_usage_stop, kesher_agents, kesher_updates, kesher_quick_large, kesher_ask.
 */
export function connectorTools(ask: ConnectorAsk | undefined, lead?: LeadChannel): ConnectorTool[] {
  return [
    ...leadTools(lead),
    {
      name: "kesher_tasks",
      description: "Lists KesherAI's task inbox: id, kind (research, deep-research, design, code or task), title, state, executor, queue place and steps. filter: open (waiting/queued), running, ended, or all (default); kind: only that kind. Needs \"Claude connector may read and run\" (KesherAI › Settings › Kesher Cloud).",
      inputSchema: { type: "object", properties: { filter: { type: "string", enum: ["open", "running", "ended", "all"] }, summary: { type: "boolean", description: "Token saver: only counts by state plus the tasks that need action (waiting for the owner, failed, partial)." }, limit: { type: "integer", minimum: 1, maximum: 200, description: "Token saver: only the newest N rows." }, fields: FIELDS_SCHEMA, since: SINCE_SCHEMA, kind: { type: "string", enum: [...CONNECTOR_KINDS], description: "Only this kind of task." }, executor: { type: "string", description: "Only this executor's tasks: antigravity, local, opencode, ghostcli, gemini-code, gemini, claude." }, categories: { type: "string", maxLength: 200, description: "Also one summed time estimate for these work categories together, e.g. \"0a, 0b, 16\"." }, deadline: { type: "string", maxLength: 100, description: "The owner's deadline in words (\"by tomorrow 9:00\"): adds agents needed, whether it can be met and the Claude quota share." }, page: { type: "integer", minimum: 1, maximum: 100, description: "Which page (1, the default, is the newest 30)." } }, additionalProperties: false },
      annotations: READ_ONLY,
      // The PC's text holds the page, the time left by category and the deadline plan (as the hub's answer does).
      run: (args) => viaDesk(ask, { op: "tasks", filter: args.filter, executor: args.executor, kind: args.kind, page: args.page, categories: args.categories, deadline: args.deadline }, (a) => [tasksShapedText(a.tasks ?? [], { ...args, now: a.at }), a.text].filter(Boolean).join("\n"), sinceFault(args.since) ?? fieldsFault(args.fields, TASK_LIST_FIELDS)),
    },
    {
      name: "kesher_task",
      description: "One task of KesherAI's inbox in full: state, executor, model, branch, steps so far, the latest steps, and its result or why it failed.",
      inputSchema: { type: "object", properties: { taskId: TASK_ID, fields: FIELDS_SCHEMA, since: SINCE_SCHEMA }, required: ["taskId"], additionalProperties: false },
      annotations: READ_ONLY,
      run: (args) => viaDesk(ask, { op: "task", taskId: args.taskId }, (a) => (a.task ? taskShapedText(a, args) : a.text ?? "No such task."), sinceFault(args.since) ?? fieldsFault(args.fields, TASK_DETAIL_FIELDS)),
    },
    {
      name: "kesher_add_task",
      description: "Adds a task to KesherAI's inbox, as its \"+ Task\" does. executor auto (default) lets KesherAI pick; antigravity waits for Run.",
      inputSchema: {
        type: "object",
        properties: { title: { type: "string", maxLength: 200 }, goal: { type: "string", description: "What to do and how to check it (up to 6000 characters).", maxLength: 6000 }, executor: { type: "string", enum: [...CONNECTOR_EXECUTORS] }, urgent: URGENT_ARG },
        required: ["title", "goal"],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
      run: (args) => viaDesk(ask, { op: "add", title: args.title, goal: args.goal, executor: args.executor, urgent: args.urgent }, (a) => (a.task ? `${a.text ?? "Added."}\n${taskText(a)}` : a.text ?? "Added.")),
    },
    {
      name: "kesher_add_design",
      description: "Adds a design task to KesherAI's Designs tab: a board for one screen, made by another model (default ghostcli) and only reviewed and published by Claude. Give the screen, what to change, and optional reference boards.",
      inputSchema: {
        type: "object",
        properties: {
          screen: { type: "string", maxLength: 120, description: "The screen, e.g. ModelMenu." },
          change: { type: "string", maxLength: 1500, description: "What to change or design." },
          refs: { type: "string", maxLength: 600, description: "Optional reference boards, comma separated." },
          executor: { type: "string", description: "Who does it (default ghostcli)." },
        },
        required: ["screen", "change"],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
      run: (args) => {
        const screen = String(args.screen ?? "").slice(0, 120);
        return viaDesk(ask, { op: "add", title: `עיצוב: ${screen}`.slice(0, 200), goal: designTaskGoal({ screen, change: String(args.change ?? ""), refs: String(args.refs ?? "") }), executor: args.executor ?? "ghostcli", kind: "design" }, (a) => (a.task ? `${a.text ?? "Added."}\n${taskText(a)}` : a.text ?? "Added."));
      },
    },
    {
      name: "kesher_batch_items",
      description: "Lists what can go to Gemini in one \"Copy many\" batch (Tasks): design tasks, research, Deep Research and Gemini code tasks: key (<kind>:<id>), title, category and whether the owner already copied it (waiting / sent). Pick by kinds, scope (all, waiting, category) or keys. Never returns the briefs.",
      inputSchema: BATCH_SELECT,
      annotations: READ_ONLY,
      run: (args) => viaDesk(ask, { op: "batch-items", ...batchPick(args) }, (a) => (a.tasks?.length ? a.tasks.map((t) => `${t.taskId}  ${t.state}  ${t.title}`).join("\n") : a.text ?? "Nothing waits for Gemini.")),
    },
    {
      name: "kesher_batch_plan",
      description: "Plans \"Copy many for Gemini\": how many items of each kind the selection holds and into how many copies the ONE batch prompt splits (rules once per kind, each item as KesherAI#<id> <kind>: <title>, each kind sent back through its own tool). The prompt itself is copied by the owner in KesherAI › Tasks › Copy many for Gemini (too long for this line; it stays on the PC).",
      inputSchema: BATCH_SELECT,
      annotations: READ_ONLY,
      run: (args) => viaDesk(ask, { op: "batch-plan", ...batchPick(args) }, (a) => a.text ?? "Done."),
    },
    {
      name: "kesher_add_research",
      description: "Puts a research topic into KesherAI's research queue (Tasks › Research, or Deep Research with deep: true). KesherAI builds the Gemini prompt (its title starts with KesherAI#n); Gemini runs it, never Claude. Use this for broad research instead of researching yourself.",
      inputSchema: {
        type: "object",
        properties: { topic: { type: "string", maxLength: 200, description: "The research topic, one line." }, context: { type: "string", maxLength: 1500, description: "Optional: one or two lines on what KesherAI has today for this topic." }, deep: { type: "boolean", default: false, description: "true: Deep Research (in-depth). Default false (explicit): a topic is never made deep because it is long; say deep: true only for a broad market, competitor or landscape study. A wrong choice is fixed with kesher_research_move." } },
        required: ["topic"],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
      run: (args) => viaDesk(ask, { op: "research", title: args.topic, goal: args.context, deep: args.deep === true }, (a) => a.text ?? "Queued."),
    },
    {
      name: "kesher_research_move",
      description: "Moves a WAITING research between Research and Deep Research (the card's \"Move to deep research\" / \"Move to regular research\" button), keeping its KesherAI#n number. taskId: the prompt's number (e.g. 15) or the inbox task it was made for. deep: true for Deep Research, false for regular. A prompt already sent to Gemini or done is refused.",
      inputSchema: { type: "object", properties: { taskId: { type: "string", description: "The research prompt's number (KesherAI#n without the #) or its inbox task's id.", pattern: "^[\\w-]{1,64}$" }, deep: { type: "boolean", description: "true: move to Deep Research; false: move to regular research." } }, required: ["taskId", "deep"], additionalProperties: false },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
      run: (args) => viaDesk(ask, { op: "research-move", taskId: args.taskId, deep: args.deep }, (a) => a.text ?? "Moved."),
    },
    {
      name: "kesher_cancel",
      description: "Cancels a waiting or queued task, or a research prompt that was not sent to Gemini yet (taskId: the inbox task's id, or the research's number). A RUNNING task is stopped only with confirm: true. Same checks as the hub page's Stop; an ended task or a sent research is refused.",
      inputSchema: { type: "object", properties: { taskId: { type: "string", description: "The inbox task's id (kesher_tasks) or a research prompt's number.", pattern: "^[\\w-]{1,64}$" }, confirm: { type: "boolean", description: "yes to stopping a task that is running now." } }, required: ["taskId"], additionalProperties: false },
      annotations: { readOnlyHint: false, destructiveHint: true },
      run: (args) => viaDesk(ask, { op: "cancel", taskId: args.taskId, confirm: args.confirm }, (a) => a.text ?? "Cancelled."),
    },
    {
      name: "kesher_add_code",
      description: "Adds a CODE task to KesherAI's inbox with real value: title, goal, optional check (done-when line or test command), paths (allowed paths: relative, no .., none forbidden by the inbox settings), max_files (1-60), risk (low|normal|high) and executor (auto, opencode, ghostcli, gemini-code, local, claude, antigravity). Builds the same task as \"+ Task\". The answer says whether the task may go to the Gemini code chat (gemini-code, via kesher_next_code/kesher_submit_code: low risk, at most 4 files, narrow paths, no security or private-data topics); executor gemini-code on a task that is not eligible is refused, not queued.",
      inputSchema: {
        type: "object",
        properties: {
          title: { type: "string", maxLength: 200, description: "Short title, one line." },
          goal: { type: "string", maxLength: 6000, description: "What to change and why." },
          check: { type: "string", maxLength: 300, description: "Optional: the done-when sentence or test command, one line." },
          paths: { type: "array", maxItems: 20, items: { type: "string", maxLength: 120 }, description: "Optional: the only paths the task may change, e.g. packages/core/src/x.ts or apps/web/src/**." },
          max_files: { type: "integer", minimum: 1, maximum: 60, description: "Most files it may change (default 15)." },
          risk: { type: "string", enum: ["low", "normal", "high"], description: "Default normal." },
          executor: { type: "string", enum: [...CODE_EXECUTORS], description: "Who does it (default auto)." },
          urgent: URGENT_ARG,
        },
        required: ["title", "goal"],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
      run: (args) => {
        const fault = codeArgsFault(args);
        if (fault) throw new Error(fault);
        return viaDesk(ask, { op: "add", kind: "code", title: args.title, goal: args.goal, executor: args.executor, check: args.check, paths: args.paths, maxFiles: args.max_files, risk: args.risk, urgent: args.urgent }, (a) => (a.task ? `${a.text ?? "Added."}\n${taskText(a)}` : a.text ?? "Added."));
      },
    },
    {
      name: "kesher_task_action",
      description: "Does what the task buttons do: run (start it now), queue / unqueue (its executor's line), stop (stops a running task, cancels a waiting one), assign (give it to another executor: to), done (mark it already built: the feature is in the code; it ends as done without a run, with an optional note: the commit or file), model (the task's own model: model; for Codex `<model>@<low|medium|high>`, e.g. gpt-6.3-astra@high for one large task; empty: the setting).",
      inputSchema: {
        type: "object",
        properties: {
          taskId: TASK_ID,
          action: { type: "string", enum: [...CONNECTOR_ACTIONS] },
          to: { type: "string", description: "assign only: antigravity, local, opencode, ghostcli, gemini-code, gemini, codex, claude or claude-code." },
          confirm: { type: "boolean", description: "assign only: yes to stopping a running task (or re-running an ended one) first." },
          note: { type: "string", maxLength: 200, description: "done only: the commit or file that shows it is built (optional)." },
        model: { type: "string", maxLength: 80, description: "model only: the task's model (empty: the executor's setting); Codex: <model>@<low|medium|high>." },
        },
        required: ["taskId", "action"],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: false, destructiveHint: true },
      run: (args) => viaDesk(ask, { op: "action", taskId: args.taskId, action: args.action, to: args.to, confirm: args.confirm, note: args.note, model: args.model }, (a) => a.text ?? "Done."),
    },
    {
      // The hub's kesher_task_batch (shared TASK_BATCH_TOOL): the same steps as kesher_task_action, one line each.
      name: TASK_BATCH_TOOL.name,
      description: TASK_BATCH_TOOL.description,
      inputSchema: TASK_BATCH_TOOL.inputSchema,
      annotations: { readOnlyHint: false, destructiveHint: true },
      run: async (args) => {
        const b = taskBatchQueries(args);
        if ("fault" in b) throw new Error(b.fault);
        const rows: Array<{ taskId: string; action: string; ok: boolean; text: string }> = [];
        for (const query of b.queries) {
          const q = parseConnectorQuery({ ...query, queryId: randomUUID(), at: Date.now() });
          const row = { taskId: String(query.taskId), action: String(query.action) };
          if (!q || !ask) { rows.push({ ...row, ok: false, text: "not allowed" }); continue; }
          try {
            const a = await ask(q);
            rows.push({ ...row, ok: a.ok, text: a.text ?? "" });
          } catch (e) {
            rows.push({ ...row, ok: false, text: e instanceof Error ? e.message : "failed" });
          }
        }
        return [{ type: "text", text: taskBatchText(rows) }];
      },
    },
    {
      name: "kesher_quotas",
      description: "What is left of each provider KesherAI's agents use (Antigravity, GhostCLI, OpenCode Go, Gemini, Claude, the local model): share or count left per window, and when it fills again.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      annotations: READ_ONLY,
      run: () => viaDesk(ask, { op: "quotas" }, (a) => quotasText(a.quotas ?? [])),
    },
    {
      name: USAGE_STOP_TOOL.name,
      description: USAGE_STOP_TOOL.description,
      inputSchema: USAGE_STOP_TOOL.inputSchema,
      annotations: { readOnlyHint: false, destructiveHint: false },
      run: async (args) => {
        const q = usageStopQuery(args);
        if ("fault" in q) throw new Error(q.fault);
        return viaDesk(ask, q, (a) => a.text ?? "Done.");
      },
    },
    {
      name: "kesher_agents",
      description: "KesherAI's agents (local model, Antigravity, OpenCode Go, GhostCLI…): on/off/busy, and the task each works on with its last step.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      annotations: READ_ONLY,
      run: () => viaDesk(ask, { op: "agents" }, (a) => agentsText(a.agents ?? [])),
    },
    {
      name: "kesher_night_report",
      description: "KesherAI's night self-check in one short answer (every 20 minutes, 23:00-08:00): what it started, moved, re-ran, restored, released, what failed and what needs the owner.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      annotations: READ_ONLY,
      run: () => viaDesk(ask, { op: "night" }, (a) => a.text ?? "Nothing to report."),
    },
    {
      // The hub's kesher_updates (apps/hub/src/mcp.ts UPDATES_TOOL): same arguments and words.
      name: "kesher_updates",
      description: "Checks for KesherAI updates: the installed version, the newest one and what is new in it, and what running work an update would wait for. action when_free installs it by itself as soon as nothing runs (chats and agent tasks finish first; new work waits); action now with confirm: true stops everything that runs and installs at once (what ran is written down and comes back after the restart). KesherAI restarts and is offline for a few minutes. Ask the owner before now; call check again afterwards.",
      inputSchema: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["check", "when_free", "now"], description: "check (default): read only. when_free: install once the PC is free. now: stop everything and install at once (needs confirm)." },
          confirm: { type: "boolean", description: "now only: yes, stop the running chats and tasks." },
        },
        additionalProperties: false,
      },
      annotations: { readOnlyHint: false, destructiveHint: true },
      run: async (args) => {
        const action = args.action === undefined || args.action === "check" ? "check" : args.action === "when_free" ? "when-free" : args.action === "now" ? "now" : undefined;
        if (!action) throw new Error("action must be check, when_free or now.");
        const shape = (a: ConnectorAnswer): string => (a.update ? updateText(a.update, action === "check" ? "" : a.text ?? "") : a.text ?? "Done.");
        return viaDesk(ask, action === "check" ? { op: "update" } : { op: "update-act", updateAction: action, ...(args.confirm === true ? { confirm: true } : {}) }, shape);
      },
    },
    {
      // The hub's kesher_quick_large (shared QUICK_LARGE_TOOL): the one-off "large local model in the daytime".
      name: QUICK_LARGE_TOOL.name,
      description: QUICK_LARGE_TOOL.description,
      inputSchema: QUICK_LARGE_TOOL.inputSchema,
      annotations: { readOnlyHint: false, destructiveHint: false },
      run: async (args) => {
        const q = quickLargeQuery(args);
        if ("fault" in q) throw new Error(q.fault);
        return viaDesk(ask, q, (a) => a.text ?? "Done.");
      },
    },
    {
      // The hub's kesher_ask (shared ASK_TOOL): one quick answer, {text, model, ms} or {error, ms}, as JSON text.
      name: ASK_TOOL.name,
      description: ASK_TOOL.description,
      inputSchema: ASK_TOOL.inputSchema,
      annotations: { readOnlyHint: true, destructiveHint: false },
      run: async (args) => {
        const fault = askArgsFault(args);
        if (fault) throw new Error(fault);
        return viaDesk(ask, askQuery(args), (a) => JSON.stringify(a.ask ?? { error: a.text ?? "No answer." }));
      },
    },
  ];
}
