/**
 * Research agents (docs/GEMINI_MCP.md, "Research agents"; Roee, 30.11): up to 8 recurring Gemini scheduled chats
 * ("KesherAI agent A" … "H") each call the Gemini connector's `kesher_next_research({agent})`, research the prompt they
 * get, send it back with `kesher_submit_research` (with its `research_id`) and stop. KesherAI keeps the queue.
 *
 * The hub cannot read the PC's queue (everything between them is sealed end to end), so the PC publishes a small
 * **outbox**: the next prompts it chose to share (at most {@link AGENT_LIMITS.outboxItems}, privacy-scanned, sealed to the
 * hub's own key). The hub hands them out one per call and **leases** each to the agent that took it for a few hours
 * (default 3); an expired lease returns the prompt to the queue. Every lease change goes back to the PC as a sealed
 * `research_lease` event, so the Research tab shows who works on what.
 *
 * Pure and runtime-neutral: the hub (a Cloudflare Worker) and the PC (Node) share it.
 */

/** Limits of the agents, the outbox and the pull tool. */
export const AGENT_LIMITS = {
  /** Agent slots: at least 1, at most 8 (letters A–H). */
  agentsMin: 1,
  agentsMax: 8,
  agentsDefault: 4,
  /** Prompts one outbox may hold. */
  outboxItems: 10,
  /** One prompt's own text (the common ending is sent once, in `ending`). */
  promptChars: 6000,
  /** The common ending (the output rule) shared by every prompt. */
  endingChars: 4000,
  titleChars: 200,
  /** How long a pulled prompt stays with its agent. */
  leaseHoursDefault: 3,
  leaseHoursMax: 24,
  /** `kesher_next_research` calls an hour (all agents together). */
  pullsPerHour: 30,
  /** The hub remembers this many finished research ids (so a stale outbox never hands one out again). */
  doneKept: 100,
  /** The most bytes an unpacked outbox may have (a gzip bomb stops here). */
  outboxBytes: 320_000,
  /** Research ids one outbox may report as done by the PC's reader (a report read from an agent's chat). */
  outboxDone: 20,
  /** A design task's own prompt (design-agents.ts; the shared rules go in `designEnding`). */
  designPromptChars: 8000,
  /** The design rules shared by every design prompt (KesherAI's style tokens, principles, sizes, how to send). */
  designEndingChars: 24_000,
  /** A code task's own prompt: the task, its allowed paths and the current files (code-agents.ts; the rules go in `codeEnding`). */
  codePromptChars: 40_000,
  /** The rules shared by every code prompt. */
  codeEndingChars: 4000,
  /** A batch pull (`count`, `?n=`): at most this many prompts in one call (Roee, 30.11: fewer approvals and pastes). */
  batchMax: 5,
  /** The batch size the Research tab's batch prompts ask for. */
  batchDefault: 3,
} as const;

/** Code tasks one outbox may hold (code-agents.ts `CODE_LIMITS.outboxItems`; repeated here to keep this file free of that import). */
const CODE_OUTBOX_ITEMS = 3;
const LETTERS = "ABCDEFGH";
const ID = /^[\w-]{1,64}$/;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;

/**
 * The agent letters in use.
 *
 * @param count - How many agents (clamped to 1–8).
 * @returns "A", "B", … in order.
 */
export function agentLetters(count: number): string[] {
  return LETTERS.slice(0, clampAgents(count)).split("");
}

/** @returns `n` as a whole number of agents between 1 and 8 (the default for anything else). */
export function clampAgents(n: unknown): number {
  return typeof n === "number" && Number.isFinite(n) ? Math.min(AGENT_LIMITS.agentsMax, Math.max(AGENT_LIMITS.agentsMin, Math.round(n))) : AGENT_LIMITS.agentsDefault;
}

/** @returns `n` as lease hours between 1 and 24 (the default for anything else). */
export function clampLeaseHours(n: unknown): number {
  return typeof n === "number" && Number.isFinite(n) ? Math.min(AGENT_LIMITS.leaseHoursMax, Math.max(1, Math.round(n))) : AGENT_LIMITS.leaseHoursDefault;
}

/**
 * Whether `x` names one of the agents in use ("a" counts as "A").
 *
 * @param x - The `agent` argument.
 * @param count - How many agents are in use.
 * @returns The letter, or undefined.
 */
export function agentOf(x: unknown, count: number): string | undefined {
  if (typeof x !== "string") return undefined;
  const a = x.trim().toUpperCase();
  return a.length === 1 && agentLetters(count).includes(a) ? a : undefined;
}

/** One prompt the PC shares with the hub. `id` is the research tab's prompt id (as text). */
export interface AgentPromptItem {
  id: string;
  /** The title the report must carry ("KesherAI#12 …"), so the PC ties it to its prompt. */
  title: string;
  /** The prompt's own text, without the common ending. */
  prompt: string;
}

/** The PC's outbox: what the hub may hand out, and how. A new one replaces the last. */
export interface ResearchOutbox {
  /** Changes with every new outbox. */
  rev: string;
  at: number;
  /** Agent slots in use (1–8). */
  agents: number;
  leaseHours: number;
  /** The common ending (output rule), added after every prompt. */
  ending: string;
  /** In queue order; empty when the queue is paused or empty. */
  items: AgentPromptItem[];
  /**
   * Research ids the PC saved from an agent's chat (the no-tools pull, read by the Gemini reader): the hub closes their
   * leases and marks them done, as `kesher_submit_research` with a `research_id` does. Newest last.
   */
  done?: string[];
  /**
   * The design queue (design-agents.ts; `kesher_next_design` and `/g/<secret>/<agent>/design`): the next design tasks, in
   * category order, with their own leases on the hub. The ids are the tasks' (`KesherAI-D#<id>`).
   */
  designs?: AgentPromptItem[];
  /** The rules shared by every design prompt, added after each prompt. */
  designEnding?: string;
  /** Design ids the PC saved from an agent's chat (a design read from it): the hub closes their leases. */
  designDone?: string[];
  /**
   * The code queue (code-agents.ts; `kesher_next_code`): the next small low-risk code tasks, each prompt holding the task,
   * the allowed paths and the current content of the files it may touch. Own leases on the hub.
   */
  codes?: AgentPromptItem[];
  /** The rules shared by every code prompt (how to answer with one diff), added after each prompt. */
  codeEnding?: string;
}

const text = (v: unknown, max: number): string => (typeof v === "string" ? v.replace(CONTROL, " ").trim().slice(0, max) : "");

/**
 * Checks an outbox (the hub runs it on what the PC sealed; the PC on what it builds).
 *
 * @param x - The unpacked JSON.
 * @returns The outbox (items cut to the limits, broken or repeated items dropped), or undefined when it is not one.
 */
export function parseOutbox(x: unknown): ResearchOutbox | undefined {
  if (!x || typeof x !== "object" || Array.isArray(x)) return undefined;
  const o = x as Record<string, unknown>;
  if (typeof o.rev !== "string" || !ID.test(o.rev) || !Array.isArray(o.items)) return undefined;
  const seen = new Set<string>();
  const items: AgentPromptItem[] = [];
  for (const i of o.items.slice(0, AGENT_LIMITS.outboxItems)) {
    if (!i || typeof i !== "object") continue;
    const r = i as Record<string, unknown>;
    const id = typeof r.id === "string" && ID.test(r.id) ? r.id : undefined;
    const title = text(r.title, AGENT_LIMITS.titleChars);
    const prompt = text(r.prompt, AGENT_LIMITS.promptChars);
    if (!id || !title || !prompt || seen.has(id)) continue;
    seen.add(id);
    items.push({ id, title, prompt });
  }
  const ids = (v: unknown): string[] => (Array.isArray(v) ? [...new Set(v.filter((d): d is string => typeof d === "string" && ID.test(d)))].slice(-AGENT_LIMITS.outboxDone) : []);
  const done = ids(o.done);
  const designDone = ids(o.designDone);
  const designs: AgentPromptItem[] = [];
  if (Array.isArray(o.designs)) {
    const seenDesign = new Set<string>();
    for (const i of o.designs.slice(0, AGENT_LIMITS.outboxItems)) {
      if (!i || typeof i !== "object") continue;
      const r = i as Record<string, unknown>;
      const id = typeof r.id === "string" && ID.test(r.id) ? r.id : undefined;
      const title = text(r.title, AGENT_LIMITS.titleChars);
      const prompt = text(r.prompt, AGENT_LIMITS.designPromptChars);
      if (!id || !title || !prompt || seenDesign.has(id)) continue;
      seenDesign.add(id);
      designs.push({ id, title, prompt });
    }
  }
  const designEnding = text(o.designEnding, AGENT_LIMITS.designEndingChars);
  const codes: AgentPromptItem[] = [];
  if (Array.isArray(o.codes)) {
    const seenCode = new Set<string>();
    for (const i of o.codes.slice(0, CODE_OUTBOX_ITEMS)) {
      if (!i || typeof i !== "object") continue;
      const r = i as Record<string, unknown>;
      const id = typeof r.id === "string" && ID.test(r.id) ? r.id : undefined;
      const title = text(r.title, AGENT_LIMITS.titleChars);
      // A code prompt keeps its line breaks and indentation (the files it shows); only control characters go.
      const prompt = typeof r.prompt === "string" ? r.prompt.replace(CONTROL, " ").slice(0, AGENT_LIMITS.codePromptChars) : "";
      if (!id || !title || !prompt.trim() || seenCode.has(id)) continue;
      seenCode.add(id);
      codes.push({ id, title, prompt });
    }
  }
  const codeEnding = text(o.codeEnding, AGENT_LIMITS.codeEndingChars);
  return { rev: o.rev, at: typeof o.at === "number" && Number.isFinite(o.at) ? o.at : 0, agents: clampAgents(o.agents), leaseHours: clampLeaseHours(o.leaseHours), ending: text(o.ending, AGENT_LIMITS.endingChars), items, ...(done.length ? { done } : {}), ...(designs.length ? { designs } : {}), ...(designEnding ? { designEnding } : {}), ...(designDone.length ? { designDone } : {}), ...(codes.length ? { codes } : {}), ...(codeEnding ? { codeEnding } : {}) };
}

/** One prompt held by one agent until `until` (ms). */
export interface AgentLease {
  agent: string;
  title: string;
  at: number;
  until: number;
}

/** What the hub keeps for the agents (no secret: prompts the PC chose to share, lease times and ids). */
export interface AgentHubState {
  outbox?: ResearchOutbox;
  /** By research id. */
  leases: Record<string, AgentLease>;
  /** Research ids already submitted, newest last. */
  done: string[];
  /** The design queue's leases, by design id (design-agents.ts); kept apart so a research pull never lets one go. */
  designLeases?: Record<string, AgentLease>;
  /** Design ids already submitted, newest last. */
  designDone?: string[];
  /** The code queue's leases, by item id (code-agents.ts). */
  codeLeases?: Record<string, AgentLease>;
  /** Code item ids already submitted, newest last. */
  codeDone?: string[];
}

/** One lease change, sealed back to the PC. */
export interface LeaseEvent {
  event: "leased" | "expired" | "done" | "idle";
  agent: string;
  at: number;
  id?: string;
  title?: string;
  until?: number;
  /** "design" or "code" for those queues' events (absent: research); the PC keeps them apart. */
  queue?: "design" | "code";
}

/** One prompt handed to an agent, leased to it until `until` (ms). */
export interface PullItem {
  id: string;
  title: string;
  prompt: string;
  until: number;
}

/** What `kesher_next_research` answers for one prompt. */
export type PullAnswer = PullItem | { idle: true };

/**
 * The batch size of a pull: a whole number from 1 to {@link AGENT_LIMITS.batchMax}.
 *
 * @param x - The `count` argument or the `n` of `?n=` (undefined means 1).
 * @returns The count, or undefined when `x` is not one.
 */
export function batchCount(x: unknown): number | undefined {
  if (x === undefined || x === null || x === "") return 1;
  const n = typeof x === "string" && /^\d{1,2}$/.test(x.trim()) ? Number(x.trim()) : x;
  return typeof n === "number" && Number.isInteger(n) && n >= 1 && n <= AGENT_LIMITS.batchMax ? n : undefined;
}

/**
 * The prompt an agent gets: the prompt, the common ending and how to send it back.
 *
 * @param item - The outbox item.
 * @param ending - The common ending.
 * @param agent - The agent's letter.
 */
export function agentPrompt(item: AgentPromptItem, ending: string, agent: string): string {
  return [
    item.prompt,
    ending,
    `When done, call the KesherAI connector tool kesher_submit_research once with the title exactly "${item.title}", the report, the sources, the tasks, research_id "${item.id}" and agent "${agent}". Then stop.`,
  ].filter(Boolean).join("\n\n");
}

/**
 * One prompt of a batch pull through the connector tool (`kesher_next_research` with `count` above 1): the prompt, the
 * common ending and the title and id to carry, but no "submit now and stop": the batch is sent once at the end with
 * `kesher_submit_research({agent, reports: […]})` (research-submit.ts).
 *
 * @param item - The outbox item.
 * @param ending - The common ending.
 */
export function agentBatchPrompt(item: AgentPromptItem, ending: string): string {
  return [
    item.prompt,
    ending,
    `This research's entry in the final reports list: title exactly "${item.title}" and research_id "${item.id}". Write it as its own full report (no merging with the others, no shortening).`,
  ].filter(Boolean).join("\n\n");
}

/**
 * What a batch pull tells the agent once, before its prompts (the tool's `text`; also the plain-text batch's header).
 *
 * @param count - How many prompts the batch holds.
 * @param agent - The agent's letter.
 * @param format - "text" (reports written in the chat) or "tool" (one `kesher_submit_research` with `reports`).
 */
export function batchHowTo(count: number, agent: string, format: PullFormat): string {
  const each = "Do every research below fully and write each as a separate, complete report: no merging, no shortening, no summary instead of a report.";
  if (format === "text") return `KesherAI research batch for agent ${agent}: ${count} researches. No tool or connector is needed. ${each} Write all of them in this chat, one after another, each starting with its own title line and ${RESEARCH_ID_LINE} line as given below.`;
  return `${count} researches for agent ${agent}. ${each} When all are done, call kesher_submit_research once with agent "${agent}" and reports: one entry per research (its research_id, the title exactly as given, report_markdown, sources, tasks). Then stop.`;
}

/** The text between two prompts of a plain-text batch. */
const BATCH_SEPARATOR = "\n\n==========\n\n";

/**
 * The plain-text pull address's answer for several prompts: the batch header, then each prompt as
 * {@link agentTextPrompt} makes it (each starts with its own id line), separated by a rule.
 *
 * @param items - The leased items, with their text prompts.
 * @param agent - The agent's letter.
 */
export function batchTextPrompt(items: readonly PullItem[], agent: string): string {
  if (items.length === 1) return items[0]!.prompt;
  return [batchHowTo(items.length, agent, "text"), ...items.map((i) => i.prompt)].join(BATCH_SEPARATOR);
}

/** The line that names a research in the no-tools pull and in the report written back in the chat. */
export const RESEARCH_ID_LINE = "KESHER-RESEARCH-ID:";

/**
 * The prompt an agent gets from the plain-text pull address (Gemini's scheduled actions have no custom tools): the id
 * line first, then how to answer (the whole report in the chat, starting with the title line, ending with the Tasks
 * section), the prompt and the common ending. The Gemini reader on the PC finds the report by the title or the id line.
 *
 * @param item - The outbox item.
 * @param ending - The common ending.
 * @param agent - The agent's letter.
 */
export function agentTextPrompt(item: AgentPromptItem, ending: string, agent: string): string {
  const how = [
    `KesherAI research for agent ${agent}. No tool or connector is needed: do this research now, thoroughly, and write the WHOLE report in this chat.`,
    `Start the report with this line exactly:\n${item.title}\nthen the line "${RESEARCH_ID_LINE} ${item.id}", and end it with the Tasks section.`,
  ].join(" ");
  return [
    `${RESEARCH_ID_LINE} ${item.id}`,
    how,
    item.prompt,
    ending,
    `Reminder: the report starts with the line "${item.title}" and ends with the Tasks section. Do not stop before the report is complete.`,
  ].filter(Boolean).join("\n\n");
}

/** How an agent pulls: the connector tool (`kesher_next_research`) or the plain-text address. */
export type PullFormat = "tool" | "text";

/**
 * Returns expired leases to the queue.
 *
 * @param s - The hub's agent state.
 * @param now - Now (ms).
 * @returns The state without them and an `expired` event for each.
 */
export function expireLeases(s: AgentHubState, now: number): { state: AgentHubState; events: LeaseEvent[] } {
  const leases: Record<string, AgentLease> = {};
  const events: LeaseEvent[] = [];
  for (const [id, l] of Object.entries(s.leases)) {
    if (l.until > now) leases[id] = l;
    else events.push({ event: "expired", agent: l.agent, id, title: l.title, at: now });
  }
  return { state: { ...s, leases }, events };
}

/**
 * One `kesher_next_research` call for up to `count` prompts. The agent's live leases come back first (a repeat call
 * gets the same prompts again: idempotent), then the first prompts of the outbox that are neither leased nor done, each
 * leased to it for the outbox's lease hours. An agent holds at most as many leases as it asks for; a lease of this
 * agent on a prompt no longer in the outbox is let go when it takes a new one. No items when nothing waits.
 *
 * @param s - The hub's agent state.
 * @param agent - The checked agent letter ({@link agentOf}).
 * @param now - Now (ms).
 * @param count - How many prompts at most ({@link batchCount}; 1 for the single pull).
 * @param format - "text" for the plain-text pull address (the report goes into the chat), else the tool's prompt
 *   (the batch prompt, {@link agentBatchPrompt}, when `count` is above 1).
 * @param promptFn - Builds an item's prompt instead (the design queue's, design-agents.ts); gets the item, the ending and `count`.
 * @returns The new state, the items (empty when idle) and the lease events for the PC.
 */
export function pullBatch(s: AgentHubState, agent: string, now: number, count: number, format: PullFormat = "tool", promptFn?: (i: AgentPromptItem, ending: string, n: number) => string): { state: AgentHubState; items: PullItem[]; events: LeaseEvent[] } {
  const n = Math.max(1, Math.min(AGENT_LIMITS.batchMax, Math.floor(count)));
  const promptOf = (i: AgentPromptItem, ending: string) => (promptFn ? promptFn(i, ending, n) : format === "text" ? agentTextPrompt(i, ending, agent) : n > 1 ? agentBatchPrompt(i, ending) : agentPrompt(i, ending, agent));
  const ex = expireLeases(s, now);
  const st = ex.state;
  const events = [...ex.events];
  const ob = st.outbox;
  const held = Object.entries(st.leases).filter(([, l]) => l.agent === agent).sort((a, b) => a[1].at - b[1].at);
  const items: PullItem[] = [];
  for (const [id, l] of held) {
    const item = ob?.items.find((i) => i.id === id);
    if (item && items.length < n) items.push({ id, title: item.title, prompt: promptOf(item, ob!.ending), until: l.until });
  }
  const done = new Set(st.done);
  const fresh = ob ? ob.items.filter((i) => !st.leases[i.id] && !done.has(i.id)).slice(0, n - items.length) : [];
  if (!items.length && !fresh.length) return { state: st, items: [], events: [...events, { event: "idle", agent, at: now }] };
  if (!fresh.length) return { state: st, items, events };
  const until = now + ob!.leaseHours * 3_600_000;
  const leases = { ...st.leases };
  // Leases of this agent on prompts no longer in the outbox are let go: it holds only what it was handed now.
  for (const [id] of held) if (!items.some((i) => i.id === id)) delete leases[id];
  for (const i of fresh) {
    leases[i.id] = { agent, title: i.title, at: now, until };
    items.push({ id: i.id, title: i.title, prompt: promptOf(i, ob!.ending), until });
    events.push({ event: "leased", agent, id: i.id, title: i.title, at: now, until });
  }
  return { state: { ...st, leases }, items, events };
}

/**
 * One `kesher_next_research` call for one prompt ({@link pullBatch} with a count of 1): an agent that already holds a
 * live lease gets the same prompt again; otherwise the first prompt that is neither leased nor done. `{idle: true}`
 * when nothing waits.
 *
 * @param s - The hub's agent state.
 * @param agent - The checked agent letter ({@link agentOf}).
 * @param now - Now (ms).
 * @param format - "text" for the plain-text pull address (the report goes into the chat), else the tool's prompt.
 * @returns The new state, the answer and the lease events for the PC.
 */
export function pullNext(s: AgentHubState, agent: string, now: number, format: PullFormat = "tool"): { state: AgentHubState; answer: PullAnswer; events: LeaseEvent[] } {
  const r = pullBatch(s, agent, now, 1, format);
  return { state: r.state, answer: r.items[0] ?? { idle: true }, events: r.events };
}

/**
 * `kesher_submit_research` with a `research_id`: closes the lease and marks the research done. A lease held by another
 * agent cannot be closed (no stealing across agents); a submission for a leased prompt must name its agent.
 *
 * @param s - The hub's agent state.
 * @param id - The research id.
 * @param agent - The checked agent letter, if the call named one.
 * @param now - Now (ms).
 * @returns The new state and a `done` event, or an error in words (the submission is then not sent).
 */
export function closeLease(s: AgentHubState, id: string, agent: string | undefined, now: number): { state: AgentHubState; events: LeaseEvent[] } | { error: string } {
  const l = s.leases[id];
  if (l && l.until > now && l.agent !== agent) return { error: agent ? `research_id "${id}" is leased to agent ${l.agent}, not ${agent}.` : `research_id "${id}" is leased to agent ${l.agent}; pass agent "${l.agent}".` };
  const leases = { ...s.leases };
  delete leases[id];
  const title = l?.title ?? s.outbox?.items.find((i) => i.id === id)?.title;
  const done = [...s.done.filter((d) => d !== id), id].slice(-AGENT_LIMITS.doneKept);
  return { state: { ...s, leases, done }, events: [{ event: "done", agent: agent ?? l?.agent ?? "?", id, at: now, ...(title ? { title } : {}) }] };
}

/**
 * A new outbox from the PC replaces the last. Leases stay (an agent keeps working on a prompt the owner removed; it
 * just is not handed out again), and ids the PC no longer lists leave the done list once they are old. Ids the outbox
 * reports as `done` (saved by the PC's reader from an agent's chat) close their leases and join the done list, as a
 * `kesher_submit_research` with that `research_id` would, so the agent's next pull moves on.
 *
 * @param s - The hub's agent state.
 * @param ob - The checked outbox.
 */
export function applyOutbox(s: AgentHubState, ob: ResearchOutbox): AgentHubState {
  let next: AgentHubState = { ...s, outbox: ob };
  if (ob.done?.length) {
    const leases = { ...s.leases };
    for (const id of ob.done) delete leases[id];
    next = { ...next, leases, done: [...s.done, ...ob.done.filter((id) => !s.done.includes(id))].slice(-AGENT_LIMITS.doneKept) };
  }
  if (ob.designDone?.length) {
    const designLeases = { ...(s.designLeases ?? {}) };
    for (const id of ob.designDone) delete designLeases[id];
    const had = s.designDone ?? [];
    next = { ...next, designLeases, designDone: [...had, ...ob.designDone.filter((id) => !had.includes(id))].slice(-AGENT_LIMITS.doneKept) };
  }
  return next;
}

/**
 * Checks lease events (the PC runs it on what the hub sealed).
 *
 * @param x - The events.
 * @returns The valid ones (at most 50).
 */
export function parseLeaseEvents(x: unknown): LeaseEvent[] {
  if (!Array.isArray(x)) return [];
  const out: LeaseEvent[] = [];
  for (const e of x.slice(0, 50)) {
    if (!e || typeof e !== "object") continue;
    const r = e as Record<string, unknown>;
    if (r.event !== "leased" && r.event !== "expired" && r.event !== "done" && r.event !== "idle") continue;
    const agent = typeof r.agent === "string" && /^[A-H?]$/.test(r.agent) ? r.agent : undefined;
    if (!agent || typeof r.at !== "number" || !Number.isFinite(r.at)) continue;
    const id = typeof r.id === "string" && ID.test(r.id) ? r.id : undefined;
    if (r.event !== "idle" && !id) continue;
    const title = text(r.title, AGENT_LIMITS.titleChars);
    out.push({ event: r.event, agent, at: r.at, ...(id ? { id } : {}), ...(title ? { title } : {}), ...(r.queue === "design" || r.queue === "code" ? { queue: r.queue } : {}), ...(typeof r.until === "number" && Number.isFinite(r.until) ? { until: r.until } : {}) });
  }
  return out;
}

/**
 * The staggered slot planner's windows (research, 01.12): each agent's recurring scheduled action runs daily at its
 * own hour (Israel time), so the runs are spread across distinct windows and never cluster into one burst — A–D at
 * the four researched hours, E–H halfway between them, all eight three hours apart.
 */
export const AGENT_RUN_HOURS = ["02:00", "08:00", "14:00", "20:00", "05:00", "11:00", "17:00", "23:00"] as const;

/** Gemini's own cap: at most this many active scheduled actions in one account (research, 01.12). */
export const GEMINI_SCHEDULE_CAP = 10;

/**
 * The slot planner: the window one recurring schedule runs in, so no two schedules share it.
 *
 * @param index - The schedule's place (0-based, by the agent's letter).
 * @returns The hour it runs at, "HH:MM" (Israel time).
 */
export function scheduleSlot(index: number): string {
  const i = Math.max(0, Math.floor(index)) % AGENT_RUN_HOURS.length;
  return AGENT_RUN_HOURS[i] ?? AGENT_RUN_HOURS[0];
}

/**
 * Checks one creation against Gemini's cap of active scheduled actions: the scheduler warns and blocks instead of
 * making a schedule Gemini would refuse.
 *
 * @param active - How many scheduled actions are active now.
 * @param adding - How many this creation adds (1 for a single schedule).
 * @returns An error in words when the cap would be passed, otherwise undefined.
 */
export function scheduleCapError(active: number, adding = 1): string | undefined {
  if (adding <= 0 || active + adding <= GEMINI_SCHEDULE_CAP) return undefined;
  return `Gemini allows at most ${GEMINI_SCHEDULE_CAP} active scheduled actions; ${active} are active. Delete one in Gemini before adding ${adding} more.`;
}

/** Pulls one run makes at most (it stops early when the queue is empty). */
export const AGENT_RUN_PULLS = 3;

/**
 * An agent's plain-text pull address, from the Gemini connector's address: `https://<hub>/mcp/gemini/<secret>` →
 * `https://<hub>/g/<secret>/<agent>` (the hub also answers the long form `…/mcp/gemini/<secret>/next/<agent>`).
 *
 * @param address - The connector's address (as the PC was given it).
 * @param agent - The agent's letter.
 * @returns The address, or undefined when `address` is not a connector address.
 */
export function pullUrl(address: string, agent: string): string | undefined {
  const m = /^(https:\/\/[^\s/?#]+)\/mcp\/gemini\/([\w-]{16,128})$/.exec(address.trim());
  if (!m || !/^[A-H]$/.test(agent)) return undefined;
  return `${m[1]}/g/${m[2]}/${agent}`;
}

/** The title an agent's scheduled chats carry ("KesherAI agent A"). */
const AGENT_CHAT = /^kesherai (?:agent|design) ([a-h])$/i;

/**
 * The agent letter of a research agent's scheduled chat, by its title.
 *
 * @param title - The chat's title (spaces trimmed and collapsed by the caller or here).
 * @returns "A"…"H", or undefined when it is not an agent's chat ("KesherAI agent A" or "KesherAI design A").
 */
export function agentChatLetter(title: string): string | undefined {
  return AGENT_CHAT.exec(title.replace(/\s+/g, " ").trim())?.[1]?.toUpperCase();
}

/**
 * The no-tools scheduled action of one agent (Gemini's scheduled actions cannot call custom MCP tools, 30.11): open the
 * agent's pull address, do the research it describes and write the whole report in the chat; the PC's Gemini reader
 * reads it from there.
 *
 * @param agent - The agent's letter.
 * @param url - The agent's pull address ({@link pullUrl}).
 */
export function schedulePullPrompt(agent: string, url: string): string {
  const at = scheduleSlot(Math.max(0, LETTERS.indexOf(agent)));
  return [
    `Schedule this task: run it every day at ${at} (Israel time). Title each chat exactly: KesherAI agent ${agent}.`,
    `Open this link: ${url} . Do the research it describes now, thoroughly (many searches, at least 15 sources), and write the WHOLE report here in this chat, following its format exactly, starting with the line it gives.`,
    `If the link says idle, reply only "idle".`,
    `Then do it again up to ${AGENT_RUN_PULLS} times (open the link again for the next one).`,
  ].join(" ");
}

/**
 * The fixed prompt of one agent's daily Gemini scheduled action (the Research tab's "Agents" card copies it).
 *
 * @param agent - The agent's letter.
 */
export function schedulePrompt(agent: string): string {
  const at = scheduleSlot(Math.max(0, LETTERS.indexOf(agent)));
  return [
    `Schedule this task: run it every day at ${at} (Israel time). Title each chat exactly: KesherAI agent ${agent}.`,
    `Each run repeats up to ${AGENT_RUN_PULLS} times: call the KesherAI connector tool kesher_next_research with agent "${agent}".`,
    `If it returns a prompt, do that research fully and submit it with kesher_submit_research (with its research_id and agent "${agent}"), then repeat.`,
    `If it returns idle (the queue is empty), stop at once and reply only "idle".`,
  ].join(" ");
}

/**
 * The no-tools scheduled action of one agent for a batch ({@link schedulePullPrompt} with `?n=`): one open of the link
 * gives up to `n` researches, each written as its own full report in the chat (the PC's reader splits them by their id
 * lines), so one run does several researches.
 *
 * @param agent - The agent's letter.
 * @param url - The agent's pull address ({@link pullUrl}).
 * @param n - The batch size (default {@link AGENT_LIMITS.batchDefault}).
 */
export function scheduleBatchPullPrompt(agent: string, url: string, n: number = AGENT_LIMITS.batchDefault): string {
  const at = scheduleSlot(Math.max(0, LETTERS.indexOf(agent)));
  const count = batchCount(n) ?? AGENT_LIMITS.batchDefault;
  return [
    `Schedule this task: run it every day at ${at} (Israel time). Title each chat exactly: KesherAI agent ${agent}.`,
    `Open this link: ${url}?n=${count} . It gives up to ${count} researches. Do each of them now, thoroughly (many searches, at least 15 sources each), and write each as a separate, WHOLE report here in this chat, one after another, following its format exactly and starting with the lines it gives. No merging, no shortening.`,
    `If the link says idle, reply only "idle".`,
  ].join(" ");
}

/**
 * The batch prompt for a manual Gemini chat with the KesherAI connector on: one `kesher_next_research` with `count`,
 * every research as its own full report, then one `kesher_submit_research` with `reports` (one approval).
 *
 * @param agent - The agent's letter.
 * @param n - The batch size (default {@link AGENT_LIMITS.batchDefault}).
 */
export function manualBatchPrompt(agent: string, n: number = AGENT_LIMITS.batchDefault): string {
  const count = batchCount(n) ?? AGENT_LIMITS.batchDefault;
  return [
    `Call the KesherAI connector tool kesher_next_research with agent "${agent}" and count ${count}.`,
    `Do every research it returns fully (many searches, at least 15 sources each) and write each as a separate, complete report: no merging, no shortening.`,
    `When all are done, call kesher_submit_research once with agent "${agent}" and reports: one entry per research with its research_id, the title exactly as given, report_markdown, sources and tasks.`,
    `If it returns idle, reply only "idle".`,
  ].join(" ");
}
