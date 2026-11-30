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
  outboxBytes: 200_000,
  /** Research ids one outbox may report as done by the PC's reader (a report read from an agent's chat). */
  outboxDone: 20,
} as const;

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
  const done = Array.isArray(o.done) ? [...new Set(o.done.filter((d): d is string => typeof d === "string" && ID.test(d)))].slice(-AGENT_LIMITS.outboxDone) : [];
  return { rev: o.rev, at: typeof o.at === "number" && Number.isFinite(o.at) ? o.at : 0, agents: clampAgents(o.agents), leaseHours: clampLeaseHours(o.leaseHours), ending: text(o.ending, AGENT_LIMITS.endingChars), items, ...(done.length ? { done } : {}) };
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
}

/** One lease change, sealed back to the PC. */
export interface LeaseEvent {
  event: "leased" | "expired" | "done" | "idle";
  agent: string;
  at: number;
  id?: string;
  title?: string;
  until?: number;
}

/** What `kesher_next_research` answers. */
export type PullAnswer = { id: string; title: string; prompt: string; until: number } | { idle: true };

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
 * One `kesher_next_research` call. An agent that already holds a live lease gets the same prompt again (it cannot hold
 * two); otherwise it gets the first prompt of the outbox that is neither leased nor done, leased to it for the
 * outbox's lease hours. `{idle: true}` when nothing waits.
 *
 * @param s - The hub's agent state.
 * @param agent - The checked agent letter ({@link agentOf}).
 * @param now - Now (ms).
 * @param format - "text" for the plain-text pull address (the report goes into the chat), else the tool's prompt.
 * @returns The new state, the answer and the lease events for the PC.
 */
export function pullNext(s: AgentHubState, agent: string, now: number, format: PullFormat = "tool"): { state: AgentHubState; answer: PullAnswer; events: LeaseEvent[] } {
  const promptOf = format === "text" ? agentTextPrompt : agentPrompt;
  const ex = expireLeases(s, now);
  const st = ex.state;
  const events = [...ex.events];
  const ob = st.outbox;
  const held = Object.entries(st.leases).find(([, l]) => l.agent === agent);
  if (held && ob) {
    const item = ob.items.find((i) => i.id === held[0]);
    if (item) return { state: st, answer: { id: item.id, title: item.title, prompt: promptOf(item, ob.ending, agent), until: held[1].until }, events };
  }
  const done = new Set(st.done);
  const item = ob?.items.find((i) => !st.leases[i.id] && !done.has(i.id));
  if (!ob || !item) return { state: st, answer: { idle: true }, events: [...events, { event: "idle", agent, at: now }] };
  const until = now + ob.leaseHours * 3_600_000;
  const leases = { ...st.leases };
  // A lease of this agent on a prompt no longer in the outbox is let go: one agent, one lease.
  if (held) delete leases[held[0]];
  leases[item.id] = { agent, title: item.title, at: now, until };
  return { state: { ...st, leases }, answer: { id: item.id, title: item.title, prompt: promptOf(item, ob.ending, agent), until }, events: [...events, { event: "leased", agent, id: item.id, title: item.title, at: now, until }] };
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
  if (!ob.done?.length) return { ...s, outbox: ob };
  const leases = { ...s.leases };
  for (const id of ob.done) delete leases[id];
  const fresh = ob.done.filter((id) => !s.done.includes(id));
  return { ...s, outbox: ob, leases, done: [...s.done, ...fresh].slice(-AGENT_LIMITS.doneKept) };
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
    out.push({ event: r.event, agent, at: r.at, ...(id ? { id } : {}), ...(title ? { title } : {}), ...(typeof r.until === "number" && Number.isFinite(r.until) ? { until: r.until } : {}) });
  }
  return out;
}

/** Gemini allows a scheduled action at most once a day, so each agent runs daily at its own hour (Israel time): A 02:00, B 08:00, C 14:00, D 20:00 (E–H repeat the same hours). */
export const AGENT_RUN_HOURS = ["02:00", "08:00", "14:00", "20:00"] as const;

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
const AGENT_CHAT = /^kesherai agent ([a-h])$/i;

/**
 * The agent letter of a research agent's scheduled chat, by its title.
 *
 * @param title - The chat's title (spaces trimmed and collapsed by the caller or here).
 * @returns "A"…"H", or undefined when it is not an agent's chat.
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
  const at = AGENT_RUN_HOURS[Math.max(0, LETTERS.indexOf(agent)) % AGENT_RUN_HOURS.length];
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
  const at = AGENT_RUN_HOURS[Math.max(0, LETTERS.indexOf(agent)) % AGENT_RUN_HOURS.length];
  return [
    `Schedule this task: run it every day at ${at} (Israel time). Title each chat exactly: KesherAI agent ${agent}.`,
    `Each run repeats up to ${AGENT_RUN_PULLS} times: call the KesherAI connector tool kesher_next_research with agent "${agent}".`,
    `If it returns a prompt, do that research fully and submit it with kesher_submit_research (with its research_id and agent "${agent}"), then repeat.`,
    `If it returns idle (the queue is empty), stop at once and reply only "idle".`,
  ].join(" ");
}
