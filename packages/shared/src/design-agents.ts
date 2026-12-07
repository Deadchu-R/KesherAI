/**
 * Design agents (docs/GEMINI_MCP.md, "Designs"; Roee, 1.12): the other half of the research agents. A Gemini agent
 * (a chat with the connector, or a scheduled chat that opens `/g/<secret>/<A..H>/design`) takes the next design task
 * from KesherAI (`kesher_next_design`), designs it with KesherAI's real style and rules, and sends the page back with
 * `kesher_submit_design` and the task id; the proposal then waits in the task inbox's "🎨 עיצובים" tab for review.
 *
 * Same machinery as research-agents.ts: the PC publishes the queue in its outbox (`designs` and `designEnding`), the hub
 * leases each task to the agent that took it (a few hours; an expired lease returns it to the queue) and tells the PC
 * about every lease change (`queue: "design"` events). Design leases and done ids are kept apart from research's.
 *
 * Pure and runtime-neutral: the hub (a Cloudflare Worker) and the PC (Node) share it.
 */
import { DESIGN_STYLE_FONT, DESIGN_PRINCIPLES_TEXT, DESIGN_STYLE_VARS } from "./design-style.generated.js";
import { DESIGN_LIMITS } from "./design-submit.js";
import { AGENT_LIMITS, pullBatch, type AgentHubState, type AgentLease, type AgentPromptItem, type LeaseEvent, type PullFormat, type PullItem } from "./research-agents.js";

/** The prefix of every design task's title: `KesherAI-D#<id> <screen>`. The agent sends it back unchanged. */
export const DESIGN_TITLE_PREFIX = "KesherAI-D#";

/** The line that names a design task in the no-tools pull and in the design written back in the chat. */
export const DESIGN_ID_LINE = "KESHER-DESIGN-ID:";

/** Where the public boards live (the base of every board picture). */
const BOARDS_BASE = "https://deadchu-r.github.io/KesherAI/design/";

/** @returns The title a design task carries (`KesherAI-D#<id> <screen>`, at most {@link AGENT_LIMITS.titleChars} characters). */
export function designTitle(id: string, screen: string): string {
  return `${DESIGN_TITLE_PREFIX}${id} ${screen.replace(/\s+/g, " ").trim()}`.slice(0, AGENT_LIMITS.titleChars);
}

/**
 * The task id inside a design title or id line.
 *
 * @param text - A title (`KesherAI-D#<id> …`) or the id line.
 * @returns The id, or undefined when the text names none.
 */
export function designIdOf(text: string): string | undefined {
  const m = new RegExp(`^\\W*(?:${DESIGN_TITLE_PREFIX.replace("#", "\\#")}|${DESIGN_ID_LINE}\\s*)([\\w-]{1,64})`, "i").exec(text.trim());
  return m?.[1];
}

/** One board of the public index (tools/design/publish-site.ts `boards.json`). */
export interface BoardRef {
  title: string;
  titleEn?: string;
  route?: string;
  images: Array<{ viewport: string; url: string }>;
}

/**
 * The current board's picture for a screen, from the public `boards.json` (the screen's name or route in the board's
 * titles or route; the phone picture first when asked).
 *
 * @param boards - Every board of the index, flat.
 * @param screen - The screen's name.
 * @param viewport - "phone" or "desktop".
 * @returns The picture's address, or undefined when no board matches.
 */
export function boardImageFor(boards: readonly BoardRef[], screen: string, viewport: "phone" | "desktop" = "desktop"): string | undefined {
  const q = screen.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  if (q.length < 2) return undefined;
  const hit = boards.find((b) => [b.title, b.titleEn ?? "", b.route ?? ""].some((t) => {
    const x = t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
    return x.length > 1 && (x.includes(q) || q.includes(x));
  }));
  if (!hit) return undefined;
  const img = hit.images.find((i) => i.viewport === viewport) ?? hit.images[0];
  return img && img.url.startsWith(BOARDS_BASE) ? img.url : undefined;
}

/** What one design task asks for. */
export interface DesignJob {
  /** The task's id (what `KesherAI-D#<id>` and `task_id` carry). */
  id: string;
  screen: string;
  kind: "new" | "change";
  /** What to change or design. */
  change: string;
  /** Why: the task's goal or the research finding behind it. */
  why?: string;
  /** The owner's note when he sent a design back ("send back with note"). */
  note?: string;
  /** The current board's picture (desktop), when there is one. */
  boardUrl?: string;
  /** The current board's phone picture. */
  boardPhoneUrl?: string;
}

/**
 * One design task's own prompt (the shared rules come after it, {@link designRules}).
 *
 * @param j - The task.
 * @returns The text (at most {@link AGENT_LIMITS.designPromptChars} characters).
 */
export function designTaskPrompt(j: DesignJob): string {
  const clip = (s: string, n: number) => s.replace(/\r/g, "").trim().slice(0, n);
  return [
    `Design task ${DESIGN_TITLE_PREFIX}${j.id}: ${j.kind === "new" ? "a new KesherAI screen" : "a new look for an existing KesherAI screen"}: "${clip(j.screen, DESIGN_LIMITS.screenChars)}".`,
    `What to ${j.kind === "new" ? "design" : "change"}:\n${clip(j.change, 2500)}`,
    ...(j.why?.trim() ? [`Why (the goal or the research finding behind it):\n${clip(j.why, 2000)}`] : []),
    ...(j.note?.trim() ? [`The owner sent the last design back with this note. Fix exactly this:\n${clip(j.note, 1200)}`] : []),
    ...(j.boardUrl ? [`The current board (a picture; open it to see the screen as it is now): ${j.boardUrl}${j.boardPhoneUrl ? `\nPhone: ${j.boardPhoneUrl}` : ""}\nAll boards: ${BOARDS_BASE} (index.md and boards.json list every screen's pictures).`] : [`No board exists for this screen yet. All boards, to match their look: ${BOARDS_BASE} (index.md and boards.json list every screen's pictures).`]),
  ].join("\n\n");
}

/**
 * The rules shared by every design prompt: KesherAI's style tokens, fonts, radii and spacing (generated from
 * apps/web/src/styles.css), the design principles (docs/DESIGN_PRINCIPLES.md), the sizes, RTL Hebrew, the in-chat view and
 * the page rules the connector enforces.
 *
 * @returns The text, sent once per prompt as the "ending" of the design outbox.
 */
export function designRules(): string {
  const vars = DESIGN_STYLE_VARS.map(([k, v]) => `  ${k}: ${v};`).join("\n");
  const f = DESIGN_STYLE_FONT;
  return [
    "KesherAI design rules (follow them exactly; the page must look like the rest of KesherAI):",
    `- Dark theme only. Put these CSS variables in :root and use only these colours:\n${vars}`,
    `- Font: ${f.family}; ${f.size} base, line-height ${f.lineHeight}; monospace text in "IBM Plex Mono", ui-monospace.`,
    "- Radii: cards 16px (var(--radius)), buttons and inputs 10px (var(--radius-sm)), pills 999px. Spacing on a 4px grid (4, 8, 12, 16, 18, 24); cards have 18px padding.",
    "- Cards: background var(--panel), 1px solid var(--border), no heavy shadows. Page background var(--bg). Layers get lighter as they rise (--bg, --panel, --panel-2, --raised).",
    "- Buttons: 36px high (44px on touch), padding 0 14px, background var(--panel-2), 1px solid var(--border-strong), 14px/500. The main action: background var(--accent), colour var(--accent-ink), no border, 600.",
    "- Pills/chips: inline-flex, padding 3px 10px, radius 999px, 1px solid var(--border-strong), background var(--panel-2), 12.5px; good = var(--good), warning = var(--warn), error = var(--bad); a status is never colour alone (add an icon or a word).",
    "- Inputs: background var(--panel-2), 1px solid var(--border-strong), radius 10px, 16px text on a phone; focus border var(--accent).",
    "- Calm and dense like a pro tool: no gradients behind content, no orange glow, no neon, no big hero images, no decorative blobs. Line icons or plain emoji only.",
    "",
    "Sizes: design for the phone at 390px wide first, and for the desktop at 1280px wide (with room for KesherAI's 264px sidebar on the right). One page with a media query; no horizontal scrolling; every touch target at least 44 x 44px on the phone.",
    "Hebrew first (RTL): <html dir=\"rtl\" lang=\"he\">, Hebrew text everywhere (English only for product names and code), logical CSS properties (margin-inline-*, inset-inline-*, text-align: start). Realistic Hebrew sample data (no lorem ipsum).",
    "Inside the chat: every KesherAI page also works as a card inside a chat message. After the full page, add a second section with id=\"in-chat\" and the heading \"בתוך הצ'אט\" that shows the same screen as a chat card (up to 560px wide, one column on the phone) with its main actions. Anything that does not need the model (changing a month, filtering, refreshing) acts by itself with a button, never by sending a chat message.",
    "",
    "Design principles (every line is a yes/no check):",
    DESIGN_PRINCIPLES_TEXT,
    "",
    "Page rules (KesherAI removes anything else):",
    "- One self-contained HTML page per variant: all CSS inline in a <style> tag. No JavaScript, no <script>, no event handlers, no iframes.",
    "- No external URLs at all: no web fonts, no CDN, no remote images. Images only as inline data:image (keep them small) or inline SVG.",
    `- At most ${DESIGN_LIMITS.htmlBytes / 1024} KB per call. One design, or two variants that differ in layout (not only colours); explain in notes what it does and why, in 3-6 short lines.`,
  ].join("\n");
}

/**
 * What a design agent gets through the connector tool: the task, the rules and how to send it back.
 *
 * @param item - The outbox item.
 * @param ending - The shared rules.
 * @param agent - The agent's letter.
 */
export function designAgentPrompt(item: AgentPromptItem, ending: string, agent: string): string {
  return [
    item.prompt,
    ending,
    `When done, call the KesherAI connector tool kesher_submit_design once per variant with title starting exactly "${item.title}", task_id "${item.id}", agent "${agent}", screen, kind, html and notes. Then stop.`,
  ].filter(Boolean).join("\n\n");
}

/**
 * One design of a batch pull through the tool (`kesher_next_design` with `count` above 1): the task, the rules and the
 * title and id to carry; each is sent with its own `kesher_submit_design` call.
 *
 * @param item - The outbox item.
 * @param ending - The shared rules.
 * @param agent - The agent's letter.
 */
export function designAgentBatchPrompt(item: AgentPromptItem, ending: string, agent: string): string {
  return [
    item.prompt,
    ending,
    `Send this design with its own kesher_submit_design call (once per variant): title starting exactly "${item.title}", task_id "${item.id}", agent "${agent}". Do not merge it with the other designs.`,
  ].filter(Boolean).join("\n\n");
}

/**
 * The prompt of the no-tools pull address (`/g/<secret>/<agent>/design`): the id line first, how to write the design in
 * the chat (title line, id line, notes, then one ```html block per variant), the task and the rules. The PC's Gemini reader
 * finds the design by its title or id line and saves it as a proposal.
 *
 * @param item - The outbox item.
 * @param ending - The shared rules.
 * @param agent - The agent's letter.
 */
export function designTextPrompt(item: AgentPromptItem, ending: string, agent: string): string {
  return [
    `${DESIGN_ID_LINE} ${item.id}`,
    `KesherAI design for agent ${agent}. No tool or connector is needed: do this design now and write it in this chat. Start with this line exactly:\n${item.title}\nthen the line "${DESIGN_ID_LINE} ${item.id}", then 3-6 lines of notes (what it does and why), then each variant as one complete HTML page in its own fenced code block (\`\`\`html … \`\`\`), the main page first.`,
    item.prompt,
    ending,
    `Reminder: the design starts with the line "${item.title}" and has one complete \`\`\`html block per variant (inline CSS only). Do not stop before it is complete.`,
  ].filter(Boolean).join("\n\n");
}

/**
 * What a design batch tells the agent once, before its tasks.
 *
 * @param count - How many tasks.
 * @param agent - The agent's letter.
 * @param format - "text" (written in the chat) or "tool" (one `kesher_submit_design` per variant).
 */
export function designBatchHowTo(count: number, agent: string, format: PullFormat): string {
  const each = "Design every task below fully and separately: no merging, no shortening, no placeholder pages.";
  return format === "text"
    ? `KesherAI design batch for agent ${agent}: ${count} designs. No tool or connector is needed. ${each} Write them all in this chat, one after another, each starting with its own title line and ${DESIGN_ID_LINE} line as given below.`
    : `${count} design tasks for agent ${agent}. ${each} Send each with kesher_submit_design (once per variant), carrying its title and task_id as given.`;
}

/**
 * `kesher_next_design`: up to `count` design tasks of the outbox, leased to the agent exactly as research prompts are
 * (the same agent gets its held tasks again; an expired lease returns the task). Design leases and done ids are the
 * state's `designLeases` / `designDone`, so a research pull never lets one go. Events carry `queue: "design"`.
 *
 * @param s - The hub's agent state.
 * @param agent - The checked agent letter.
 * @param now - Now (ms).
 * @param count - How many at most (1 to {@link AGENT_LIMITS.batchMax}).
 * @param format - "text" for the plain-text address, else the tool's prompt.
 * @returns The new state, the items (empty when nothing waits) and the events for the PC.
 */
export function pullDesigns(s: AgentHubState, agent: string, now: number, count: number, format: PullFormat = "tool"): { state: AgentHubState; items: PullItem[]; events: LeaseEvent[] } {
  const ob = s.outbox;
  const view: AgentHubState = { ...(ob ? { outbox: { ...ob, items: ob.designs ?? [], ending: ob.designEnding ?? "" } } : {}), leases: s.designLeases ?? {}, done: s.designDone ?? [] };
  const r = pullBatch(view, agent, now, count, format, (i, ending, n) => (format === "text" ? designTextPrompt(i, ending, agent) : n > 1 ? designAgentBatchPrompt(i, ending, agent) : designAgentPrompt(i, ending, agent)));
  return { state: { ...s, designLeases: r.state.leases, designDone: r.state.done }, items: r.items, events: r.events.map((e) => ({ ...e, queue: "design" as const })) };
}

/**
 * A design submission with a `task_id`: closes the lease and marks the design done. A live lease of another agent cannot
 * be closed; a call that names no agent closes the lease of whoever holds it (the design tool has no required agent).
 *
 * @param s - The hub's agent state.
 * @param id - The task id.
 * @param agent - The checked agent letter, if the call named one.
 * @param now - Now (ms).
 * @returns The new state and the `done` event, or an error in words.
 */
export function closeDesignLease(s: AgentHubState, id: string, agent: string | undefined, now: number): { state: AgentHubState; events: LeaseEvent[] } | { error: string } {
  const l: AgentLease | undefined = s.designLeases?.[id];
  if (l && l.until > now && agent && l.agent !== agent) return { error: `task_id "${id}" is leased to agent ${l.agent}, not ${agent}.` };
  const designLeases = { ...(s.designLeases ?? {}) };
  delete designLeases[id];
  const title = l?.title ?? s.outbox?.designs?.find((i) => i.id === id)?.title;
  const designDone = [...(s.designDone ?? []).filter((d) => d !== id), id].slice(-AGENT_LIMITS.doneKept);
  return { state: { ...s, designLeases, designDone }, events: [{ event: "done", queue: "design", agent: agent ?? l?.agent ?? "?", id, at: now, ...(title ? { title } : {}) }] };
}

/**
 * An agent's plain-text design address, from its research address (`…/g/<secret>/<agent>` → `…/design`).
 *
 * @param pullAddress - The research pull address ({@link pullUrl}).
 */
export function designPullUrl(pullAddress: string): string {
  return `${pullAddress.replace(/\/+$/, "")}/design`;
}

/**
 * The no-tools scheduled action of one agent for designs: one open of the link gives up to `n` design tasks, each written
 * in the chat (the PC's reader saves them as proposals).
 *
 * @param agent - The agent's letter.
 * @param url - The design address ({@link designPullUrl}).
 * @param n - How many tasks (1 to {@link AGENT_LIMITS.batchMax}; default 1).
 */
export function scheduleDesignPullPrompt(agent: string, url: string, n = 1): string {
  const count = Math.max(1, Math.min(AGENT_LIMITS.batchMax, Math.floor(n)));
  return [
    `Schedule this task: run it every day. Title each chat exactly: KesherAI design ${agent}.`,
    `Open this link: ${url}${count > 1 ? `?n=${count}` : ""} . It gives ${count > 1 ? `up to ${count} design tasks` : "a design task"}. Design each now, following its rules exactly, and write each in this chat as it says: its title line, its id line, the notes and one complete html code block per variant.`,
    `If the link says idle, reply only "idle".`,
  ].join(" ");
}

/**
 * The prompt Roee pastes into a Gemini chat that has the KesherAI connector on (the Designs tab's Copy button).
 *
 * @param agent - The agent's letter (default "A").
 * @param n - How many tasks at once (1 to 10, the hub tool's limit).
 */
export function manualDesignPrompt(agent = "A", n = 1): string {
  const count = Math.max(1, Math.min(10, Math.floor(n)));
  return [
    `Take ${count > 1 ? `${count} design tasks` : "a design task"} from KesherAI and design ${count > 1 ? "them" : "it"}.`,
    `Call the KesherAI connector tool kesher_next_design with agent "${agent}"${count > 1 ? ` and count ${count}` : ""}.`,
    `Design what it returns fully, following its rules exactly (KesherAI's colours, fonts, RTL Hebrew, the 390px phone, the desktop and the in-chat view).`,
    `Send each design with kesher_submit_design (once per variant) with its title and task_id exactly as given.`,
    `If it returns idle, reply only "idle".`,
  ].join(" ");
}
