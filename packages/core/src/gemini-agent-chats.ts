/**
 * The research agents' scheduled chats, read without tools (docs/GEMINI_MCP.md, "Research agents"; 30.11).
 *
 * Gemini's scheduled actions run without custom MCP connectors, so an agent ("KesherAI agent A" … "H") opens its plain-
 * text pull address on the hub, does the research and writes the whole report in its chat. Each report starts with the
 * line `KesherAI#<n> <title>` and the line `KESHER-RESEARCH-ID: <n>` (agentTextPrompt in shared research-agents.ts).
 * The Gemini reader opens these chats (read-only; nothing is typed) and this module finds the reports in a page's text.
 *
 * Pure: gemini-reader.ts opens the page, saves each report and marks its lease done.
 */
import { DESIGN_ID_LINE, DESIGN_TITLE_PREFIX, RESEARCH_ID_LINE } from "@kesher/shared";

/** One report found in an agent's chat. */
export interface AgentReport {
  /** The research's prompt id (the `n` of `KesherAI#<n>`, also its research id). */
  id: number;
  /** The report's title line (`KesherAI#<n> <topic>`), or `KesherAI#<n>` when only the id line was written. */
  title: string;
  /** The report's text, from its first line to the next report (or the next run's prompt). */
  report: string;
}

/** A title line: `KesherAI#<n> …`, maybe as a markdown heading or in bold. */
const TITLE_LINE = /^(?:#{1,6}\s*)?(?:\*\*|__)?\s*(kesherai#(\d{1,6})\b[^\n]*?)\s*(?:\*\*|__)?\s*$/i;
/** The id line: `KESHER-RESEARCH-ID: <n>`, maybe in bold or code. */
const ID_LINE = new RegExp(`^[*_\`\\s]*${RESEARCH_ID_LINE.replace(/[-:]/g, "\\$&")}\\s*(\\d{1,6})\\b`, "i");
/** The start of the agents' own scheduled prompt (a new run's user message in the same chat). */
const RUN_PROMPT = /^(?:schedule this task:|open this link:)/i;

/**
 * The reports in an agent chat's text. A report starts at a line that starts with `KesherAI#<n>` or at an id line, and
 * runs until the next report with another id, or the next run's prompt. Lines equal to a sidebar chat title are not
 * starts (the page text holds the chat list too). One report per id: the longest wins (a short "I opened the link"
 * note before the report is dropped).
 *
 * @param text - The chat page's text (scrubbed).
 * @param labels - The sidebar's chat titles, lower case.
 * @returns The reports, in page order.
 */
export function agentReports(text: string, labels: ReadonlySet<string> = new Set()): AgentReport[] {
  const lines = text.split(/\r?\n/);
  const found: Array<{ id: number; title?: string; from: number; to: number }> = [];
  let cur: (typeof found)[number] | undefined;
  const close = (i: number) => {
    if (cur) cur.to = i;
    cur = undefined;
  };
  for (const [i, raw] of lines.entries()) {
    const line = raw.trim();
    if (RUN_PROMPT.test(line)) {
      close(i);
      continue;
    }
    const t = TITLE_LINE.exec(line);
    const idm = t ? undefined : ID_LINE.exec(line);
    const id = t ? Number(t[2]) : idm ? Number(idm[1]) : undefined;
    if (id === undefined || (t && labels.has(line.toLowerCase()))) continue;
    // The same research again (its id line under its title, or a repeated mention): still the same report.
    if (cur && cur.id === id) {
      if (t && !cur.title) cur.title = t[1]!.trim();
      continue;
    }
    close(i);
    cur = { id, ...(t ? { title: t[1]!.trim() } : {}), from: i, to: lines.length };
    found.push(cur);
  }
  const best = new Map<number, AgentReport & { at: number }>();
  for (const f of found) {
    const report = lines.slice(f.from, f.to).join("\n").trim();
    const prev = best.get(f.id);
    if (!prev || report.length > prev.report.length) best.set(f.id, { id: f.id, title: f.title ?? prev?.title ?? `KesherAI#${f.id}`, report, at: f.from });
  }
  return [...best.values()].sort((a, b) => a.at - b.at).map(({ at: _at, ...r }) => r);
}

/** One design found in an agent's chat. */
export interface AgentDesign {
  /** The design task's id (the `<id>` of `KesherAI-D#<id>`, also its `task_id`). */
  id: string;
  /** The title line (`KesherAI-D#<id> <screen>`). */
  title: string;
  /** The notes written between the id line and the first page. */
  notes: string;
  /** Each variant's HTML page, main page first (unsanitized: the proposal store sanitizes it). */
  pages: string[];
}

/** A design's title line: `KesherAI-D#<id> …`, maybe as a heading or in bold. */
const DESIGN_TITLE_LINE = /^(?:#{1,6}\s*)?(?:\*\*|__)?\s*(kesherai-d#([\w-]{1,64})\b[^\n]*?)\s*(?:\*\*|__)?\s*$/i;
/** The design id line. */
const DESIGN_ID = new RegExp(`^[*_\`\\s]*${DESIGN_ID_LINE.replace(/[-:]/g, "\\$&")}\\s*([\\w-]{1,64})`, "i");
/** A fenced block's start and end. */
const FENCE = /^\s*```/;

/**
 * The designs in an agent chat's text (the no-tools design pull, `/g/<secret>/<agent>/design`): a title line
 * `KesherAI-D#<id> …` (or the id line), notes, then one fenced ```html block per variant. A design runs until the next
 * design or the next run's prompt. One design per id: the one with the most pages (then the longest) wins. A design with
 * no page is not one.
 *
 * @param text - The chat page's text (scrubbed).
 * @param labels - The sidebar's chat titles, lower case (a line equal to one is not a start).
 * @returns The designs, in page order.
 */
export function agentDesigns(text: string, labels: ReadonlySet<string> = new Set()): AgentDesign[] {
  const lines = text.split(/\r?\n/);
  const found: Array<{ id: string; title?: string; notes: string[]; pages: string[]; at: number }> = [];
  let cur: (typeof found)[number] | undefined;
  let block: string[] | undefined;
  /** True while a page runs without a fence (the page text shows code blocks as plain lines): it ends at `</html>`. */
  let bare = false;
  for (const [i, raw] of lines.entries()) {
    const line = raw.trim();
    if (block) {
      if (bare ? /<\/html>/i.test(raw) : FENCE.test(raw)) {
        if (bare) block.push(raw);
        bare = false;
        const html = block.join("\n").trim();
        if (cur && /<(?:!doctype|html|body|div|main|section|style|svg)\b/i.test(html)) cur.pages.push(html);
        block = undefined;
      } else block.push(raw);
      continue;
    }
    if (RUN_PROMPT.test(line)) {
      cur = undefined;
      continue;
    }
    const t = DESIGN_TITLE_LINE.exec(line);
    const idm = t ? undefined : DESIGN_ID.exec(line);
    const id = t ? t[2]! : idm?.[1];
    if (id !== undefined && !(t && labels.has(line.toLowerCase()))) {
      if (cur && cur.id === id) {
        if (t && !cur.title) cur.title = t[1]!.trim();
      } else {
        cur = { id, ...(t ? { title: t[1]!.trim() } : {}), notes: [], pages: [], at: i };
        found.push(cur);
      }
      continue;
    }
    if (FENCE.test(raw) && /^\s*```\s*(?:html|xml)?\s*$/i.test(raw)) {
      block = [];
      continue;
    }
    if (cur && /^<(?:!doctype html|html)\b/i.test(line)) {
      block = [raw];
      bare = !/<\/html>/i.test(raw);
      if (!bare) {
        cur.pages.push(raw.trim());
        block = undefined;
      }
      continue;
    }
    if (cur && !cur.pages.length && line) cur.notes.push(line);
  }
  const best = new Map<string, (typeof found)[number]>();
  for (const f of found) {
    const prev = best.get(f.id);
    const size = (x: typeof f) => x.pages.length * 1e7 + x.pages.reduce((n, p) => n + p.length, 0);
    if (f.pages.length && (!prev || size(f) > size(prev))) best.set(f.id, { ...f, title: f.title ?? prev?.title });
  }
  return [...best.values()].sort((a, b) => a.at - b.at).map((f) => ({ id: f.id, title: f.title ?? `${DESIGN_TITLE_PREFIX}${f.id}`, notes: f.notes.join("\n").slice(0, 4000), pages: f.pages }));
}
