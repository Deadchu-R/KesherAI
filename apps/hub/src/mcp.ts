/**
 * The hub's remote MCP server (Streamable HTTP, JSON answers only): the tools Claude gets when the owner adds the hub
 * as a custom connector. Claude stays the lead; the hub is its hands for what the hub itself can see and do.
 *
 * End-to-end encryption stays whole: the hub holds no key that opens a device's messages, so every read tool returns
 * metadata the hub already keeps (devices, the agents they report, waiting counts, queued task ids) plus a link to the
 * hub page, where the owner's browser opens the sealed content. `send_task` is sealed by the hub with its own key (see
 * {@link Hub.sendConnectorTask}). Every call is written to the hub's activity log (tool name and connection only).
 */
import { askArgsFault, askQuery, ASK_TOOL, QUICK_LARGE_TOOL, quickLargeQuery, USAGE_STOP_TOOL, usageStopQuery, CODE_EXECUTORS, CONNECTOR_ACTIONS, CONNECTOR_LIMITS, CONNECTOR_KINDS, codeArgsFault, CONNECTOR_EXECUTORS, mapConnectorText, redactLeaks, type ConnectorAnswer } from "../../../packages/shared/src/hub.js";
import { sentUnconfirmed, type ConnectorOp } from "../../../packages/shared/src/hub-connector.js";
import { parseResearchCall, RESEARCH_INPUT_SCHEMA, type ResearchSubmission } from "../../../packages/shared/src/research-submit.js";
import { AGENT_LIMITS, batchCount, batchHowTo } from "../../../packages/shared/src/research-agents.js";
import { EXPOSURE_AREAS } from "../../../packages/shared/src/tool-exposure.js";
import { designBatchHowTo } from "../../../packages/shared/src/design-agents.js";
import { CODE_INPUT_SCHEMA, parseCodeSubmission } from "../../../packages/shared/src/code-agents.js";
import { DESIGN_INPUT_SCHEMA, parseDesignSubmission, removedWords } from "../../../packages/shared/src/design-submit.js";
import { designTaskGoal } from "../../../packages/shared/src/design-tab.js";
import { BATCH_CLAIM, BATCH_COPY_ID, BATCH_PROVIDER, parseBatchClaim } from "../../../packages/shared/src/gemini-batch-claim.js";
import { BATCH_REMOTE, parseBatchGet } from "../../../packages/shared/src/gemini-batch-remote.js";
import { agentsText, approvalsText, jobsText, quotasText, taskBatchQueries, taskBatchText, TASK_BATCH_TOOL, taskText, taskShapedText, tasksShapedText, fieldsFault, FIELDS_SCHEMA, SINCE_SCHEMA, sinceFault, TASK_LIST_FIELDS, TASK_DETAIL_FIELDS, updateText } from "../../../packages/shared/src/connector-text.js";
import { MCP_APP_MIME, VIEW_URIS, VIEWS } from "./connector-views.js";
import { scrubSecrets } from "./diag.js";
import type { Hub } from "./hub.js";

/** MCP protocol versions this server speaks, newest first. */
export const MCP_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"] as const;

/** A JSON-RPC answer. */
type RpcAnswer = { jsonrpc: "2.0"; id: string | number | null } & ({ result: unknown } | { error: { code: number; message: string } });

const rpcError = (id: string | number | null, code: number, message: string): RpcAnswer => ({ jsonrpc: "2.0", id, error: { code, message } });

/** A tool's text and structured answer (MCP `CallToolResult`). */
function toolResult(data: Record<string, unknown>): Record<string, unknown> {
  return { content: [{ type: "text", text: JSON.stringify(data, null, 1) }], structuredContent: data };
}

/** What one research submission's answer says: sent (and where) or already received. */
function sentText(sub: ResearchSubmission, r: { duplicate: boolean; delivered: boolean; pc: string }): string {
  return r.duplicate
    ? `Already received: "${sub.title}" reached KesherAI before; nothing was sent again.`
    : `Sent to KesherAI on "${r.pc}" (${r.delivered ? "delivered now" : "it is off; delivered when it is on, within 7 days"}): "${sub.title}", ${sub.tasks.length} task${sub.tasks.length === 1 ? "" : "s"}.`;
}

/** A tool's error in words (the model reads it and can try again; not a protocol error). */
function toolError(text: string): Record<string, unknown> {
  return { content: [{ type: "text", text }], isError: true };
}

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const NO_INPUT = { type: "object", properties: {}, additionalProperties: false };

/** Why content is not here: said in each read tool's answer, so the model tells the owner where to look. */
const SEALED_NOTE = "Task text, results, approvals and agent steps are end-to-end encrypted between KesherAI's devices; the hub cannot read them. Open the link to see them on the hub page (the browser decrypts).";

/** The arguments that pick items for "Copy many for Gemini" (`kesher_batch_items`, `kesher_batch_plan`; the PC checks them again). */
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
const DEVICE_ARG = { type: "string", description: "The PC's id or name (optional when one PC lets the connector in)." } as const;
const URGENT_ARG = { type: "boolean", description: "true: put it at the head of its executor's line (the app's urgent), not at the end. Only for work that cannot wait." } as const;
const TASK_ID_ARG = { type: "string", description: "The task's id (from kesher_tasks).", pattern: "^[\\w-]{1,64}$" } as const;

/**
 * `kesher_updates` (11.12): the PC's version, whether a newer KesherAI is out and what is new, what an update would
 * wait for, and the Updates page's two buttons. KesherAI's own MCP server lists the same tool (mcp-connector-tools.ts).
 */
export const UPDATES_TOOL = {
  name: "kesher_updates",
  title: "KesherAI updates",
  description: "Checks for KesherAI updates on the PC: the installed version, the newest one and what is new in it, and what running work an update would wait for. action when_free installs it by itself as soon as nothing runs (chats and agent tasks finish first; new work waits); action now with confirm: true stops everything that runs and installs at once (what ran is written down and comes back after the restart). KesherAI restarts and is offline for a few minutes. Ask the owner before now; call check again afterwards.",
  inputSchema: {
    type: "object",
    properties: {
      action: { type: "string", enum: ["check", "when_free", "now"], description: "check (default): read only. when_free: install once the PC is free. now: stop everything and install at once (needs confirm)." },
      confirm: { type: "boolean", description: "now only: yes, stop the running chats and tasks." },
      device: DEVICE_ARG,
    },
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  _meta: { ui: { resourceUri: VIEW_URIS.updates } },
} as const;

/** The tools, as `tools/list` returns them. */
export const MCP_TOOLS = [
  {
    name: "list_devices",
    title: "List devices",
    description: "The owner's paired KesherAI devices on the hub: name, kind (pc, phone, claude-chat), online, last seen, busy, version, and what each PC accepts (tasks, local-model tasks, Antigravity tasks).",
    inputSchema: NO_INPUT,
    annotations: READ_ONLY,
  },
  {
    name: "get_agent_status",
    title: "Agent status",
    description: "The agents each device reports (local model, Antigravity, vendor sessions such as Claude Remote Control): kind, on/off/busy and label, and whether the device is busy. Live steps are encrypted: the answer links to the hub page's Agents tab.",
    inputSchema: { type: "object", properties: { device: { type: "string", description: "A device's id or name (optional; all devices when empty)." } }, additionalProperties: false },
    annotations: READ_ONLY,
  },
  {
    name: "waiting_for_approval",
    title: "Waiting for approval",
    description: "How many things wait for the owner's approval or Run press on each PC (the count each PC last reported). What waits is encrypted: the answer links to the hub page, where the owner approves.",
    inputSchema: NO_INPUT,
    annotations: READ_ONLY,
  },
  {
    name: "list_tasks",
    title: "List tasks",
    description: "What the hub can see of tasks: sealed task messages still waiting for each PC, and the tasks sent through this connector (id, PC, executor, time, whether the PC took it). Titles, status and results are encrypted: the answer links to the hub page's Tasks tab.",
    inputSchema: NO_INPUT,
    annotations: READ_ONLY,
  },
  {
    name: "send_task",
    title: "Send a task to a PC",
    description:
      "Sends a task to one of the owner's PCs, sealed to it. The PC adds it to its task board as 'from the cloud hub'. executor 'pc-antigravity' (default) waits for the owner's Run press; 'pc-local' runs on the PC's local model. Only a PC that opted in to that kind of task takes it. The result shows on the PC and the hub page, not here.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", description: "Short title (up to 200 characters).", maxLength: 200 },
        spec: { type: "string", description: "What to do, in full (up to 8000 characters).", maxLength: 8000 },
        device: { type: "string", description: "The PC's id or name (optional when only one PC takes this kind of task)." },
        executor: { type: "string", enum: ["pc-antigravity", "pc-local"], description: "Who does it on the PC (default pc-antigravity)." },
      },
      required: ["title"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  // ---- through the PC (hub-connector.ts): only while the PC's "Claude connector may read and run" is on ----
  {
    name: "kesher_tasks",
    title: "Task inbox",
    description: "Lists the PC's task inbox: id, kind (research, deep-research, design, code or task), title, state, executor, queue place and steps. filter: open (waiting/queued), running, ended, or all (default); kind: only that kind. Needs the PC's \"Claude connector may read and run\" setting.",
    inputSchema: {
      type: "object",
      properties: {
        filter: { type: "string", enum: ["open", "running", "ended", "all"], description: "Which tasks (default all)." },
        kind: { type: "string", enum: [...CONNECTOR_KINDS], description: "Only this kind of task." },
        executor: { type: "string", description: "Only this executor's tasks: antigravity, local, opencode, ghostcli, gemini, claude." },
        categories: { type: "string", description: "Also one summed time estimate for these work categories together, e.g. \"0a, 0b, 16\".", maxLength: 200 },
        deadline: { type: "string", description: "The owner's deadline in words (\"by tomorrow 9:00\", \"עד מחר בבוקר\"): adds agents needed, whether it can be met and the Claude quota share, for `categories` (or all).", maxLength: 100 },
        since: SINCE_SCHEMA,
        summary: { type: "boolean", description: "Token saver: only counts by state plus the tasks that need action (waiting for the owner, failed, partial)." },
        limit: { type: "integer", minimum: 1, maximum: 200, description: "Token saver: only the newest N rows." },
        fields: FIELDS_SCHEMA,
        page: { type: "integer", minimum: 1, maximum: 100, description: "Which page (1, the default, is the newest 30; the answer says how many pages there are)." },
        device: DEVICE_ARG,
      },
      additionalProperties: false,
    },
    annotations: READ_ONLY,
    _meta: { ui: { resourceUri: VIEW_URIS.board } },
  },
  {
    name: "kesher_add_design",
    title: "Add a design task",
    description: "Adds a design task to the PC's Designs tab: a board for one screen, made by another model (default antigravity, which waits for Run) and only reviewed and published by Claude.",
    inputSchema: {
      type: "object",
      properties: {
        screen: { type: "string", description: "The screen, e.g. ModelMenu.", maxLength: 120 },
        change: { type: "string", description: "What to change or design.", maxLength: 1500 },
        refs: { type: "string", description: "Optional reference boards, comma separated.", maxLength: 600 },
        executor: { type: "string", enum: [...CONNECTOR_EXECUTORS], description: "Who does it (default antigravity)." },
        device: DEVICE_ARG,
      },
      required: ["screen", "change"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: "kesher_batch_items",
    title: "Items for Gemini",
    description: "Lists what can go to Gemini in one \"Copy many\" batch (Tasks): design tasks, research, Deep Research and Gemini code tasks: key (<kind>:<id>), title, category and whether the owner already copied it (waiting / sent). Pick by kinds, scope (all, waiting, category) or keys. Never returns the briefs.",
    inputSchema: { ...BATCH_SELECT, properties: { ...BATCH_SELECT.properties, device: DEVICE_ARG } },
    annotations: READ_ONLY,
  },
  {
    name: "kesher_batch_plan",
    title: "Plan the Gemini batch copy",
    description: "Plans \"Copy many for Gemini\": how many items of each kind the selection holds and into how many copies the ONE batch prompt splits (rules once per kind, each item as KesherAI#<id> <kind>: <title>, each kind sent back through its own tool). The prompt itself is copied by the owner in KesherAI › Tasks › Copy many for Gemini (too long for this line; it stays on the PC).",
    inputSchema: { ...BATCH_SELECT, properties: { ...BATCH_SELECT.properties, device: DEVICE_ARG } },
    annotations: READ_ONLY,
  },
  {
    name: "kesher_add_research",
    title: "Queue a research",
    description: "Puts a research topic into the PC's research queue (Tasks › Research, or Deep Research with deep: true). The PC builds the Gemini prompt (its title starts with KesherAI#n); Gemini runs it, never Claude. Use it for broad research instead of researching yourself.",
    inputSchema: {
      type: "object",
      properties: {
        topic: { type: "string", description: "The research topic, one line.", maxLength: 200 },
        context: { type: "string", description: "Optional: one or two lines on what KesherAI has today for this topic.", maxLength: 1500 },
        deep: { type: "boolean", default: false, description: "true: Deep Research (in-depth). Default false (explicit): a topic is never made deep because it is long; say deep: true only for a broad market, competitor or landscape study. A wrong choice is fixed with kesher_research_move." },
        device: DEVICE_ARG,
      },
      required: ["topic"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: "kesher_research_move",
    title: "Move a research between Research and Deep Research",
    description: "Moves a WAITING research between Research and Deep Research (the card's \"Move to deep research\" / \"Move to regular research\" button), keeping its KesherAI#n number. taskId: the prompt's number (e.g. 15) or the inbox task it was made for. deep: true for Deep Research, false for regular. A prompt already sent to Gemini or done is refused.",
    inputSchema: {
      type: "object",
      properties: {
        taskId: { type: "string", description: "The research prompt's number (KesherAI#n without the #) or its inbox task's id.", pattern: "^[\\w-]{1,64}$" },
        deep: { type: "boolean", description: "true: move to Deep Research; false: move to regular research." },
        device: DEVICE_ARG,
      },
      required: ["taskId", "deep"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "kesher_cancel",
    title: "Cancel a waiting task or research",
    description: "Cancels a waiting or queued task, or a research prompt that was not sent to Gemini yet (taskId: the inbox task's id, or the research's number). A RUNNING task is stopped only with confirm: true. Same checks as the hub page's Stop; an ended task or a sent research is refused.",
    inputSchema: {
      type: "object",
      properties: {
        taskId: { type: "string", description: "The inbox task's id (kesher_tasks) or a research prompt's number.", pattern: "^[\\w-]{1,64}$" },
        confirm: { type: "boolean", description: "yes to stopping a task that is running now." },
        device: DEVICE_ARG,
      },
      required: ["taskId"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  },
  {
    name: "kesher_add_code",
    title: "Add a code task",
    description: "Adds a CODE task to the PC's task inbox, as the app's \"+ Task\" does, with real value: a check (done-when line or test command), the allowed paths (relative, no .., none forbidden by the PC's inbox settings), max_files, risk and executor. The answer says whether the task may go to the Gemini code chat (gemini-code, via kesher_next_code/kesher_submit_code: low risk, at most 4 files, narrow paths, no security or private-data topics); executor gemini-code on a task that is not eligible is refused, not queued.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", description: "Short title, one line.", maxLength: 200 },
        goal: { type: "string", description: "What to change and why (up to 6000 characters).", maxLength: 6000 },
        check: { type: "string", description: "Optional: the done-when sentence or test command, one line.", maxLength: 300 },
        paths: { type: "array", description: "Optional: the only paths the task may change, e.g. packages/core/src/x.ts or apps/web/src/**.", maxItems: 20, items: { type: "string", maxLength: 120 } },
        max_files: { type: "integer", description: "Most files it may change, 1 to 60 (default 15).", minimum: 1, maximum: 60 },
        risk: { type: "string", enum: ["low", "normal", "high"], description: "Default normal." },
        executor: { type: "string", enum: [...CODE_EXECUTORS], description: "Who does it (default auto)." },
        urgent: URGENT_ARG,
        device: DEVICE_ARG,
      },
      required: ["title", "goal"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: "kesher_task",
    title: "One task",
    description: "One task of the PC's inbox in full: state, executor, model, branch, steps so far, the latest steps, and its result or why it failed.",
    inputSchema: { type: "object", properties: { taskId: TASK_ID_ARG, fields: FIELDS_SCHEMA, since: SINCE_SCHEMA, device: DEVICE_ARG }, required: ["taskId"], additionalProperties: false },
    annotations: READ_ONLY,
    _meta: { ui: { resourceUri: VIEW_URIS.task } },
  },
  {
    name: "kesher_add_task",
    title: "Add a task",
    description: "Adds a task to the PC's task inbox, as the app's \"+ Task\" does. executor auto (default) lets the PC pick; antigravity waits for Run.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", description: "Short title (up to 200 characters).", maxLength: 200 },
        goal: { type: "string", description: "What to do and how to check it (up to 6000 characters).", maxLength: 6000 },
        executor: { type: "string", enum: [...CONNECTOR_EXECUTORS], description: "Who does it (default auto)." },
        urgent: URGENT_ARG,
        device: DEVICE_ARG,
      },
      required: ["title", "goal"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    _meta: { ui: { resourceUri: VIEW_URIS.task } },
  },
  {
    name: "kesher_task_batch",
    title: "Several task actions in one call",
    description: TASK_BATCH_TOOL.description,
    inputSchema: { ...TASK_BATCH_TOOL.inputSchema, properties: { ...TASK_BATCH_TOOL.inputSchema.properties, device: DEVICE_ARG } },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  },
  {
    name: "kesher_task_action",
    title: "Run, queue, assign, stop or mark a task built",
    description: "Does what the hub page's task buttons do: run (start it now; Antigravity too), queue / unqueue (its executor's line), stop (stops a running task, cancels a waiting one), assign (give it to another executor: to), done (mark it already built: the feature is in the code; it ends as done without a run, with an optional note: the commit or file), model (the task's own model: model; for Codex `<model>@<low|medium|high>`, e.g. gpt-6.3-astra@high for one large task; empty: the setting).",
    inputSchema: {
      type: "object",
      properties: {
        taskId: TASK_ID_ARG,
        action: { type: "string", enum: [...CONNECTOR_ACTIONS] },
        to: { type: "string", description: "assign only: antigravity, local, opencode, ghostcli, gemini, claude or claude-code." },
        confirm: { type: "boolean", description: "assign only: yes to stopping a running task (or re-running an ended one) first." },
        note: { type: "string", maxLength: 200, description: "done only: the commit or file that shows it is built (optional)." },
        model: { type: "string", maxLength: 80, description: "model only: the task's model (empty: the executor's setting); Codex: <model>@<low|medium|high>." },
        device: DEVICE_ARG,
      },
      required: ["taskId", "action"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  },
  {
    ...QUICK_LARGE_TOOL,
    inputSchema: { ...QUICK_LARGE_TOOL.inputSchema, properties: { ...QUICK_LARGE_TOOL.inputSchema.properties, device: DEVICE_ARG } },
  },
  {
    ...ASK_TOOL,
    inputSchema: { ...ASK_TOOL.inputSchema, properties: { ...ASK_TOOL.inputSchema.properties, device: DEVICE_ARG } },
  },
  {
    name: "kesher_quotas",
    title: "Provider quotas",
    description: "What is left of each provider the PC's agents use (Antigravity, GhostCLI, OpenCode Go, Gemini, Claude, the local model): share or count left per window, and when it fills again.",
    inputSchema: { type: "object", properties: { device: DEVICE_ARG }, additionalProperties: false },
    annotations: READ_ONLY,
    _meta: { ui: { resourceUri: VIEW_URIS.quotas } },
  },
  {
    ...USAGE_STOP_TOOL,
    inputSchema: { ...USAGE_STOP_TOOL.inputSchema, properties: { ...USAGE_STOP_TOOL.inputSchema.properties, device: DEVICE_ARG } },
  },
  {
    name: "kesher_approvals",
    title: "Approvals waiting",
    description: "The approval cards waiting in the PC's chats (what the agent wants to do: a command or a file change, which tool, why, a short preview) and whether the PC lets Claude answer them. Shows the **approvals** view with Allow, Deny and Allow for 10 minutes. Needs the PC's \"Claude connector may read and run\" setting.",
    inputSchema: { type: "object", properties: { device: DEVICE_ARG }, additionalProperties: false },
    annotations: READ_ONLY,
    _meta: { ui: { resourceUri: VIEW_URIS.approvals } },
  },
  {
    name: "kesher_approve",
    title: "Answer an approval card",
    description: "Allows or denies one waiting approval card (conversationId and requestId from kesher_approvals). Works only when the user also turned on \"let the connected app answer approval cards\" in KesherAI (Settings › Use KesherAI from other apps); dangerous commands and screen control always stay the user's own to approve. forMinutes (allow only, e.g. 10) keeps allowing that tool in that chat for a while. decision edit (only a card marked editable) allows it once with `edited` in place of its one field (an address, text or keys); the PC checks the edited step again and may refuse it. Show the user what the card does, and your edit, before you allow it.",
    inputSchema: {
      type: "object",
      properties: {
        conversationId: { type: "string", description: "The chat's id (from kesher_approvals).", pattern: "^[\\w-]{1,64}$" },
        requestId: { type: "string", description: "The card's id (from kesher_approvals).", pattern: "^[\\w-]{1,64}$" },
        decision: { type: "string", enum: ["allow", "deny", "edit"] },
        edited: { type: "string", minLength: 1, maxLength: 4000, description: "edit only: the new value of the card's editable field." },
        forMinutes: { type: "integer", minimum: 1, maximum: 60, description: "allow only: also keep allowing this tool in this chat for this many minutes." },
        device: DEVICE_ARG,
      },
      required: ["conversationId", "requestId", "decision"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  },
  {
    name: "kesher_jobs",
    title: "Picture, sound, video and 3D jobs",
    description: "The PC's ComfyUI jobs (pictures, music and sound, video, 3D): running, waiting and the latest finished ones, with the prompt, what each made and why one failed. Shows the **jobs** view with Cancel and Retry. Only text: the files stay on the PC. Needs ComfyUI running and the PC's \"Claude connector may read and run\" setting.",
    inputSchema: { type: "object", properties: { device: DEVICE_ARG }, additionalProperties: false },
    annotations: READ_ONLY,
    _meta: { ui: { resourceUri: VIEW_URIS.jobs } },
  },
  {
    name: "kesher_job",
    title: "Follow, cancel or retry a job",
    description: "status follows a job that kesher_call returned (jobId starting xj-): running, awaiting_approval (the owner has not answered in KesherAI), done (text and assetIds), failed or denied. cancel takes a waiting job out of ComfyUI's queue or stops the running one; retry queues a finished, failed or cancelled job's graph again (refused while a game runs or ComfyUI is down; it never starts ComfyUI). jobId from kesher_jobs.",
    inputSchema: {
      type: "object",
      properties: {
        jobId: { type: "string", description: "The job's id (from kesher_jobs).", pattern: "^[\\w-]{1,64}$" },
        action: { type: "string", enum: ["cancel", "retry", "status"], description: "status follows a kesher_call job (jobId xj-...): running, awaiting_approval, done with its text, failed. cancel also stops one." },
        device: DEVICE_ARG,
      },
      required: ["jobId", "action"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  },
  {
    name: "kesher_agents",
    title: "Running agents",
    description: "The PC's agents (local model, Antigravity, OpenCode Go, GhostCLI…): on/off/busy, and the task each works on with its last step.",
    inputSchema: { type: "object", properties: { device: DEVICE_ARG }, additionalProperties: false },
    annotations: READ_ONLY,
  },
  {
    name: "kesher_night_report",
    title: "Night self-check",
    description: "KesherAI's night self-check in one short answer (every 20 minutes, 23:00-08:00): what it started, moved, re-ran, restored, released, what failed and what needs the owner.",
    inputSchema: { type: "object", properties: { device: DEVICE_ARG }, additionalProperties: false },
    annotations: READ_ONLY,
  },
  UPDATES_TOOL,
  {
    name: "kesher_tools",
    title: "Find a KesherAI tool",
    description: "Lists this connector's tools with one line each, optionally only those matching a word (task, research, design, approve, quota…). Call it first when unsure which tool fits; it asks no device.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", maxLength: 60, description: "A word to look for in tool names and descriptions (any language of the tool text); empty lists all." },
        area: { type: "string", enum: EXPOSURE_AREAS.map((a) => a.id), description: "Ask the PC for the tools of one area of KesherAI's own tools (design, 3d, sound, pictures, video, engines, study); run them with kesher_call." },
        name: { type: "string", maxLength: 60, pattern: "^[a-z][a-z0-9_]*$", description: "Ask the PC for one of KesherAI's own tools by exact name, with its JSON schema." },
        device: DEVICE_ARG,
      },
      additionalProperties: false,
    },
    annotations: READ_ONLY,
  },
  {
    name: "kesher_call",
    title: "Run a KesherAI tool",
    description: "Runs one of KesherAI's own tools on the PC by name with JSON arguments (design, 3D, sound, pictures, video, game engines, study; names and schemas from kesher_tools with area or name). A quick tool answers at once; a long one (a model making a picture or a 3D model) answers with a jobId to follow with kesher_job. A tool that changes things waits for the owner's yes in KesherAI (state awaiting_approval): never try to get around it. Needs the PC's \"Claude connector may read and run\" setting and the area turned on in KesherAI (Settings > Connector).",
    inputSchema: {
      type: "object",
      properties: {
        tool: { type: "string", maxLength: 60, pattern: "^[a-z][a-z0-9_]*$", description: "The tool's name (from kesher_tools)." },
        arguments: { type: "object", description: "The tool's arguments, as its schema says." },
        device: DEVICE_ARG,
      },
      required: ["tool"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
] as const;

type ToolName = (typeof MCP_TOOLS)[number]["name"];

/** One tool's directory line: its name and the first sentence of its description (at most 160 characters). */
export interface ToolLine {
  name: string;
  summary: string;
}

/**
 * The tool directory behind `kesher_tools`: every tool of the list with a one-line summary, filtered by a word.
 *
 * @param tools - The tools (name and description).
 * @param query - The word to look for (case-insensitive, in the name, title and description); empty keeps all.
 * @returns The matching tools in list order.
 */
export function toolDirectory(tools: ReadonlyArray<{ name: string; title?: string; description: string }>, query = ""): ToolLine[] {
  const q = query.trim().toLowerCase().slice(0, 60);
  return tools
    .filter((t) => !q || `${t.name} ${t.title ?? ""} ${t.description}`.toLowerCase().includes(q))
    .map((t) => {
      const first = /^.*?[.!?](?=\s|$)/s.exec(t.description)?.[0] ?? t.description;
      return { name: t.name, summary: first.length > 160 ? `${first.slice(0, 157)}...` : first };
    });
}

/** The PC's tool answers carry their JSON in `text`; the hub passes it on as the structured answer (the PC already hid personal data). */
function exposureAnswer(a: ConnectorAnswer, pc: string): { data: Record<string, unknown>; text: string } {
  const text = a.text ?? "{}";
  let data: Record<string, unknown> = {};
  try {
    const p = JSON.parse(text) as unknown;
    if (p && typeof p === "object" && !Array.isArray(p)) data = p as Record<string, unknown>;
  } catch {
    data = { text };
  }
  return { data: { pc, ...data }, text };
}

const str = (v: unknown, max: number): string => (typeof v === "string" ? v.slice(0, max) : "");

/** A list's text, with the PC's note under it (what was left out of a long answer). */
const withNote = (list: string, a: ConnectorAnswer): string => (a.text ? `${list}\n${a.text}` : list);

/**
 * Runs one tool for a connection.
 *
 * @param hub - The hub.
 * @param name - The tool.
 * @param args - Its arguments.
 * @param hubUrl - The hub page's address (for the "open in hub" links).
 * @param grantId - The connection that calls.
 * @returns The tool's result.
 */
export async function callTool(hub: Hub, name: ToolName, args: Record<string, unknown>, hubUrl: string, grantId: string): Promise<Record<string, unknown>> {
  switch (name) {
    case "kesher_tasks": {
      const fault = sinceFault(args.since) ?? fieldsFault(args.fields, TASK_LIST_FIELDS);
      if (fault) return toolError(fault);
      return viaPc(hub, grantId, args, { op: "tasks", filter: args.filter, executor: args.executor, kind: args.kind, page: args.page, categories: args.categories, deadline: args.deadline }, (a, pc) => ({
        data: { pc, tasks: a.tasks ?? [], ...(a.categoryEta?.length ? { categoryEta: a.categoryEta } : {}), ...(a.deadlinePlan ? { deadlinePlan: a.deadlinePlan } : {}), ...(a.text ? { text: a.text } : {}) },
        text: a.text ? `${tasksShapedText(a.tasks ?? [], { ...args, now: a.at })}\n${a.text}` : tasksShapedText(a.tasks ?? [], { ...args, now: a.at }),
      }));
    }
    case "kesher_task": {
      const fault = sinceFault(args.since) ?? fieldsFault(args.fields, TASK_DETAIL_FIELDS);
      if (fault) return toolError(fault);
      return viaPc(hub, grantId, args, { op: "task", taskId: args.taskId }, (a, pc) => ({ data: { pc, ...(a.task ? { task: a.task } : {}), ...(a.text ? { text: a.text } : {}) }, text: a.task ? withNote(taskShapedText(a, args), a) : a.text ?? "No such task." }));
    }
    case "kesher_add_task":
      return viaPc(hub, grantId, args, { op: "add", title: args.title, goal: args.goal, executor: args.executor, urgent: args.urgent }, (a, pc) => ({ data: { pc, text: a.text ?? "Added.", ...(a.task ? { task: a.task } : {}) }, text: a.task ? `${a.text ?? "Added."}\n${taskText(a)}` : a.text ?? "Added." }));
    case "kesher_add_design": {
      const screen = String(args.screen ?? "").slice(0, 120);
      return viaPc(hub, grantId, args, { op: "add", title: `עיצוב: ${screen}`.slice(0, 200), goal: designTaskGoal({ screen, change: String(args.change ?? ""), refs: String(args.refs ?? "") }), executor: args.executor ?? "antigravity", kind: "design" }, (a, pc) => ({ data: { pc, text: a.text ?? "Added.", ...(a.task ? { task: a.task } : {}) }, text: a.text ?? "Added." }));
    }
    case "kesher_batch_items":
      return viaPc(hub, grantId, args, { op: "batch-items", scope: args.scope, category: args.category, kinds: args.kinds, ids: args.ids }, (a, pc) => ({ data: { pc, items: a.tasks ?? [], ...(a.text ? { text: a.text } : {}) }, text: a.tasks?.length ? a.tasks.map((t) => `${t.taskId}  ${t.state}  ${t.title}`).join("\n") : a.text ?? "Nothing waits for Gemini." }));
    case "kesher_batch_plan":
      return viaPc(hub, grantId, args, { op: "batch-plan", scope: args.scope, category: args.category, kinds: args.kinds, ids: args.ids }, (a, pc) => ({ data: { pc, text: a.text ?? "" }, text: a.text ?? "Done." }));
    case "kesher_add_code": {
      const fault = codeArgsFault(args);
      if (fault) return toolError(fault);
      return viaPc(hub, grantId, args, { op: "add", kind: "code", title: args.title, goal: args.goal, executor: args.executor, check: args.check, paths: args.paths, maxFiles: args.max_files, risk: args.risk, urgent: args.urgent }, (a, pc) => ({ data: { pc, text: a.text ?? "Added.", ...(a.task ? { task: a.task } : {}) }, text: a.task ? `${a.text ?? "Added."}\n${taskText(a)}` : a.text ?? "Added." }));
    }
    case "kesher_add_research":
      return viaPc(hub, grantId, args, { op: "research", title: args.topic, goal: args.context, deep: args.deep === true }, (a, pc) => ({ data: { pc, text: a.text ?? "Queued." }, text: a.text ?? "Queued." }));
    case "kesher_research_move":
      return viaPc(hub, grantId, args, { op: "research-move", taskId: args.taskId, deep: args.deep }, (a, pc) => ({ data: { pc, ok: a.ok, text: a.text ?? "" }, text: a.text ?? "Moved." }));
    case "kesher_cancel":
      return viaPc(hub, grantId, args, { op: "cancel", taskId: args.taskId, confirm: args.confirm }, (a, pc) => ({ data: { pc, ok: a.ok, text: a.text ?? "" }, text: a.text ?? "Cancelled." }));
    case "kesher_task_batch": {
      const b = taskBatchQueries(args);
      if ("fault" in b) return toolError(b.fault);
      const rows: Array<{ taskId: string; action: string; ok: boolean; text: string }> = [];
      let pc = "";
      for (const query of b.queries) {
        const row = { taskId: String(query.taskId), action: String(query.action) };
        const r = await hub.connectorAsk(query, grantId, str(args.device, 64));
        if ("error" in r) { rows.push({ ...row, ok: false, text: r.error }); continue; }
        pc = r.pc;
        const a = mapConnectorText(r.answer, connectorScrub);
        rows.push({ ...row, ok: a.ok, text: a.text ?? "" });
      }
      return { content: [{ type: "text", text: taskBatchText(rows) }], structuredContent: { pc, results: rows } };
    }
    case "kesher_task_action":
      return viaPc(hub, grantId, args, { op: "action", taskId: args.taskId, action: args.action, to: args.to, confirm: args.confirm, note: args.note, model: args.model }, (a, pc) => ({ data: { pc, ok: a.ok, text: a.text ?? "" }, text: a.text ?? "Done." }));
    case "kesher_quick_large": {
      // On needs its end (a clock time or hours): refused here before anything is sent; the PC checks it again.
      const q = quickLargeQuery(args);
      if ("fault" in q) return toolError(q.fault);
      return viaPc(hub, grantId, args, q, (a, pc) => ({ data: { pc, ok: a.ok, text: a.text ?? "" }, text: a.text ?? "Done." }));
    }
    case "kesher_usage_stop": {
      const q = usageStopQuery(args);
      if ("fault" in q) return toolError(q.fault);
      return viaPc(hub, grantId, args, q, (a, pc) => ({ data: { pc, ok: a.ok, text: a.text ?? "" }, text: a.text ?? "Done." }));
    }
    case "kesher_ask": {
      // One quick answer (quick-ask.ts on the PC): its own longer wait, never retried by the hub (the caller may try once more).
      const fault = askArgsFault(args);
      if (fault) return toolError(fault);
      const r = await hub.connectorAsk(askQuery(args), grantId, str(args.device, 64), CONNECTOR_LIMITS.askWaitMs);
      if ("error" in r) return toolError(r.error);
      const a = mapConnectorText(r.answer, connectorScrub);
      if (!a.ok || !a.ask) return toolError(a.text ?? "The PC gave no answer.");
      return "text" in a.ask ? toolResult({ text: a.ask.text, model: a.ask.model, ms: a.ask.ms }) : { ...toolResult({ error: a.ask.error, ms: a.ask.ms }), isError: true };
    }
    case "kesher_quotas":
      return viaPc(hub, grantId, args, { op: "quotas" }, (a, pc) => ({
        data: { pc, quotas: a.quotas ?? [], ...(a.text ? { text: a.text } : {}) },
        text: withNote(quotasText(a.quotas ?? []), a),
      }));
    case "kesher_tools": {
      // An area the line would drop (another case, a typo) is said, not silently turned into "every area" (18.12).
      const area = str(args.area, 16).trim().toLowerCase();
      if (area && !EXPOSURE_AREAS.some((x) => x.id === area)) return toolError(`No such area "${area}". Areas: ${EXPOSURE_AREAS.map((x) => x.id).join(", ")}.`);
      if (area || str(args.name, 60))
        return viaPc(hub, grantId, args, { op: "tool-list", area, word: str(args.query, 60), tool: str(args.name, 60) }, (a, pc) => exposureAnswer(a, pc));
      const found = toolDirectory(MCP_TOOLS, str(args.query, 60));
      return toolResult({ tools: found, ...(found.length ? {} : { note: "No tool matches; call kesher_tools with no query to list them all." }) });
    }
    case "kesher_updates": {
      const action = args.action === undefined || args.action === "check" ? "check" : args.action === "when_free" ? "when-free" : args.action === "now" ? "now" : undefined;
      if (!action) return toolError("action must be check, when_free or now.");
      const shape = (a: ConnectorAnswer, pc: string): { data: Record<string, unknown>; text: string } => ({ data: { pc, ...(a.update ? { update: a.update } : {}), ...(a.text ? { text: a.text } : {}) }, text: a.update ? updateText(a.update, action === "check" ? "" : a.text ?? "") : a.text ?? "Done." });
      if (action === "check") return viaPc(hub, grantId, args, { op: "update" }, shape);
      return viaPc(hub, grantId, args, { op: "update-act", updateAction: action, ...(args.confirm === true ? { confirm: true } : {}) }, shape);
    }
    case "kesher_agents":
      return viaPc(hub, grantId, args, { op: "agents" }, (a, pc) => ({
        data: { pc, agents: a.agents ?? [], ...(a.text ? { text: a.text } : {}) },
        text: withNote(agentsText(a.agents ?? []), a),
      }));
    case "kesher_night_report":
      return viaPc(hub, grantId, args, { op: "night" }, (a, pc) => ({ data: { pc, text: a.text ?? "" }, text: a.text ?? "Nothing to report." }));
    case "kesher_approvals":
      return viaPc(hub, grantId, args, { op: "approvals" }, (a, pc) => ({ data: { pc, approvals: a.approvals ?? [], canAnswer: a.canAnswer === true, ...(a.text ? { text: a.text } : {}) }, text: withNote(approvalsText(a.approvals ?? [], a.canAnswer), a) }));
    case "kesher_jobs":
      return viaPc(hub, grantId, args, { op: "jobs" }, (a, pc) => ({ data: { pc, jobs: a.jobs ?? [], ...(a.text ? { text: a.text } : {}) }, text: a.jobs ? withNote(jobsText(a.jobs), a) : a.text ?? "No model jobs." }));
    case "kesher_call":
      return viaPc(hub, grantId, args, { op: "tool-call", tool: args.tool, toolArgs: args.arguments ?? {} }, (a, pc) => exposureAnswer(a, pc));
    case "kesher_job":
      if (args.action === "status" || (typeof args.jobId === "string" && args.jobId.startsWith("xj-")))
        return viaPc(hub, grantId, args, { op: "tool-job", jobId: args.jobId, toolAction: args.action === "cancel" ? "cancel" : "status" }, (a, pc) => exposureAnswer(a, pc));
      return viaPc(hub, grantId, args, { op: "job-action", jobId: args.jobId, jobAction: args.action }, (a, pc) => ({ data: { pc, ok: a.ok, text: a.text ?? "" }, text: a.text ?? "Done." }));
    case "kesher_approve":
      return viaPc(hub, grantId, args, { op: "approve", conversationId: args.conversationId, requestId: args.requestId, decision: args.decision, forMinutes: args.forMinutes, edited: args.edited }, (a, pc) => ({ data: { pc, ok: a.ok, text: a.text ?? "" }, text: a.text ?? "Done." }));
    case "list_devices":
      return toolResult({
        devices: hub.presence().map((d) => ({
          id: d.id,
          name: d.name,
          kind: d.kind,
          online: d.online,
          ...(d.lastSeen ? { lastSeen: d.lastSeen } : {}),
          busy: d.busy,
          ...(d.version ? { version: d.version } : {}),
          ...(d.kind === "pc" ? { accepts: { tasks: d.optIn.acceptTasks, localModel: d.optIn.acceptTasks && d.optIn.acceptLocal, antigravity: d.optIn.acceptTasks && d.optIn.acceptAntigravity } } : {}),
        })),
        hubUrl: `${hubUrl}/#devices`,
      });
    case "get_agent_status": {
      const want = str(args.device, 64).trim().toLowerCase();
      const devs = hub.presence().filter((d) => !want || d.id.toLowerCase() === want || d.name.toLowerCase() === want);
      if (want && !devs.length) return toolError(`No device is called "${want}". Use list_devices to see them.`);
      return toolResult({ devices: devs.map((d) => ({ id: d.id, name: d.name, online: d.online, busy: d.busy, agents: d.agents.map((a) => ({ kind: a.kind, state: a.state, ...(a.label ? { label: a.label } : {}) })) })), note: SEALED_NOTE, hubUrl: `${hubUrl}/#agents` });
    }
    case "waiting_for_approval": {
      const pcs = hub.waitingCounts();
      return toolResult({ total: pcs.reduce((n, p) => n + p.waiting, 0), pcs: pcs.map((p) => ({ id: p.deviceId, name: p.name, waiting: p.waiting, reportedAt: new Date(p.at).toISOString() })), note: SEALED_NOTE, hubUrl: `${hubUrl}/#dash` });
    }
    case "list_tasks": {
      const { queued, sent } = hub.connectorTasks();
      return toolResult({
        queuedForPcs: queued,
        sentByConnector: sent.map((s) => ({ taskId: s.taskId, pc: s.name, executor: s.executor, sentAt: new Date(s.at).toISOString(), takenByPc: s.taken })),
        note: SEALED_NOTE,
        hubUrl: `${hubUrl}/#tasks`,
      });
    }
    case "send_task": {
      const title = str(args.title, 1000);
      const spec = typeof args.spec === "string" ? args.spec : "";
      const executor = args.executor === "pc-local" ? "pc-local" : args.executor === undefined || args.executor === "pc-antigravity" ? "pc-antigravity" : undefined;
      if (!executor) return toolError("executor must be pc-antigravity or pc-local.");
      const r = await hub.sendConnectorTask({ title, spec, device: str(args.device, 64), executor }, grantId);
      if ("error" in r) return toolError(r.error);
      return toolResult({ taskId: r.taskId, pc: r.name, delivered: r.delivered, waitsForRun: executor === "pc-antigravity", hubUrl: `${hubUrl}/#tasks` });
    }
  }
}

/**
 * Hides secrets and personal paths in the connector's answers (again: the PC already did, with its own user name and
 * home folder): keys, e-mails, home folders (leak-guard), and the hub's own tokens and addresses (diag.ts).
 *
 * @param text - A text field of an answer.
 * @returns The same text, safe to show Claude.
 */
export function connectorScrub(text: string): string {
  return scrubSecrets(redactLeaks(text).text);
}

/**
 * Runs one of the kesher_* tools through the PC (Hub.connectorAsk): the answer is scrubbed, then shaped by `shape`.
 * Refusals (opt-in off, offline, rate limit, a disallowed request) come back as tool errors in words.
 */
async function viaPc(hub: Hub, grantId: string, args: Record<string, unknown>, query: Record<string, unknown>, shape: (a: ConnectorAnswer, pc: string) => { data: Record<string, unknown>; text: string }): Promise<Record<string, unknown>> {
  const r = await hub.connectorAsk(query, grantId, str(args.device, 64));
  if ("error" in r) {
    // A write that went out but got no answer is "sent, not yet confirmed", not a plain failure.
    const sent = r.sent ? sentUnconfirmed(query.op as ConnectorOp, r.error) : null;
    return sent ? { ...toolError(sent.text), structuredContent: { state: sent.state, repeatSafe: sent.repeatSafe } } : toolError(r.error);
  }
  const a = mapConnectorText(r.answer, connectorScrub);
  if (!a.ok) return { ...toolError(a.text ?? "The PC refused."), structuredContent: { pc: r.pc, ok: false, error: a.text ?? "" } };
  const { data, text } = shape(a, r.pc);
  return { content: [{ type: "text", text }], structuredContent: data };
}

/**
 * One JSON-RPC message from Claude to `/mcp` (no batches: removed in MCP 2025-06-18).
 *
 * @param hub - The hub.
 * @param msg - The parsed body.
 * @param hubUrl - The hub page's address.
 * @param grantId - The connection that calls (from its access token).
 * @returns The answer, or undefined for a notification (HTTP 202, no body).
 */
export async function handleRpc(hub: Hub, msg: unknown, hubUrl: string, grantId: string): Promise<RpcAnswer | undefined> {
  if (!msg || typeof msg !== "object" || Array.isArray(msg)) return rpcError(null, -32600, "One JSON-RPC request per POST.");
  const m = msg as { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: unknown };
  const id = typeof m.id === "string" || typeof m.id === "number" ? m.id : null;
  if (m.jsonrpc !== "2.0" || typeof m.method !== "string") return rpcError(id, -32600, "Not a JSON-RPC 2.0 request.");
  // A notification (no id) or a response to us: nothing to answer.
  if (m.id === undefined) return undefined;
  const params = m.params && typeof m.params === "object" && !Array.isArray(m.params) ? (m.params as Record<string, unknown>) : {};
  const ok = (result: unknown): RpcAnswer => ({ jsonrpc: "2.0", id, result });
  switch (m.method) {
    case "initialize": {
      const asked = typeof params.protocolVersion === "string" ? params.protocolVersion : "";
      const protocolVersion = (MCP_VERSIONS as readonly string[]).includes(asked) ? asked : MCP_VERSIONS[0];
      return ok({
        protocolVersion,
        capabilities: { tools: { listChanged: false }, resources: { listChanged: false } },
        serverInfo: { name: "kesher-hub", title: "Kesher Cloud hub", version: "1.0.0" },
        instructions: "The owner's KesherAI hub. list_devices, get_agent_status, waiting_for_approval and list_tasks return metadata only (contents are end-to-end encrypted; share the hubUrl). The kesher_* tools ask the PC itself (tasks, one task, quotas, agents; add, run, queue, assign or stop a task; the approval cards waiting in its chats, and answering them when the user allows it; KesherAI updates: check, install when free or now) and work only while the PC's \"Claude connector may read and run\" setting is on.",
      });
    }
    case "ping":
      return ok({});
    case "tools/list":
      return ok({ tools: MCP_TOOLS });
    case "resources/list":
      return ok({ resources: VIEWS.map((v) => ({ uri: v.uri, name: v.name, description: v.description, mimeType: MCP_APP_MIME })) });
    case "resources/templates/list":
      return ok({ resourceTemplates: [] });
    case "resources/read": {
      const view = VIEWS.find((v) => v.uri === params.uri);
      if (!view) return rpcError(id, -32002, "Resource not found.");
      // No outside loads at all (an empty CSP allow-list), and a border around the view.
      return ok({ contents: [{ uri: view.uri, mimeType: MCP_APP_MIME, text: view.html, _meta: { ui: { csp: { connectDomains: [], resourceDomains: [] }, prefersBorder: true } } }] });
    }
    case "tools/call": {
      const name = params.name;
      const tool = MCP_TOOLS.find((t) => t.name === name);
      if (!tool) return rpcError(id, -32602, "Unknown tool.");
      const args = params.arguments && typeof params.arguments === "object" && !Array.isArray(params.arguments) ? (params.arguments as Record<string, unknown>) : {};
      hub.noteToolCall(tool.name, grantId);
      if (hub.paused) return ok(toolError("The hub is paused (hub page › Settings)."));
      return ok(await callTool(hub, tool.name, args, hubUrl, grantId));
    }
    default:
      return rpcError(id, -32601, "Method not found.");
  }
}

// ---- the Gemini connector: submit-only tools and the research agents' pull, nothing else (docs/GEMINI_MCP.md) ----

/** The arguments of `kesher_batch_claim` (with `plan`) and `kesher_batch_done` (shared gemini-batch-claim.ts checks them again). */
function BATCH_CLAIM_SCHEMA(plan: boolean) {
  return {
    type: "object",
    properties: {
      copy: { type: "string", pattern: BATCH_COPY_ID.source, description: "The copy id the prompt gives (e.g. m4k2x1-1)." },
      ids: { type: "array", items: { type: "string", pattern: "^(design|research|deep|code):[\\w-]{1,64}$" }, minItems: 1, maxItems: BATCH_CLAIM.maxIds, description: "Task keys exactly as the copy lists them (<kind>:<id>)." },
      by: { type: "string", pattern: BATCH_PROVIDER.source, description: "Optional: your provider id when it is not Gemini (the same in claim and done)." },
      ...(plan ? { plan: { type: "string", maxLength: BATCH_CLAIM.planChars, description: "Optional: one short line per task on how you will do it." } } : {}),
    },
    required: ["copy", "ids"],
    additionalProperties: false,
  } as const;
}

/** The most design tasks one `kesher_next_design` call may take (each prompt carries the full rules). */
export const DESIGN_BATCH_MAX = 10;

/**
 * The Gemini connector's tools: send research, send a screen design, and the research agents' pull of their next
 * prompt (only prompt texts the PC chose to share). Its address cannot list, read, run or approve anything else.
 */
export const RESEARCH_TOOLS = [
  {
    name: "kesher_submit_research",
    title: "Send research to KesherAI",
    description:
      "Sends a finished research report to the owner's KesherAI: the title, the whole report in Markdown, its sources and the concrete tasks from it (size S/M/L, the task, how to check it is done), and optionally the \"Language and weight\" part. KesherAI saves it to its research log and adds the tasks to its work list. Call it once, when the research is done. For a batch (kesher_next_research with count), write each research as a separate full report (no merging, no shortening), then call this once with agent and reports: [{research_id, title, report_markdown, sources, tasks}, …] (up to 5); the answer gives each report's result. This connector can only send research; it cannot read or run anything.",
    inputSchema: RESEARCH_INPUT_SCHEMA,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "kesher_submit_design",
    title: "Send a screen design to KesherAI",
    description:
      "Sends one screen design to the owner's KesherAI for review: a title, which screen it is for, new or change, one self-contained HTML page (inline CSS only; scripts, event handlers, frames and external URLs are removed), notes, and optionally more variants. KesherAI renders it to pictures (desktop and phone) and the owner accepts, rejects or asks for changes. Call it once per variant. This connector can only send; it cannot read or run anything.",
    inputSchema: DESIGN_INPUT_SCHEMA,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "kesher_next_research",
    title: "Get the next research prompt from KesherAI",
    description:
      "For a KesherAI research agent (a scheduled chat titled \"KesherAI agent A\" … \"H\"): returns the next research prompt from the owner's KesherAI queue as {id, title, prompt}, reserved for this agent for a few hours, or {idle: true} when nothing waits. Do the research in the prompt fully, then call kesher_submit_research once with its research_id and agent. With count (2 to 5) it returns a batch as {items: [{id, title, prompt}, …]}: write each as a separate full report (no merging, no shortening), then call kesher_submit_research once with agent and reports. Calling again gives the same reserved prompts back. On idle, reply only \"idle\".",
    inputSchema: {
      type: "object",
      properties: {
        agent: { type: "string", description: "This agent's letter, A to H (from the chat's title).", enum: ["A", "B", "C", "D", "E", "F", "G", "H"] },
        count: { type: "integer", description: `Optional: how many research prompts to get at once (1 to ${AGENT_LIMITS.batchMax}, default 1).`, minimum: 1, maximum: AGENT_LIMITS.batchMax },
      },
      required: ["agent"],
      additionalProperties: false,
    },
    // Reads this agent's assignment: the same agent gets the same prompt again until it submits (pullNext), and the
    // reservation is only the queue's bookkeeping. Marked read-only so Gemini's scheduled runs need no tap for it.
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "kesher_next_design",
    title: "Get the next design task from KesherAI",
    description:
      "For a Gemini chat that designs KesherAI's screens: returns the next design task from the owner's KesherAI queue as {id, title, prompt}, reserved for this agent for a few hours, or {idle: true} when nothing waits. The prompt holds the screen, what to change and why, KesherAI's real style (colours, fonts, radii, spacing), its design principles, the phone (390 px) and desktop sizes, RTL Hebrew, the in-chat view, and a link to the current board's picture. Design it fully following those rules, then call kesher_submit_design once per variant with the title exactly as given (it starts \"KesherAI-D#<id>\") and its task_id and agent. With count (2 or 3) it returns a batch as {items: [{id, title, prompt}, …]}. Calling again gives the same reserved tasks back. On idle, reply only \"idle\".",
    inputSchema: {
      type: "object",
      properties: {
        agent: { type: "string", description: "This agent's letter, A to H.", enum: ["A", "B", "C", "D", "E", "F", "G", "H"] },
        count: { type: "integer", description: `Optional: how many design tasks to get at once (1 to ${DESIGN_BATCH_MAX}, default 1).`, minimum: 1, maximum: DESIGN_BATCH_MAX },
      },
      required: ["agent"],
      additionalProperties: false,
    },
    // Like kesher_next_research: the same agent gets the same tasks again until it submits; the lease is only bookkeeping.
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "kesher_next_code",
    title: "Get the next small code task from KesherAI",
    description:
      "For a Gemini chat that does small code tasks for KesherAI: returns the next eligible task from the owner's KesherAI task inbox as {id, title, prompt}, reserved for this agent for a few hours, or {idle: true} when nothing waits. Only low-risk, small tasks (at most 4 files) that touch no secrets, private data, security code, authentication or encryption. The prompt holds the goal, the done-when line, the allowed paths and the CURRENT content of the files it may change, and the rules. Answer with ONE unified diff in git format (nothing else) and send it with kesher_submit_code with this id as task_id. Calling again gives the same reserved task back. On idle, reply only \"idle\".",
    inputSchema: {
      type: "object",
      properties: {
        agent: { type: "string", description: "This agent's letter, A to H (letters E to H are meant for code).", enum: ["A", "B", "C", "D", "E", "F", "G", "H"] },
      },
      required: ["agent"],
      additionalProperties: false,
    },
    // Like kesher_next_design: the same agent gets the same task again until it submits; the lease is only bookkeeping.
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "kesher_submit_code",
    title: "Send a code change to KesherAI",
    description:
      "Sends the diff for a task from kesher_next_code: ONE unified diff in git format (diff --git a/<path> b/<path>, hunks), only the allowed paths, at most the task's number of files, no binary files, no secrets. KesherAI checks it, applies it on its own gem/<task-id>-<slug> branch, runs the task's lint, typecheck and tests, and pushes that branch for the owner's review; it never merges anything. A diff with the wrong shape is refused here with the exact reason (fix it and send again). A diff refused later (it does not apply, a path is outside the task, the checks fail) is offered once more by kesher_next_code with the reason. This connector can only send; it cannot read or run anything else.",
    inputSchema: CODE_INPUT_SCHEMA,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "kesher_batch_claim",
    title: "Claim tasks of a KesherAI copy",
    description:
      "For a \"KesherAI batch\" prompt pasted into this chat: BEFORE answering, claim the tasks you will do fully now (up to the copy's count) with the copy id and their keys (<kind>:<id>) as the prompt lists them, and optionally a short plan. KesherAI answers which keys are accepted (yours: do only these), which another copy already claimed and which are not offered; wait for that answer. Calling again with the same copy changes nothing.",
    inputSchema: BATCH_CLAIM_SCHEMA(true),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "kesher_batch_get",
    title: "Read a KesherAI batch copy",
    description: `For a short "KesherAI batch, copy <id>" prompt: returns the whole copy (its tasks, their rules and how to deliver them) in parts. Call it with the copy id the prompt names and part 1, then the next parts until the answer says it was the last; read everything before you start. Then follow the copy's own steps (kesher_batch_claim first). A copy can be read for ${BATCH_REMOTE.ttlHours} hours, or until its tasks are done.`,
    inputSchema: {
      type: "object",
      properties: {
        copy: { type: "string", pattern: BATCH_COPY_ID.source, description: "The copy id the prompt gives (e.g. m4k2x1-1)." },
        part: { type: "integer", minimum: 1, maximum: BATCH_REMOTE.maxParts, description: "Which part, from 1 (default 1)." },
      },
      required: ["copy"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "kesher_batch_done",
    title: "Say the claimed tasks were delivered",
    description: "After the claimed tasks of a KesherAI batch were delivered (each through its own submit tool), call this with the SAME copy id (and provider, if you gave one) you claimed them with, and their keys. KesherAI answers how many matched, moves them from in progress to done, refuses keys another copy or provider claimed, and says which keys it did not find. Calling again changes nothing.",
    inputSchema: BATCH_CLAIM_SCHEMA(false),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
] as const;

/** The OAuth scope each Gemini connector tool needs (oauth.ts `GEMINI_SCOPES`). */
export const RESEARCH_TOOL_SCOPE: Record<(typeof RESEARCH_TOOLS)[number]["name"], string> = {
  kesher_submit_research: "research:submit",
  kesher_next_research: "research:pull",
  kesher_submit_design: "design:submit",
  // The same scope as submitting: connections made before this tool existed already hold it (no new sign-in).
  kesher_next_design: "design:submit",
  // The code tools ride the same scope too (the owner's setting on the PC decides whether any task is offered).
  kesher_next_code: "design:submit",
  kesher_submit_code: "design:submit",
  // The batch handshake rides it too: a connection that can send designs can claim the copies it is given.
  kesher_batch_claim: "design:submit",
  kesher_batch_done: "design:submit",
  kesher_batch_get: "design:submit",
};

/**
 * One JSON-RPC message on the Gemini connector's address. Only `initialize`, `ping`, `tools/list` (three tools) and
 * `tools/call` of `kesher_submit_research`, `kesher_submit_design` or `kesher_next_research`; every other tool name is "Unknown tool" and every
 * other method "Method not found", so this credential can never reach the hub's other tools.
 *
 * @param hub - The hub.
 * @param msg - The parsed body.
 * @param scopes - What the caller may do (oauth.ts `GEMINI_SCOPES`): the secret address has all three; a Gemini OAuth
 *   connection has its token's. A tool outside them is not listed and is "Unknown tool".
 * @returns The answer, or undefined for a notification.
 */
export async function handleResearchRpc(hub: Hub, msg: unknown, scopes: ReadonlySet<string> = new Set(Object.values(RESEARCH_TOOL_SCOPE))): Promise<RpcAnswer | undefined> {
  if (!msg || typeof msg !== "object" || Array.isArray(msg)) return rpcError(null, -32600, "One JSON-RPC request per POST.");
  const m = msg as { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: unknown };
  const id = typeof m.id === "string" || typeof m.id === "number" ? m.id : null;
  if (m.jsonrpc !== "2.0" || typeof m.method !== "string") return rpcError(id, -32600, "Not a JSON-RPC 2.0 request.");
  if (m.id === undefined) return undefined;
  const params = m.params && typeof m.params === "object" && !Array.isArray(m.params) ? (m.params as Record<string, unknown>) : {};
  const ok = (result: unknown): RpcAnswer => ({ jsonrpc: "2.0", id, result });
  switch (m.method) {
    case "initialize": {
      const asked = typeof params.protocolVersion === "string" ? params.protocolVersion : "";
      return ok({
        protocolVersion: (MCP_VERSIONS as readonly string[]).includes(asked) ? asked : MCP_VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "kesher-research", title: "KesherAI research inbox", version: "1.0.0" },
        instructions: "KesherAI's research, design and code inbox. When a research is done, call kesher_submit_research once with the title, the whole report, the sources and the tasks. For a screen design, call kesher_submit_design once per variant with one self-contained HTML page; a design agent first calls kesher_next_design with its letter and sends the design back with the task_id it got. A code agent calls kesher_next_code with its letter and sends ONE unified diff back with kesher_submit_code and the task_id it got. A research agent calls kesher_next_research with its letter, researches the prompt it gets and submits it with its research_id. For a short \"KesherAI batch, copy <id>\" prompt: read the whole copy with kesher_batch_get (every part) first. For a KesherAI batch copy: first kesher_batch_claim the tasks you will do and wait for its answer, deliver only the accepted ones, then kesher_batch_done. Nothing else is possible here.",
      });
    }
    case "ping":
      return ok({});
    case "tools/list":
      return ok({ tools: RESEARCH_TOOLS.filter((t) => scopes.has(RESEARCH_TOOL_SCOPE[t.name])) });
    case "tools/call": {
      if (!RESEARCH_TOOLS.some((t) => t.name === params.name)) return rpcError(id, -32602, "Unknown tool.");
      if (!scopes.has(RESEARCH_TOOL_SCOPE[params.name as keyof typeof RESEARCH_TOOL_SCOPE])) return rpcError(id, -32602, "Unknown tool.");
      if (hub.paused) return ok(toolError("The hub is paused (hub page › Settings)."));
      if (params.name === "kesher_next_research") {
        const a = (params.arguments ?? {}) as Record<string, unknown>;
        const extra = Object.keys(a).find((k) => k !== "agent" && k !== "count");
        if (extra) return ok(toolError(`Unknown field "${extra.slice(0, 40)}".`));
        const count = batchCount(a.count);
        if (!count) return ok(toolError(`count must be a whole number from 1 to ${AGENT_LIMITS.batchMax}.`));
        const r = await hub.nextResearchBatch(a.agent, "tool", count);
        if ("error" in r) return ok(toolError(r.error));
        if ("idle" in r) return ok(toolResult({ idle: true, text: "idle: nothing waits in KesherAI's research queue. Reply only \"idle\"." }));
        const items = r.items.map((i) => ({ id: i.id, title: i.title, prompt: i.prompt, until: new Date(i.until).toISOString() }));
        // A single pull keeps its old shape (id, title, prompt at the top); a batch (count above 1) lists items.
        if (count === 1) return ok(toolResult({ ...items[0]!, text: `Research "${items[0]!.title}" (research_id ${items[0]!.id}), reserved for you until ${items[0]!.until}. Do it now, then submit it with kesher_submit_research.` }));
        return ok(toolResult({ items, text: `${batchHowTo(items.length, String(a.agent).trim().toUpperCase(), "tool")} Reserved for you until ${items[0]!.until}.` }));
      }
      if (params.name === "kesher_next_design") {
        const a = (params.arguments ?? {}) as Record<string, unknown>;
        const extra = Object.keys(a).find((k) => k !== "agent" && k !== "count");
        if (extra) return ok(toolError(`Unknown field "${extra.slice(0, 40)}".`));
        const count = batchCount(a.count);
        if (!count || count > DESIGN_BATCH_MAX) return ok(toolError(`count must be a whole number from 1 to ${DESIGN_BATCH_MAX}.`));
        const r = await hub.nextDesignBatch(a.agent, "tool", count);
        if ("error" in r) return ok(toolError(r.error));
        if ("idle" in r) return ok(toolResult({ idle: true, text: "idle: nothing waits in KesherAI's design queue. Reply only \"idle\"." }));
        const items = r.items.map((i) => ({ id: i.id, title: i.title, prompt: i.prompt, until: new Date(i.until).toISOString() }));
        const agent = String(a.agent).trim().toUpperCase();
        if (count === 1) return ok(toolResult({ ...items[0]!, text: `Design task "${items[0]!.title}" (task_id ${items[0]!.id}), reserved for you until ${items[0]!.until}. Design it now, then send it with kesher_submit_design (task_id "${items[0]!.id}", agent "${agent}").` }));
        return ok(toolResult({ items, text: `${designBatchHowTo(items.length, agent, "tool")} Reserved for you until ${items[0]!.until}.` }));
      }
      if (params.name === "kesher_next_code") {
        const a = (params.arguments ?? {}) as Record<string, unknown>;
        const extra = Object.keys(a).find((k) => k !== "agent");
        if (extra) return ok(toolError(`Unknown field "${extra.slice(0, 40)}".`));
        const r = await hub.nextCode(a.agent);
        if ("error" in r) return ok(toolError(r.error));
        if ("idle" in r) return ok(toolResult({ idle: true, text: "idle: no small code task waits in KesherAI. Reply only \"idle\"." }));
        const item = r.items[0]!;
        const until = new Date(item.until).toISOString();
        const agent = String(a.agent).trim().toUpperCase();
        return ok(toolResult({ id: item.id, title: item.title, prompt: item.prompt, until, text: `Code task "${item.title}" (task_id ${item.id}), reserved for you until ${until}. Write ONE unified diff in git format, then send it with kesher_submit_code (task_id "${item.id}", agent "${agent}").` }));
      }
      if (params.name === "kesher_batch_get") {
        const a = (params.arguments ?? {}) as Record<string, unknown>;
        if ("link" in a) return ok(toolError('Unknown field "link".'));
        const g = parseBatchGet(a);
        if (!g.ok) return ok(toolError(g.error));
        const r = await hub.geminiBatchAsk("batch-get", g.value);
        if ("error" in r) return ok(toolError(r.error));
        return ok(toolResult({ ok: true, part: r.part, parts: r.parts, text: `${r.text}\n\n${r.doc ?? ""}` }));
      }
      if (params.name === "kesher_batch_claim" || params.name === "kesher_batch_done") {
        const claim = params.name === "kesher_batch_claim";
        const a = { ...((params.arguments ?? {}) as Record<string, unknown>) };
        if (!claim && "plan" in a) return ok(toolError('Unknown field "plan".'));
        const c = parseBatchClaim(a);
        if (!c.ok) return ok(toolError(c.error));
        const r = await hub.geminiBatchAsk(claim ? "batch-claim" : "batch-done", c.value);
        if ("error" in r) return ok(toolError(r.error));
        return ok(toolResult({ ok: true, pc: r.pc, text: r.text }));
      }
      if (params.name === "kesher_submit_code") {
        const c = parseCodeSubmission(params.arguments ?? {});
        if (!c.ok) return ok(toolError(c.error));
        const r = await hub.submitCode(c.value);
        if ("error" in r) return ok(toolError(r.error));
        const text = r.duplicate
          ? `Already received: this diff for "${c.value.taskId}" reached KesherAI before; nothing was sent again.`
          : `Sent to KesherAI on "${r.pc}" (${r.delivered ? "delivered now" : "it is off; delivered when it is on, within 7 days"}): the diff for "${c.value.taskId}". KesherAI now checks it and applies it on its own branch; if it refuses the diff, kesher_next_code offers the task once more with the reason.`;
        return ok(toolResult({ ok: true, duplicate: r.duplicate, delivered: r.delivered, pc: r.pc, text }));
      }
      if (params.name === "kesher_submit_design") {
        const d = parseDesignSubmission(params.arguments ?? {});
        if (!d.ok) return ok(toolError(d.error));
        const r = await hub.submitDesign(d.value);
        if ("error" in r) return ok(toolError(r.error));
        const removed = removedWords(d.removed);
        const pages = 1 + (d.value.variants?.length ?? 0);
        const text = r.duplicate
          ? `Already received: "${d.value.title}" reached KesherAI before; nothing was sent again.`
          : `Sent to KesherAI on "${r.pc}" (${r.delivered ? "delivered now" : "it is off; delivered when it is on, within 7 days"}): "${d.value.title}", ${pages} page${pages === 1 ? "" : "s"} for review.${removed ? ` Removed (not allowed): ${removed}.` : ""}`;
        return ok(toolResult({ ok: true, duplicate: r.duplicate, delivered: r.delivered, pc: r.pc, text }));
      }
      const checked = parseResearchCall(params.arguments ?? {});
      if (!checked.ok) return ok(toolError(checked.error));
      if ("single" in checked) {
        const r = await hub.submitResearch(checked.single);
        if ("error" in r) return ok(toolError(r.error));
        return ok(toolResult({ ok: true, duplicate: r.duplicate, delivered: r.delivered, pc: r.pc, text: sentText(checked.single, r) }));
      }
      // A batch: each report goes its own way (its own sealed parts, lease and dedupe), one answer for all.
      const results: Array<Record<string, unknown>> = [];
      for (const [i, e] of checked.batch.entries()) {
        const base = { index: i, ...(e.ok ? { title: e.value.title, ...(e.value.research_id ? { research_id: e.value.research_id } : {}) } : { ...(e.title ? { title: e.title } : {}), ...(e.research_id ? { research_id: e.research_id } : {}) }) };
        if (!e.ok) {
          results.push({ ...base, ok: false, error: e.error, text: `${i + 1}. Not sent: ${e.error}` });
          continue;
        }
        const r = await hub.submitResearch(e.value);
        if ("error" in r) results.push({ ...base, ok: false, error: r.error, text: `${i + 1}. Not sent: "${e.value.title}": ${r.error}` });
        else results.push({ ...base, ok: true, duplicate: r.duplicate, delivered: r.delivered, pc: r.pc, text: `${i + 1}. ${sentText(e.value, r)}` });
      }
      const sent = results.filter((x) => x.ok).length;
      const text = [`${sent} of ${results.length} report${results.length === 1 ? "" : "s"} accepted.${sent < results.length ? " Fix the ones not sent and send only them again." : ""}`, ...results.map((x) => x.text as string)].join("\n");
      // Every report failed: an error, so the model fixes and calls again; otherwise the per-report results.
      // The words first (the model reads them), the per-report results as structured content.
      if (!sent) return ok({ ...toolError(text), structuredContent: { ok: false, results } });
      return ok({ content: [{ type: "text", text }], structuredContent: { ok: sent === results.length, results, text } });
    }
    default:
      return rpcError(id, -32601, "Method not found.");
  }
}
