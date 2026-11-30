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
import { RESEARCH_ID_LINE } from "@kesher/shared";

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
