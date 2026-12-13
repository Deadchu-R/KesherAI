/**
 * Research results that Gemini sends to KesherAI through the hub's submit-only connector (docs/GEMINI_MCP.md).
 *
 * The flow: a Gemini research chat calls the MCP tool `kesher_submit_research` on the hub's Gemini address. The hub
 * checks the arguments here ({@link parseResearchSubmission}), packs them ({@link packResearch}: JSON, gzip, base64url,
 * cut into parts that fit one sealed envelope each), seals every part to the PC that made the address and queues them.
 * The PC opens the parts, puts them together ({@link unpackResearch}), checks them again with the same parser and runs
 * the Gemini reader's own save pipeline. Everything in a submission is untrusted data: it only ever becomes text in
 * files, never an instruction.
 *
 * Pure and runtime-neutral (Web Crypto, CompressionStream): the hub (a Cloudflare Worker) and the PC (Node) share it.
 */

/** Size limits of one submission (the tool's schema says the same numbers). */
export const RESEARCH_LIMITS = {
  /** The title. */
  titleChars: 200,
  /** The report, in Markdown (about 200 KB). */
  reportChars: 200_000,
  /** Sources, and each one's title and address. */
  sources: 60,
  sourceTitleChars: 300,
  urlChars: 1000,
  /** Tasks, and each one's text and "done when" check. */
  tasks: 30,
  taskChars: 500,
  checkChars: 500,
  /** The optional "Language and weight" part (docs/AGENTS.md, research rule). */
  weightChars: 20_000,
  /** The largest body of one report's call, in characters (also bounds what one packed report may unpack to). */
  bodyChars: 256 * 1024,
  /** Reports one batch call (`reports: […]`) may carry; each keeps the limits above. */
  batchReports: 5,
  /** The largest request body the hub reads on the Gemini address for a batch, in characters. */
  batchBodyChars: 600 * 1024,
  /** One packed part (base64url characters): sealed, it stays under the envelope's 16 K ciphertext limit. */
  partChars: 9000,
  /** The most parts one submission may take. */
  parts: 40,
} as const;

/** One task Gemini proposes: its size, what to build and how to know it is done. */
export interface ResearchTaskIn {
  size: "S" | "M" | "L";
  task: string;
  done_check: string;
}

/** One submission, checked (the tool's argument names). */
export interface ResearchSubmission {
  title: string;
  report_markdown: string;
  sources: Array<{ title: string; url: string }>;
  tasks: ResearchTaskIn[];
  language_and_weight?: string;
  /** The research agents' prompt id (`kesher_next_research`), to close its lease (research-agents.ts). */
  research_id?: string;
  /** The research agent's letter (A–H) that pulled it. */
  agent?: string;
}

/** One report's fields (JSON Schema properties), with the limits above: the single call's and each batch entry's. */
const REPORT_PROPERTIES = {
  title: { type: "string", description: `The research's title (up to ${RESEARCH_LIMITS.titleChars} characters).`, maxLength: RESEARCH_LIMITS.titleChars },
  report_markdown: { type: "string", description: `The whole report in Markdown (up to ${RESEARCH_LIMITS.reportChars} characters).`, maxLength: RESEARCH_LIMITS.reportChars },
  sources: {
    type: "array",
    description: "The public sources the report used.",
    maxItems: RESEARCH_LIMITS.sources,
    items: { type: "object", properties: { title: { type: "string", maxLength: RESEARCH_LIMITS.sourceTitleChars }, url: { type: "string", description: "An http(s) address.", maxLength: RESEARCH_LIMITS.urlChars } }, required: ["title", "url"], additionalProperties: false },
  },
  tasks: {
    type: "array",
    description: "Concrete, buildable tasks from the report: size S (an hour), M (a day) or L (several days), the task in one sentence, and how to check it is done.",
    maxItems: RESEARCH_LIMITS.tasks,
    items: {
      type: "object",
      properties: { size: { type: "string", enum: ["S", "M", "L"] }, task: { type: "string", maxLength: RESEARCH_LIMITS.taskChars }, done_check: { type: "string", maxLength: RESEARCH_LIMITS.checkChars } },
      required: ["size", "task", "done_check"],
      additionalProperties: false,
    },
  },
  language_and_weight: { type: "string", description: "Optional: for each part, the language or runtime that runs fastest and lightest on the PC, the gain, the cost and what to measure first.", maxLength: RESEARCH_LIMITS.weightChars },
  research_id: { type: "string", description: "Only when kesher_next_research gave the prompt: its research_id.", maxLength: 64 },
  agent: { type: "string", description: "Only when kesher_next_research gave the prompt: the agent letter (A-H) that asked for it.", maxLength: 1 },
} as const;

/** One report's required fields. */
const REPORT_REQUIRED = ["title", "report_markdown", "sources", "tasks"] as const;

/**
 * The MCP tool's input schema (JSON Schema), with the limits above: one report's fields, or `reports` with up to
 * {@link RESEARCH_LIMITS.batchReports} of them (a batch in one call, one approval). Which one is checked by
 * {@link parseResearchCall} (no `anyOf`: not every MCP client reads it), so nothing is listed as required here.
 */
export const RESEARCH_INPUT_SCHEMA = {
  type: "object",
  description: `Either one report (title, report_markdown, sources, tasks, …) or a batch: reports with up to ${RESEARCH_LIMITS.batchReports} full reports (and agent once). Not both.`,
  properties: {
    ...REPORT_PROPERTIES,
    reports: {
      type: "array",
      description: `A batch (kesher_next_research with count): one entry per research, each its own full report (no merging, no shortening), up to ${RESEARCH_LIMITS.batchReports}. Each entry has research_id, title, report_markdown, sources and tasks.`,
      maxItems: RESEARCH_LIMITS.batchReports,
      items: { type: "object", properties: REPORT_PROPERTIES, required: REPORT_REQUIRED, additionalProperties: false },
    },
  },
  additionalProperties: false,
} as const;

/** Control characters other than tab and new line (they never belong in a report). */
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f]/g;

const line = (v: string): string => v.replace(CONTROL, " ").replace(/\s+/g, " ").trim();

/** A safe source address: http or https only, no credentials, at most {@link RESEARCH_LIMITS.urlChars}. */
function cleanUrl(v: unknown): string | undefined {
  if (typeof v !== "string" || v.length > RESEARCH_LIMITS.urlChars) return undefined;
  try {
    const u = new URL(v.trim());
    if ((u.protocol !== "https:" && u.protocol !== "http:") || u.username || u.password) return undefined;
    return u.toString();
  } catch {
    return undefined;
  }
}

/**
 * Checks a submission's arguments: the required fields, their types and every limit. Nothing is cut silently; a text
 * that is too long is an error in words, so the model can shorten it and call again.
 *
 * @param x - The tool's arguments (untrusted).
 * @returns The checked submission (one-line titles, control characters removed), or an error in words.
 */
export function parseResearchSubmission(x: unknown): { ok: true; value: ResearchSubmission } | { ok: false; error: string } {
  const bad = (error: string) => ({ ok: false as const, error });
  if (!x || typeof x !== "object" || Array.isArray(x)) return bad("The arguments must be an object.");
  const a = x as Record<string, unknown>;
  const known = new Set(["title", "report_markdown", "sources", "tasks", "language_and_weight", "research_id", "agent"]);
  const extra = Object.keys(a).find((k) => !known.has(k));
  if (extra) return bad(`Unknown field "${extra.slice(0, 40)}".`);
  if (typeof a.title !== "string" || !line(a.title)) return bad("title is needed (a short text).");
  if (a.title.length > RESEARCH_LIMITS.titleChars) return bad(`title is longer than ${RESEARCH_LIMITS.titleChars} characters.`);
  if (typeof a.report_markdown !== "string" || !a.report_markdown.trim()) return bad("report_markdown is needed (the whole report).");
  if (a.report_markdown.length > RESEARCH_LIMITS.reportChars) return bad(`report_markdown is longer than ${RESEARCH_LIMITS.reportChars} characters; shorten it and call again.`);
  if (!Array.isArray(a.sources)) return bad("sources must be a list of {title, url} (it may be empty).");
  if (a.sources.length > RESEARCH_LIMITS.sources) return bad(`At most ${RESEARCH_LIMITS.sources} sources.`);
  const sources: ResearchSubmission["sources"] = [];
  for (const [i, s] of a.sources.entries()) {
    const o = (s && typeof s === "object" ? s : {}) as Record<string, unknown>;
    const url = cleanUrl(o.url);
    if (!url) return bad(`sources[${i}].url must be an http(s) address.`);
    const title = typeof o.title === "string" ? line(o.title) : "";
    if (title.length > RESEARCH_LIMITS.sourceTitleChars) return bad(`sources[${i}].title is longer than ${RESEARCH_LIMITS.sourceTitleChars} characters.`);
    sources.push({ title: title || url, url });
  }
  if (!Array.isArray(a.tasks)) return bad("tasks must be a list of {size, task, done_check} (it may be empty).");
  if (a.tasks.length > RESEARCH_LIMITS.tasks) return bad(`At most ${RESEARCH_LIMITS.tasks} tasks.`);
  const tasks: ResearchTaskIn[] = [];
  for (const [i, t] of a.tasks.entries()) {
    const o = (t && typeof t === "object" ? t : {}) as Record<string, unknown>;
    if (o.size !== "S" && o.size !== "M" && o.size !== "L") return bad(`tasks[${i}].size must be S, M or L.`);
    const task = typeof o.task === "string" ? line(o.task) : "";
    const check = typeof o.done_check === "string" ? line(o.done_check) : "";
    if (!task) return bad(`tasks[${i}].task is needed.`);
    if (task.length > RESEARCH_LIMITS.taskChars || check.length > RESEARCH_LIMITS.checkChars) return bad(`tasks[${i}] is too long (task ${RESEARCH_LIMITS.taskChars}, done_check ${RESEARCH_LIMITS.checkChars} characters).`);
    tasks.push({ size: o.size, task, done_check: check });
  }
  let weight: string | undefined;
  if (a.language_and_weight !== undefined) {
    if (typeof a.language_and_weight !== "string") return bad("language_and_weight must be a text.");
    if (a.language_and_weight.length > RESEARCH_LIMITS.weightChars) return bad(`language_and_weight is longer than ${RESEARCH_LIMITS.weightChars} characters.`);
    weight = a.language_and_weight.replace(CONTROL, " ").trim() || undefined;
  }
  if (a.research_id !== undefined && (typeof a.research_id !== "string" || !/^[\w-]{1,64}$/.test(a.research_id))) return bad("research_id must be the id kesher_next_research gave.");
  if (a.agent !== undefined && (typeof a.agent !== "string" || !/^[A-Ha-h]$/.test(a.agent.trim()))) return bad("agent must be one letter, A to H.");
  const lease = { ...(typeof a.research_id === "string" ? { research_id: a.research_id } : {}), ...(typeof a.agent === "string" ? { agent: a.agent.trim().toUpperCase() } : {}) };
  return {
    ok: true,
    value: { title: line(a.title), report_markdown: a.report_markdown.replace(CONTROL, " ").trim(), sources, tasks, ...(weight ? { language_and_weight: weight } : {}), ...lease },
  };
}

/** A checked `kesher_submit_research` call: one report, or a batch with each entry checked on its own. */
export type ResearchCall =
  | { ok: true; single: ResearchSubmission }
  | { ok: true; batch: Array<{ ok: true; value: ResearchSubmission } | { ok: false; error: string; research_id?: string; title?: string }> }
  | { ok: false; error: string };

/**
 * Checks a `kesher_submit_research` call: today's single report ({@link parseResearchSubmission}), or `reports: […]`
 * (up to {@link RESEARCH_LIMITS.batchReports}) with an optional top-level `agent` that each entry without its own
 * takes. Each entry is checked on its own, with every per-report limit, so one bad entry does not stop the others.
 *
 * @param x - The tool's arguments (untrusted).
 * @returns The single report, the batch's entries (each checked or an error in words), or an error for the whole call.
 */
export function parseResearchCall(x: unknown): ResearchCall {
  if (!x || typeof x !== "object" || Array.isArray(x)) return { ok: false, error: "The arguments must be an object." };
  const a = x as Record<string, unknown>;
  if (!("reports" in a)) {
    const one = parseResearchSubmission(a);
    return one.ok ? { ok: true, single: one.value } : one;
  }
  const extra = Object.keys(a).find((k) => k !== "reports" && k !== "agent");
  if (extra) return { ok: false, error: `Send either one report's fields or reports (with agent), not both: "${extra.slice(0, 40)}" is not allowed next to reports.` };
  if (!Array.isArray(a.reports) || !a.reports.length) return { ok: false, error: "reports must be a list of reports (at least one)." };
  if (a.reports.length > RESEARCH_LIMITS.batchReports) return { ok: false, error: `At most ${RESEARCH_LIMITS.batchReports} reports in one call; send the rest in another call.` };
  if (a.agent !== undefined && (typeof a.agent !== "string" || !/^[A-Ha-h]$/.test(a.agent.trim()))) return { ok: false, error: "agent must be one letter, A to H." };
  const batch = a.reports.map((r, i) => {
    const o = r && typeof r === "object" && !Array.isArray(r) ? (r as Record<string, unknown>) : undefined;
    const one = parseResearchSubmission(o && a.agent !== undefined && o.agent === undefined ? { ...o, agent: a.agent } : (o ?? r));
    if (one.ok) return one;
    const id = typeof o?.research_id === "string" && /^[\w-]{1,64}$/.test(o.research_id) ? o.research_id : undefined;
    const title = typeof o?.title === "string" ? line(o.title).slice(0, RESEARCH_LIMITS.titleChars) : undefined;
    return { ok: false as const, error: `reports[${i}]: ${one.error}`, ...(id ? { research_id: id } : {}), ...(title ? { title } : {}) };
  });
  return { ok: true, batch };
}

/** One S/M/L task a finished report gives: the task itself and how to check that it is done. */
export interface ReportGeneratedTask {
  /** S (quick), M (a few hours) or L (bigger). */
  size: "S" | "M" | "L";
  /** The task as the report writes it. */
  task: string;
  /** The acceptance check ("" when the report gives none). */
  done_check: string;
}

/** A report task line: an optional number or id, a bullet or bold size, then the task (`- S: …`, `**M** — …`). */
const TASK_LINE = /^(?:\d+[.)]\s*)?(?:[-*•]\s*)?(?:T\d+\s*[:.)]\s*)?(?:\*\*|__)?\s*\[?([SML])\]?\s*(?:\*\*|__)?\s*[:\-—–]\s*(.+)$/;
/** The check in parentheses at the end of a task line: `(done when: …)`, `(how to check: …)`. */
const TASK_PAREN = /\s*\((?:done when|how to check(?: it is done)?|acceptance|check)\s*:\s*([^)]+)\)\s*[.!]?\s*$/i;
/** The check after a dash at the end of a task line: `— How to check: …`, `- done when: …`. */
const TASK_DASH = /\s*[—–-]\s*(?:how to check(?: it is done)?|done when|acceptance|check)\s*:\s*(.+)$/i;

/**
 * The S/M/L tasks with their verification checks for a completed research report: the submission's own
 * `tasks` when it carries them (the structured field, already checked), else the report's own task lines
 * (`- S: task (done when: check)`, `S — task — How to check: check`, numbered or bold), so a report
 * without the structured field still gives runnable inbox work.
 *
 * @param sub - The checked submission (the value of {@link parseResearchSubmission}).
 * @returns At most {@link RESEARCH_LIMITS.tasks} tasks, in the report's order, each with its check.
 */
export function tasksFromReport(sub: ResearchSubmission): ReportGeneratedTask[] {
  const given = sub.tasks.filter((t) => t.task.trim());
  if (given.length) {
    return given.slice(0, RESEARCH_LIMITS.tasks).map((t) => ({
      size: t.size,
      task: line(t.task).trim().slice(0, RESEARCH_LIMITS.taskChars),
      done_check: line(t.done_check).trim().slice(0, RESEARCH_LIMITS.checkChars),
    }));
  }
  const out: ReportGeneratedTask[] = [];
  const seen = new Set<string>();
  for (const raw of sub.report_markdown.split("\n")) {
    const m = TASK_LINE.exec(line(raw).trim());
    if (!m) continue;
    let rest = m[2]!.trim();
    let done = "";
    const paren = TASK_PAREN.exec(rest);
    const dash = paren ? undefined : TASK_DASH.exec(rest);
    const hit = paren ?? dash;
    if (hit) {
      done = hit[1]!.trim();
      rest = rest.slice(0, hit.index).trim();
    }
    rest = rest.replace(/[*_`]/g, " ").replace(/\s+/g, " ").trim().slice(0, RESEARCH_LIMITS.taskChars);
    if (!rest || seen.has(rest.toLowerCase())) continue;
    seen.add(rest.toLowerCase());
    out.push({ size: m[1] as ReportGeneratedTask["size"], task: rest, done_check: done.slice(0, RESEARCH_LIMITS.checkChars) });
    if (out.length >= RESEARCH_LIMITS.tasks) break;
  }
  return out;
}

/**
 * The key a submission is deduplicated by: SHA-256 of its title (lower case, one line) and its report.
 *
 * @param s - The checked submission.
 * @returns 64 hex characters.
 */
export async function researchKey(s: Pick<ResearchSubmission, "title" | "report_markdown">): Promise<string> {
  const bytes = new TextEncoder().encode(`${s.title.toLowerCase()}\n${s.report_markdown}`);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
}

function toB64url(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromB64url(s: string): Uint8Array {
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/"));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function through(bytes: Uint8Array, stream: CompressionStream | DecompressionStream): Promise<Uint8Array> {
  const source = new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(bytes);
      c.close();
    },
  });
  const out = new Response(source.pipeThrough(stream as unknown as ReadableWritablePair<Uint8Array, Uint8Array>));
  return new Uint8Array(await out.arrayBuffer());
}

/**
 * Packs any JSON value for sealing: JSON, gzip, base64url, cut into parts of {@link RESEARCH_LIMITS.partChars}. The
 * Gemini connector's two tools (research here, designs in design-submit.ts) share it.
 *
 * @param value - The value (a checked submission).
 * @returns The parts in order (at most {@link RESEARCH_LIMITS.parts}), or undefined when it would take more.
 */
export async function packJson(value: unknown): Promise<string[] | undefined> {
  const packed = toB64url(await through(new TextEncoder().encode(JSON.stringify(value)), new CompressionStream("gzip")));
  const parts: string[] = [];
  for (let i = 0; i < packed.length; i += RESEARCH_LIMITS.partChars) parts.push(packed.slice(i, i + RESEARCH_LIMITS.partChars));
  return parts.length <= RESEARCH_LIMITS.parts ? parts : undefined;
}

/**
 * Puts packed parts together again and parses the JSON (not checked: the caller runs its own parser on it).
 *
 * @param parts - The parts in order.
 * @param maxBytes - The most bytes the unpacked JSON may have (a gzip bomb stops here).
 * @returns The parsed value, or undefined when the parts are broken or too big.
 */
export async function unpackJson(parts: readonly string[], maxBytes: number): Promise<unknown> {
  try {
    if (!parts.length || parts.length > RESEARCH_LIMITS.parts || parts.some((p) => !/^[\w-]+$/.test(p) || p.length > RESEARCH_LIMITS.partChars)) return undefined;
    const bytes = await through(fromB64url(parts.join("")), new DecompressionStream("gzip"));
    if (bytes.length > maxBytes) return undefined;
    return JSON.parse(new TextDecoder().decode(bytes)) as unknown;
  } catch {
    return undefined;
  }
}

/**
 * Packs a checked submission for sealing ({@link packJson}).
 *
 * @param s - The checked submission.
 * @returns The parts in order (at most {@link RESEARCH_LIMITS.parts}), or undefined when it would take more.
 */
export async function packResearch(s: ResearchSubmission): Promise<string[] | undefined> {
  return packJson(s);
}

/**
 * Puts packed parts together again and checks the result with {@link parseResearchSubmission}.
 *
 * @param parts - The parts in order.
 * @returns The submission, or undefined when the parts are broken, too big or not a valid submission.
 */
export async function unpackResearch(parts: readonly string[]): Promise<ResearchSubmission | undefined> {
  // A gzip bomb stops at four times the body the hub read: the checked JSON is never bigger.
  const x = await unpackJson(parts, RESEARCH_LIMITS.bodyChars * 4);
  if (x === undefined) return undefined;
  const r = parseResearchSubmission(x);
  return r.ok ? r.value : undefined;
}
