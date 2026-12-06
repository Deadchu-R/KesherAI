/**
 * The design queue the PC shares with the hub (docs/GEMINI_MCP.md, "Designs"; shared design-agents.ts): what a Gemini
 * design agent takes with `kesher_next_design`. Two sources, in this order:
 *
 *  1. proposals the owner sent back with a note ("החזר עם הערה", state `changes`): the design is redone with his note;
 *  2. design tasks of the task inbox (kind `design`, waiting or queued), in the dispatcher's category order.
 *
 * A task that already has a proposal waiting for a decision or approved is not offered again. Each item's prompt is the
 * task's own part ({@link designTaskPrompt}); the shared rules ({@link designRules}) go once, as the outbox's
 * `designEnding`. Everything is privacy-scanned before it leaves (the same scan as research prompts).
 */
import { AGENT_LIMITS, boardImageFor, categoryOf, categoryRank, DESIGN_INDEX_URL, DESIGN_LIMITS, DESIGN_TITLE_PREFIX, designTaskPrompt, designTitle, designRules, parseDesignSubmission, type AgentPromptItem, type BoardRef, type DesignSubmission, type TaskCategory } from "@kesher/shared";

/** The inbox task fields the queue reads. */
export interface DesignQueueTask {
  id: string;
  title: string;
  goal?: string;
  kind?: string;
  status: string;
  category?: TaskCategory;
  source?: string;
}

/** The proposal fields the queue reads. */
export interface DesignQueueProposal {
  id: string;
  title: string;
  screen: string;
  kind: "new" | "change";
  state: string;
  note?: string;
  notes?: string;
  taskId?: string;
}

/** What the queue is built from. */
export interface DesignQueueInput {
  tasks: readonly DesignQueueTask[];
  proposals: readonly DesignQueueProposal[];
  /** The public boards (boards.json), when the PC could read them. */
  boards?: readonly BoardRef[];
  /** True when the text holds something private (the outbox privacy scan): that item is held back. */
  leaks?: (text: string) => boolean;
  /** Design ids already saved from an agent's chat (not offered again before the hub closes the lease). */
  done?: readonly string[];
  /** The most items (default {@link AGENT_LIMITS.outboxItems}, what the outbox holds; the bulk copy lists more). */
  limit?: number;
}

/** The prefix of a revision item's id (a proposal sent back with a note). */
export const REVISION_PREFIX = "rev-";

/** Proposal states that hold their task back from the queue (a duplicate design of it would only be superseded). */
const BLOCKING = new Set(["new", "accepted", "published", "folder", "changes"]);

/** Task statuses a Gemini agent may take (a running or finished task is somebody else's). */
const OFFERABLE = new Set(["waiting", "queued", "deferred-quota"]);

/** The screen's name out of a design task: its quoted screen (`Design the screen "X"`) or its title. */
function screenOf(t: DesignQueueTask): string {
  return /Design the screen "([^"]{2,120})"/.exec(t.goal ?? "")?.[1] ?? (t.title.replace(/^(?:עיצוב|design)\s*[:\-–]?\s*/i, "").trim() || t.title);
}

/**
 * The design items for the outbox.
 *
 * @param input - The tasks, the proposals, the boards and the privacy scan.
 * @returns At most {@link AGENT_LIMITS.outboxItems} items and the shared rules (empty `designs` when nothing waits).
 */
export function buildDesignQueue(input: DesignQueueInput): { designs: AgentPromptItem[]; ending: string } {
  const done = new Set(input.done ?? []);
  // A task is not offered again while it has a live design: waiting, approved, published, or sent back (its redo is offered
  // as `rev-…`). Superseded (older) proposals never block and are never redone; a rejected or closed one frees the task.
  // A redo (`rev-<proposal>`) blocks the task of the proposal it redoes.
  const byId = new Map(input.proposals.map((p) => [p.id, p] as const));
  const rootTask = (taskId: string, hops = 0): string => {
    const orig = taskId.startsWith(REVISION_PREFIX) ? byId.get(taskId.slice(REVISION_PREFIX.length)) : undefined;
    return orig?.taskId && hops < 20 ? rootTask(orig.taskId, hops + 1) : taskId;
  };
  const blocked = new Set(input.proposals.filter((p) => p.taskId && BLOCKING.has(p.state)).map((p) => rootTask(p.taskId!)));
  const boardFor = (screen: string) => (input.boards ? { boardUrl: boardImageFor(input.boards, screen, "desktop"), boardPhoneUrl: boardImageFor(input.boards, screen, "phone") } : {});
  const make = (id: string, job: Parameters<typeof designTaskPrompt>[0], screen: string): AgentPromptItem | undefined => {
    if (done.has(id)) return undefined;
    const prompt = designTaskPrompt({ ...job, id, screen, ...Object.fromEntries(Object.entries(boardFor(screen)).filter(([, v]) => v)) });
    if (input.leaks?.(prompt)) return undefined;
    return { id, title: designTitle(id, screen), prompt };
  };
  const items: AgentPromptItem[] = [];
  for (const p of input.proposals) {
    if (p.state !== "changes" || !p.note?.trim()) continue;
    const it = make(`${REVISION_PREFIX}${p.id}`, { id: "", screen: p.screen, kind: p.kind, change: `Redo the design "${p.title}" for the screen "${p.screen}" with the note below.${p.notes ? `\nWhat the last design said it does:\n${p.notes}` : ""}`, why: "", note: p.note }, p.screen);
    if (it) items.push(it);
  }
  const tasks = input.tasks.filter((t) => t.kind === "design" && OFFERABLE.has(t.status) && !blocked.has(t.id)).map((t, i) => ({ t, i, rank: categoryRank(categoryOf(t)) }));
  tasks.sort((a, b) => a.rank - b.rank || a.i - b.i);
  for (const { t } of tasks) {
    const screen = screenOf(t);
    const it = make(t.id, { id: "", screen, kind: boardFor(screen).boardUrl ? "change" : "new", change: t.title, why: t.goal ?? "" }, screen);
    if (it) items.push(it);
  }
  const designs = items.slice(0, input.limit ?? AGENT_LIMITS.outboxItems);
  return { designs, ending: designs.length ? designRules() : "" };
}

/**
 * A design read from an agent's chat as a submission (checked and sanitized as `kesher_submit_design`'s is).
 *
 * @param d - The design found in the chat ({@link AgentDesign}).
 * @returns The submission, or undefined when its title or pages do not pass the checks.
 */
export function chatDesignSubmission(d: { id: string; title: string; notes: string; pages: readonly string[] }): DesignSubmission | undefined {
  const screen = d.title.replace(new RegExp(`^\\W*${DESIGN_TITLE_PREFIX.replace("#", "\\#")}${d.id}\\s*[:\\-–—]?\\s*`, "i"), "").trim().slice(0, DESIGN_LIMITS.screenChars) || d.id;
  const [main, ...rest] = d.pages;
  if (!main) return undefined;
  const r = parseDesignSubmission({
    title: d.title.slice(0, DESIGN_LIMITS.titleChars),
    screen,
    kind: d.id.startsWith(REVISION_PREFIX) ? "change" : "new",
    html: main,
    notes: d.notes,
    task_id: d.id,
    ...(rest.length ? { variants: rest.slice(0, DESIGN_LIMITS.variants).map((html, i) => ({ label: String.fromCharCode(66 + i), html })) } : {}),
  });
  return r.ok ? r.value : undefined;
}

/**
 * The public boards, flat, from `boards.json` (tools/design/publish-site.ts).
 *
 * @param json - The parsed file (`{groups: [{boards: […]}]}`).
 * @returns The boards (empty when the file is not one).
 */
export function boardsOf(json: unknown): BoardRef[] {
  const groups = (json as { groups?: unknown } | null)?.groups;
  if (!Array.isArray(groups)) return [];
  const out: BoardRef[] = [];
  for (const g of groups) for (const b of Array.isArray((g as { boards?: unknown })?.boards) ? ((g as { boards: unknown[] }).boards) : []) {
    const r = b as { title?: unknown; titleEn?: unknown; route?: unknown; images?: unknown };
    if (typeof r.title !== "string" || !Array.isArray(r.images)) continue;
    const images = r.images.filter((i): i is { viewport: string; url: string } => !!i && typeof (i as { viewport?: unknown }).viewport === "string" && typeof (i as { url?: unknown }).url === "string");
    out.push({ title: r.title, ...(typeof r.titleEn === "string" ? { titleEn: r.titleEn } : {}), ...(typeof r.route === "string" ? { route: r.route } : {}), images });
  }
  return out;
}

/**
 * A reader of the public `boards.json`, cached for an hour (a failed read keeps the last good one, or none; with none, the
 * next read waits ten minutes). Callers at the same time share one read.
 *
 * @param get - Fetches the address as parsed JSON (injected; throws when it cannot).
 * @param now - The clock.
 * @returns A function that gives the boards, or undefined when they could not be read yet.
 */
export function boardsReader(get: (url: string) => Promise<unknown>, now: () => number = Date.now): BoardsReader {
  let last: { at: number; boards: BoardRef[] } | undefined;
  // When the last read failed or found no boards: no new read before this time (6.12: an unreachable site used to cost a
  // full fetch timeout on every call, many seconds per "Copy many for Gemini" press).
  let retryAt = 0;
  let reading: Promise<BoardRef[] | undefined> | undefined;
  const fresh = () => (last ? now() - last.at < 3_600_000 : now() < retryAt);
  const read = (): Promise<BoardRef[] | undefined> => {
    reading ??= (async () => {
      try {
        const boards = boardsOf(await get(`${DESIGN_INDEX_URL}boards.json`));
        if (boards.length) last = { at: now(), boards };
        else retryAt = now() + 600_000;
      } catch {
        if (last) last = { ...last, at: now() - 3_000_000 };
        else retryAt = now() + 600_000;
      }
      return last?.boards;
    })().finally(() => (reading = undefined));
    return reading;
  };
  const reader = (async () => (fresh() ? last?.boards : read())) as BoardsReader;
  reader.now = () => {
    if (!fresh()) void read();
    return last?.boards;
  };
  return reader;
}

/** Gives the public boards: called, it waits for a read when the copy is old; `now()` never waits (see {@link boardsReader}). */
export interface BoardsReader {
  (): Promise<BoardRef[] | undefined>;
  /** The boards known now (undefined before the first good read); starts a new read in the background when they are old. */
  now: () => BoardRef[] | undefined;
}
