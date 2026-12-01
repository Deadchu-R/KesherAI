/**
 * Closing research requests when their report arrives (the Gemini connector, a research agent's chat or the reader).
 * Pure functions: the reader (gemini-reader.ts) keeps the state. A request closes by the queue id in the report's title
 * ("KesherAI#<n> …") first, then by the connector's `research_id`, else by its topic text (case, marks and spacing
 * ignored), so a report whose title Gemini changed still closes its topic and the topic never returns to the queue.
 */
import type { QueueSaved } from "./research-queue.js";

/** Invisible direction and zero-width marks (Hebrew pages add them). Built from code points: they are invisible in source. */
const MARKS = new RegExp("[" + [[0x200b, 0x200f], [0x202a, 0x202e], [0x2066, 0x2069], [0xfeff, 0xfeff]].map(([a, b]) => String.fromCodePoint(a!) + "-" + String.fromCodePoint(b!)).join("") + "]", "g");

/** The part of a request this module reads. */
export interface OpenRequest {
  id: number;
  kind: "research" | "plan";
  title: string;
  topic: string;
  status: "asked" | "done";
}

/**
 * A title or topic for comparing: without the `KesherAI#<n>` id or the research prefix, direction marks and punctuation,
 * lower case, one space between words.
 *
 * @param s - The text.
 */
export function normalizeTopic(s: string): string {
  return s
    .replace(MARKS, "")
    .replace(/^\s*kesherai\s*#\d+\s*/i, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/**
 * The open research request a report answers.
 *
 * @param requests - The requests, by id.
 * @param report - The report's title, and the `research_id` it named, when it did.
 * @returns The request (never one already done, never a plan), or nothing.
 */
export function requestForReport<T extends OpenRequest>(requests: Readonly<Record<string, T>>, report: { title: string; researchId?: string }): T | undefined {
  const open = (r: T | undefined): T | undefined => (r && r.kind === "research" && r.status !== "done" ? r : undefined);
  const inTitle = /^\s*kesherai\s*#(\d{1,9})\b/i.exec(report.title.replace(MARKS, ""));
  const byId = (inTitle ? open(requests[inTitle[1]!]) : undefined) ?? (report.researchId && /^\d{1,9}$/.test(report.researchId) ? open(requests[report.researchId]) : undefined);
  if (byId) return byId;
  const t = normalizeTopic(report.title);
  if (t.length < 4) return undefined;
  return Object.values(requests).find((r) => open(r) && [r.topic, r.title].some((x) => normalizeTopic(x) === t));
}

/**
 * The request ids to close because their report already arrived: the ids a saved result names, the ids the research log
 * says they were asked by ("Asked by: KesherAI#<n>"), and open requests whose topic equals a saved result's title.
 *
 * @param requests - The requests, by id.
 * @param results - The saved results (their request id and title).
 * @param logText - The RESEARCH_LOG text (may be empty).
 * @returns The ids still open that were answered.
 */
export function answeredIds(requests: Readonly<Record<string, OpenRequest>>, results: ReadonlyArray<{ reqId?: number; title: string }>, logText: string): number[] {
  const ids = new Set<number>();
  for (const r of results) if (r.reqId !== undefined) ids.add(r.reqId);
  for (const m of logText.matchAll(/Asked by: KesherAI#(\d{1,9})/g)) ids.add(Number(m[1]));
  const out: number[] = [];
  for (const r of Object.values(requests)) {
    if (r.kind !== "research" || r.status === "done") continue;
    if (ids.has(r.id) || results.some((x) => requestForReport({ [r.id]: r }, { title: x.title }))) out.push(r.id);
  }
  return out;
}

/**
 * The queue after a request's report arrived: its lease is gone and it counts as submitted, so it never returns to
 * waiting (a lease that runs out would otherwise put it back).
 *
 * @param q - The queue state.
 * @param id - The request id.
 */
export function closeInQueue(q: QueueSaved, id: number): QueueSaved {
  const leases = { ...q.leases };
  delete leases[String(id)];
  return { ...q, leases, submitted: [...q.submitted.filter((x) => x !== id), id].slice(-200) };
}
