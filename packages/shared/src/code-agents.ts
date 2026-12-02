/**
 * Code agents (docs/GEMINI_MCP.md, "Code"): the third queue of the Gemini connector, next to research and designs. A Gemini
 * chat agent takes ONE small, low-risk code task with `kesher_next_code` (the task, the current content of the files it
 * may touch, the output rule) and answers with ONE unified diff through `kesher_submit_code`. KesherAI on the PC then
 * validates the diff, applies it on a `gem/<task-id>-<slug>` branch, runs the task's checks and pushes that branch; it never
 * merges and never touches `main` or the release branch.
 *
 * Same machinery as design-agents.ts: the PC publishes the queue in its outbox (`codes` and `codeEnding`), the hub leases
 * each task to the agent that took it (3 hours by default) and tells the PC about every lease change (`queue: "code"`).
 * The hub itself only checks the diff's shape ({@link checkCodeDiff}); the checks that need the repository (paths, a clean
 * `git apply`, the privacy scan, lint, typecheck, tests) run on the PC.
 *
 * Pure and runtime-neutral: the hub (a Cloudflare Worker) and the PC (Node) share it.
 */
import { AGENT_LIMITS, pullBatch, type AgentHubState, type AgentLease, type AgentPromptItem, type LeaseEvent, type PullItem } from "./research-agents.js";
import { packJson } from "./research-submit.js";

/** Limits of the code queue and of a submitted diff. */
export const CODE_LIMITS = {
  /** The most bytes of a diff one submission may carry. */
  diffChars: 60_000,
  /** The most files a chat task may change (and the task's own `maxFiles` must not be above it). */
  maxFiles: 4,
  /** A file's content longer than this is not shown (the task is then not offered: the agent could not see what it changes). */
  fileChars: 16_000,
  /** The content of all the files a task shows, together. */
  filesChars: 36_000,
  /** One code task's own prompt (task text, files, how to answer). */
  promptChars: 40_000,
  /** Code tasks one outbox may hold. */
  outboxItems: 3,
  /** The most characters of a rejection reason shown to the agent. */
  reasonChars: 600,
} as const;

/** The prefix of every code task's title: `KesherAI-C#<id> <task title>`. */
export const CODE_TITLE_PREFIX = "KesherAI-C#";

/** The suffix of the id of a task offered again after its first diff was rejected (`<id>-r2`): the last try. */
export const CODE_RETRY_SUFFIX = "-r2";

/** @returns The title a code task carries (`KesherAI-C#<id> <title>`, at most {@link AGENT_LIMITS.titleChars} characters). */
export function codeTitle(id: string, title: string): string {
  return `${CODE_TITLE_PREFIX}${id} ${title.replace(/\s+/g, " ").trim()}`.slice(0, AGENT_LIMITS.titleChars);
}

/**
 * The task id a retry item belongs to.
 *
 * @param id - An item id (`<task>` or `<task>-r2`).
 * @returns The task's own id.
 */
export function codeTaskId(id: string): string {
  return id.endsWith(CODE_RETRY_SUFFIX) ? id.slice(0, -CODE_RETRY_SUFFIX.length) : id;
}

// ---- the diff ----

/** One file a diff changes. */
export interface CodeDiffFile {
  /** The path after the change (the one before, for a deletion). */
  path: string;
  status: "modify" | "add" | "delete";
  /** The lines the change adds (without the leading "+"). */
  added: string[];
}

/** A checked diff: its files and its size. */
export type CheckedDiff = { ok: true; diff: string; files: CodeDiffFile[] } | { ok: false; error: string };

/** A path inside the repository that is safe to name in a diff: plain characters, no `..`, not absolute, not `.git`. */
const SAFE_PATH = /^[\w@+.][\w@+./-]{0,199}$/;

/**
 * Whether a repository path is safe to appear in a diff (no `..`, no absolute path, no `.git`, plain characters).
 *
 * @param p - The path as written in the diff (`/`).
 */
export function safeDiffPath(p: string): boolean {
  return SAFE_PATH.test(p) && !p.split("/").some((s) => s === ".." || s === "." || s === "" || s.toLowerCase() === ".git");
}

/** What a model may wrap its diff in: a Markdown code fence is taken off. */
function unfence(text: string): string {
  const m = /^\s*```[\w-]*\r?\n([\s\S]*?)\r?\n```\s*$/.exec(text);
  return m ? m[1]! : text;
}

/**
 * Checks the shape of a diff, with no repository: size, git format, at most `maxFiles` files, safe paths, no binary
 * patch, no rename or copy, no symlink or executable file, no file mode games. The PC checks the rest (the task's allowed
 * paths, a clean `git apply`, the privacy scan).
 *
 * @param raw - The diff as the agent sent it (a Markdown fence around it is taken off).
 * @param maxFiles - The most files it may change (default {@link CODE_LIMITS.maxFiles}).
 * @returns The diff (normalized: LF line ends, one final newline), its files and the lines each adds, or the reason in words.
 */
export function checkCodeDiff(raw: unknown, maxFiles: number = CODE_LIMITS.maxFiles): CheckedDiff {
  if (typeof raw !== "string" || !raw.trim()) return { ok: false, error: "The diff is empty. Send one unified diff in git format (as `git diff` prints it)." };
  const text = unfence(raw).replace(/\r\n/g, "\n").replace(/^\s*\n/, "");
  const diff = text.endsWith("\n") ? text : `${text}\n`;
  if (diff.length > CODE_LIMITS.diffChars) return { ok: false, error: `The diff is ${diff.length} characters; the most is ${CODE_LIMITS.diffChars}. Change less, or only what the goal needs.` };
  if (!diff.startsWith("diff --git ")) return { ok: false, error: 'The diff must start with a "diff --git a/<path> b/<path>" line (git format); send the diff only, with no words before it.' };
  if (/^(GIT binary patch|Binary files .* differ)$/m.test(diff)) return { ok: false, error: "A binary file in the diff is not accepted; send text changes only." };
  const files: CodeDiffFile[] = [];
  let cur: CodeDiffFile | undefined;
  let inHunk = false;
  const fail = (error: string): CheckedDiff => ({ ok: false, error });
  for (const line of diff.split("\n")) {
    if (line.startsWith("diff --git ")) {
      if (cur) files.push({ path: cur.path, status: cur.status, added: cur.added });
      const m = /^diff --git a\/(\S+) b\/(\S+)$/.exec(line);
      if (!m) return fail(`This header is not accepted (paths with spaces or quotes): ${line.slice(0, 120)}`);
      if (m[1] !== m[2]) return fail(`A rename or copy (${m[1]} to ${m[2]}) is not accepted; change files in place, or delete and add them.`);
      if (!safeDiffPath(m[2]!)) return fail(`The path "${m[2]!.slice(0, 120)}" is not accepted (a plain path inside the repository only).`);
      cur = { path: m[2]!, status: "modify", added: [] };
      inHunk = false;
      continue;
    }
    if (!cur) continue;
    if (!inHunk) {
      if (line.startsWith("@@")) {
        inHunk = true;
        continue;
      }
      if (/^(rename|copy|similarity|dissimilarity) /.test(line)) return fail(`A rename or copy in ${cur.path} is not accepted.`);
      if (line.startsWith("new file mode ")) {
        if (line !== "new file mode 100644") return fail(`The new file ${cur.path} must be a plain file (mode 100644), not "${line.slice(14, 40)}".`);
        cur.status = "add";
      } else if (line.startsWith("deleted file mode ")) cur.status = "delete";
      else if (/^(old|new) mode /.test(line)) return fail(`A file mode change in ${cur.path} is not accepted.`);
      continue;
    }
    if (line.startsWith("+")) cur.added.push(line.slice(1));
  }
  if (cur) files.push({ path: cur.path, status: cur.status, added: cur.added });
  if (!files.length) return fail("The diff changes no file.");
  if (files.length > maxFiles) return fail(`The diff changes ${files.length} files; this task allows at most ${maxFiles}.`);
  const seen = new Set<string>();
  for (const f of files) {
    if (seen.has(f.path)) return fail(`The file ${f.path} appears twice in the diff; send one section per file.`);
    seen.add(f.path);
  }
  return { ok: true, diff, files };
}

/**
 * Cuts a rejection reason to what the agent is shown (one line of words, no paths of this computer: the callers only
 * pass the reasons built from the diff's own paths and finding kinds).
 *
 * @param reason - The reason.
 */
export function codeReason(reason: string): string {
  return reason.replace(/\s+/g, " ").trim().slice(0, CODE_LIMITS.reasonChars);
}

// ---- the submission ----

/** The input schema of `kesher_submit_code`. */
export const CODE_INPUT_SCHEMA = {
  type: "object",
  properties: {
    task_id: { type: "string", description: "The task's id exactly as kesher_next_code gave it.", pattern: "^[\\w-]{1,64}$" },
    agent: { type: "string", description: "This agent's letter, A to H.", enum: ["A", "B", "C", "D", "E", "F", "G", "H"] },
    diff: { type: "string", description: `ONE unified diff in git format (diff --git a/<path> b/<path>, then hunks), at most ${CODE_LIMITS.diffChars} characters, no binary files, no secrets.`, maxLength: CODE_LIMITS.diffChars },
  },
  required: ["task_id", "diff"],
  additionalProperties: false,
} as const;


/** A diff an agent sent with `kesher_submit_code`, checked for shape. */
export interface CodeSubmission {
  /** The item's id (the task's id, or `<id>-r2` on the last try). */
  taskId: string;
  /** The agent's letter. */
  agent?: string;
  /** The normalized diff. */
  diff: string;
}

/**
 * Checks a `kesher_submit_code` call's arguments.
 *
 * @param args - `{task_id, diff, agent?}`.
 * @returns The submission, or an error in words (the agent may fix and send again).
 */
export function parseCodeSubmission(args: unknown): { ok: true; value: CodeSubmission } | { ok: false; error: string } {
  if (!args || typeof args !== "object" || Array.isArray(args)) return { ok: false, error: "Send an object with task_id and diff." };
  const a = args as Record<string, unknown>;
  const extra = Object.keys(a).find((k) => k !== "task_id" && k !== "diff" && k !== "agent");
  if (extra) return { ok: false, error: `Unknown field "${extra.slice(0, 40)}".` };
  if (typeof a.task_id !== "string" || !/^[\w-]{1,64}$/.test(a.task_id.trim())) return { ok: false, error: "task_id must be the id kesher_next_code gave (letters, digits, dashes)." };
  const agent = typeof a.agent === "string" && /^[A-Ha-h]$/.test(a.agent.trim()) ? a.agent.trim().toUpperCase() : undefined;
  if (a.agent !== undefined && !agent) return { ok: false, error: "agent must be one letter, A to H." };
  const d = checkCodeDiff(a.diff);
  if (!d.ok) return { ok: false, error: d.error };
  return { ok: true, value: { taskId: a.task_id.trim(), ...(agent ? { agent } : {}), diff: d.diff } };
}

/** The key a code submission is deduplicated by: SHA-256 of "code", the task id and the diff. */
export async function codeKey(c: Pick<CodeSubmission, "taskId" | "diff">): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`code\n${c.taskId}\n${c.diff}`)));
  return Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Packs a checked code submission for sealing, marked as code so the PC tells it from research and designs.
 *
 * @param c - The checked submission.
 * @returns The parts, or undefined when it would take more than the envelope limit allows.
 */
export async function packCode(c: CodeSubmission): Promise<string[] | undefined> {
  return packJson({ kind: "code", code: c });
}

/**
 * Checks a code submission again on the PC (the packed JSON came through the hub).
 *
 * @param x - The `code` value of the unpacked JSON.
 * @returns The submission, or undefined when it is not one.
 */
export function parsePackedCode(x: unknown): CodeSubmission | undefined {
  if (!x || typeof x !== "object" || Array.isArray(x)) return undefined;
  const o = x as Record<string, unknown>;
  const r = parseCodeSubmission({ task_id: o.taskId, diff: o.diff, ...(typeof o.agent === "string" ? { agent: o.agent } : {}) });
  return r.ok ? r.value : undefined;
}

// ---- the prompts ----

/**
 * The rules shared by every code prompt: how to answer and what is refused.
 *
 * @returns The text, sent once as the "ending" of the code outbox.
 */
export function codeRules(): string {
  return [
    "KesherAI code rules (a small, low-risk change; follow them exactly):",
    `- Answer with ONE unified diff in git format (what \`git diff\` prints: "diff --git a/<path> b/<path>", "--- a/<path>", "+++ b/<path>", "@@" hunks with 3 lines of context) and nothing else: no explanation, no Markdown around it.`,
    `- Change only the allowed paths above, at most the number of files named in the task (never more than ${CODE_LIMITS.maxFiles}). A new file is "new file mode 100644" with "--- /dev/null".`,
    "- The files shown are the current ones on main: the diff must apply to exactly that text (keep every context line as shown, with its spaces and tabs).",
    "- No binary files, no renames, no deleting files you were not told to change, no executable or symlink files.",
    "- Never write secrets, keys, tokens, e-mail addresses or personal paths (a user folder of any computer); no new dependencies; do not change package versions.",
    "- Match the code around the change: its indentation, quotes and naming. Every public function gets a TSDoc comment. Text a user sees is Hebrew and English (L(he, en)), and works on a 390 px phone.",
    "- Keep it small: only what the goal and the done-when line need. Do not reformat or rename anything else.",
  ].join("\n");
}

/**
 * What a code agent gets through the connector tool: the task, the rules and how to send it back.
 *
 * @param item - The outbox item.
 * @param ending - The shared rules.
 * @param agent - The agent's letter.
 */
export function codeAgentPrompt(item: AgentPromptItem, ending: string, agent: string): string {
  return [
    item.prompt,
    ending,
    `When the diff is ready, call the KesherAI connector tool kesher_submit_code once with task_id "${item.id}", agent "${agent}" and diff (the whole diff text). If it answers with a reason, fix exactly that and call it once more (the shape of the diff is checked at once; the rest is checked by KesherAI afterwards, and a task whose diff is refused then is offered once more by kesher_next_code with the reason). Then stop.`,
  ].filter(Boolean).join("\n\n");
}

/**
 * The prompt of a Gemini chat that does small code tasks for KesherAI (pasted in a chat with the connector on; letters E to H are free for it).
 *
 * @param agent - The agent's letter (default "E").
 */
export function manualCodePrompt(agent = "E"): string {
  return [
    `Take a small code task from KesherAI and do it.`,
    `Call the KesherAI connector tool kesher_next_code with agent "${agent}".`,
    `Write what it asks as ONE unified diff in git format, following its rules exactly, and send it with kesher_submit_code with its task_id and agent "${agent}". If it answers with a reason, fix exactly that and send once more.`,
    `If it returns idle, reply only "idle".`,
  ].join(" ");
}

/**
 * The scheduled action of one code agent (a daily Gemini chat that does one small task and stops).
 *
 * @param agent - The agent's letter (default "E").
 */
export function scheduleCodePrompt(agent = "E"): string {
  return [
    `Schedule this task: run it every day. Title each chat exactly: KesherAI code ${agent}.`,
    `Call the KesherAI connector tool kesher_next_code with agent "${agent}". If it returns a task, write the change as ONE unified diff in git format, following its rules exactly, and send it with kesher_submit_code (task_id and agent "${agent}"); if it answers with a reason, fix exactly that and send once more.`,
    `If it returns idle, reply only "idle".`,
  ].join(" ");
}

// ---- leases (the hub's state) ----

/**
 * `kesher_next_code`: one code task of the outbox, leased to the agent as design tasks are (the same agent gets its held
 * task again; an expired lease returns the task). Leases and done ids are the state's `codeLeases` / `codeDone`, so a
 * research or design pull never lets one go. Events carry `queue: "code"`.
 *
 * @param s - The hub's agent state.
 * @param agent - The checked agent letter.
 * @param now - Now (ms).
 * @returns The new state, the item (empty when nothing waits) and the events for the PC.
 */
export function pullCodes(s: AgentHubState, agent: string, now: number): { state: AgentHubState; items: PullItem[]; events: LeaseEvent[] } {
  const ob = s.outbox;
  const view: AgentHubState = { ...(ob ? { outbox: { ...ob, items: ob.codes ?? [], ending: ob.codeEnding ?? "" } } : {}), leases: s.codeLeases ?? {}, done: s.codeDone ?? [] };
  const r = pullBatch(view, agent, now, 1, "tool", (i, ending) => codeAgentPrompt(i, ending, agent));
  return { state: { ...s, codeLeases: r.state.leases, codeDone: r.state.done }, items: r.items, events: r.events.map((e) => ({ ...e, queue: "code" as const })) };
}

/**
 * A diff that passed the hub's shape check: closes the lease (the task is the PC's now) and marks it done.
 *
 * @param s - The hub's agent state.
 * @param id - The item id.
 * @param agent - The checked agent letter, if the call named one.
 * @param now - Now (ms).
 * @returns The new state and the `done` event, or an error in words.
 */
export function closeCodeLease(s: AgentHubState, id: string, agent: string | undefined, now: number): { state: AgentHubState; events: LeaseEvent[] } | { error: string } {
  const l: AgentLease | undefined = s.codeLeases?.[id];
  if (!l || l.until <= now) return { error: `task_id "${id}" is not leased to you (it ran out, or it was never given); call kesher_next_code again.` };
  if (agent && l.agent !== agent) return { error: `task_id "${id}" is leased to agent ${l.agent}, not ${agent}.` };
  const codeLeases = { ...(s.codeLeases ?? {}) };
  delete codeLeases[id];
  const codeDone = [...(s.codeDone ?? []).filter((d) => d !== id), id].slice(-AGENT_LIMITS.doneKept);
  return { state: { ...s, codeLeases, codeDone }, events: [{ event: "done", queue: "code", agent: l.agent, id, at: now, title: l.title }] };
}
