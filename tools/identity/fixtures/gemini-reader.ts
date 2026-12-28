/**
 * MD6.1 (docs/RUST_TASKS.md): a recording of what the Gemini research reader asks (pages, clicks, the model) and what
 * it writes (files, notices, inbox items), as the TypeScript does it today. Made-up chat pages, a scripted model and a
 * clock of the recording's own, in temporary folders: no browser, model or network.
 *
 * Writes `gemini-reader.jsonl`; `packages/core/src/gemini-reader.scenarios.test.ts` holds it to the TypeScript. One
 * line per story, each a list of steps with what was asked, what came back and the files changed by the step (a text
 * file that only grew: what was added; a JSON file: the top keys that changed).
 * Regenerate: `node --conditions=source --import tsx tools/identity/fixtures/gemini-reader.ts`.
 *
 * Host calls (what a port of this part must be given):
 * - The browser: read a page, open a tab, click a numbered element, scroll, read again, close; whether it is there.
 * - The model (CPU, else GPU): the system text, the user text and the answer's schema.
 * - Files: the reader's state, the project's research folder, research log, work list and plan suggestions.
 * - The clock and waits, new random ids, a notice, the inbox item, the task queue and the privacy scan.
 */
import { realpathSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { GEMINI_HOME, GeminiReader, readerTools, RESEARCH_DOC, type ReaderDeps, type ReaderTab } from "../../../packages/core/src/gemini-reader.js";
import type { AskJson } from "../../../packages/core/src/tool-router.js";
import type { PageRead } from "../../../packages/core/src/travel/site-read.js";
import { writeGolden } from "../golden.mjs";

process.env.TZ = "UTC";
type Obj = Record<string, unknown>;
const T0 = Date.UTC(2026, 11, 28, 12, 0, 0);
const HOUR = 3_600_000;
const top = realpathSync(await mkdtemp(join(tmpdir(), "gemini-reader-")));

const chatLink = (n: number, id: string, title: string) => `${n}: link "${title}" → https://gemini.google.com/app/${id}`;
const home = (...chats: Array<[string, string]>): PageRead => ({ url: GEMINI_HOME, title: "Gemini", text: "", elements: chats.map(([id, t], i) => chatLink(i + 1, id, t)) });
const page = (text: string, elements: string[] = []): PageRead => ({ url: `${GEMINI_HOME}/x`, title: "Gemini", text, elements });
const chat = (msg: string, answer: string, side: Array<[string, string]> = []): PageRead =>
  page(`Gemini\nNew chat\nRecent\n${side.map(([, t]) => t).join("\n")}\nYou said\n${msg}\nGemini said\n${answer}\nGemini can make mistakes, so double-check it`, side.map(([id, t], i) => chatLink(i + 1, id, t)));
const LONG = "Findings about example paper boats. ".repeat(12) + "See https://example.org/a and https://example.org/b.";
const at = (id: string) => `${GEMINI_HOME}/${id}`;

async function files(dir: string): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const e of await readdir(dir, { withFileTypes: true, recursive: true })) {
    if (!e.isFile()) continue;
    const path = join(e.parentPath, e.name);
    out.set(relative(dir, path).replace(/\\/g, "/"), await readFile(path, "utf8").catch(() => ""));
  }
  return new Map([...out].sort(([a], [b]) => (a < b ? -1 : 1)));
}
const object = (text: string): Obj | undefined => {
  try {
    const v = JSON.parse(text) as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : undefined;
  } catch {
    return undefined;
  }
};
function changes(before: Map<string, string>, after: Map<string, string>): Obj | undefined {
  const out: Obj = {};
  for (const [name, text] of after) {
    const old = before.get(name);
    if (old === text) continue;
    const a = old === undefined ? undefined : object(old);
    const b = object(text);
    if (a && b) out[name] = { keys: Object.fromEntries([...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k])).map((k) => [k, b[k] ?? "<removed>"])) };
    else if (old !== undefined && text.startsWith(old)) out[name] = { added: text.slice(old.length) };
    else out[name] = b ?? text;
  }
  for (const name of before.keys()) if (!after.has(name)) out[name] = "<deleted>";
  return Object.keys(out).length ? out : undefined;
}

const TASKS = { tasks: [{ title: "Fold an example boat", size: "M", category: "example" }, { title: "Fold an example boat", size: "S", category: "again" }, { title: "# Test the boat", size: "S", category: "tests" }] };
const ITEMS = { items: [{ title: "Boats first", category: "example", size: "M", why: "Unblocks the sail" }, { title: "Then the sail", category: "design", size: "S", why: "Cheap" }] };

interface Story {
  step: (why: string, act: () => unknown) => Promise<void>;
  reader: GeminiReader;
  reads: Record<string, PageRead | undefined>;
  root: string;
  proj: string;
  later: (ms: number) => void;
}
const lines: Obj[] = [];
let stories = 0;
async function story(name: string, o: { over?: Partial<ReaderDeps>; noTarget?: boolean; reads?: Record<string, PageRead | undefined> }, run: (s: Story) => Promise<void>): Promise<void> {
  const root = join(top, `story${++stories}`);
  const proj = join(root, "proj");
  await mkdir(join(proj, "docs"), { recursive: true });
  await writeFile(join(proj, "docs", "WORK_LIST.md"), "# Work list\n\n## A\n\n- one\n\n## B\n\n- two\n");
  const reads = o.reads ?? {};
  let calls: unknown[] = [];
  let now = T0;
  const ask: AskJson = async (system, user, schema) => {
    calls.push({ model: { system, user, schema } });
    const props = (schema as { properties?: Obj }).properties ?? {};
    return JSON.stringify("tasks" in props ? TASKS : "items" in props ? ITEMS : {});
  };
  const reader = new GeminiReader({
    file: join(root, "gemini-reader.json"), dataDir: root, pane: () => true,
    read: async (url) => {
      calls.push({ read: url });
      const p = reads[url];
      return p && p.url === at("x") ? { ...p, url } : p;
    },
    probeDelayMs: 0, loadWaitMs: 0, answerWaitMs: 0,
    cpuAsk: () => ask, gpuAsk: () => undefined,
    notify: (title, body, more) => void calls.push({ notice: { title, body, ...more } }),
    record: async (item) => void calls.push({ inbox: item }),
    log: (line) => void calls.push({ log: line }),
    now: () => now,
    ...o.over,
  });
  const steps: Obj[] = [];
  let before = await files(root);
  const step = async (why: string, act: () => unknown) => {
    calls = [];
    let out: Obj;
    try {
      out = { result: (await act()) ?? null };
    } catch (e) {
      out = { error: (e as Error).message };
    }
    // Saves the step left running.
    let after = await files(root);
    for (let quiet = 0; quiet < 4; ) {
      await new Promise((r) => setTimeout(r, 20));
      const next = await files(root);
      quiet = JSON.stringify([...next]) === JSON.stringify([...after]) ? quiet + 1 : 0;
      after = next;
    }
    const changed = changes(before, after);
    before = after;
    steps.push({ why, ...out, ...(calls.length ? { calls } : {}), ...(changed ? { files: changed } : {}) });
  };
  await step("switch it on", () => reader.configure({ on: true, ...(o.noTarget ? {} : { targetDir: proj }) }));
  await run({ step, reader, reads, root, proj, later: (ms) => (now += ms) });
  lines.push({ story: name, pages: o.reads ? structuredClone(o.reads) : {}, steps });
}

const side: Array<[string, string]> = [["abc123", "KesherAI research: Paper boats"], ["zzz999", "Dinner ideas"]];
await story("a research chat", { reads: { [GEMINI_HOME]: home(...side), [at("abc123")]: page(LONG), [at("zzz999")]: page("Just a chat about dinner for the week.") } }, async (s) => {
  await s.step("first run", () => s.reader.runNow());
  await s.step("nothing new", () => s.reader.runNow());
  s.later(HOUR);
  s.reads[at("abc123")] = page(`${LONG}\nSecond day: new findings about example sails. ${"More about sails. ".repeat(20)}`);
  await s.step("the chat grew", () => s.reader.runNow());
  await s.step("the chats as listed", () => s.reader.chatList());
  await s.step("mark one to keep", () => s.reader.markChat("abc123", "keep"));
  await s.step("a wrong mark", () => s.reader.markChat("abc123", "no"));
  await s.step("the status tool", () => readerTools(s.reader)[0]!.run({}, {} as never));
  await s.step("every report's links", () => s.reader.allReportLinks());
});

await story("still writing, then signed out", { reads: { [GEMINI_HOME]: home(side[0]!), [at("abc123")]: page("Researching…", ['4: button "Stop response"']) } }, async (s) => {
  await s.step("still writing", () => s.reader.runNow());
  s.reads[GEMINI_HOME] = { url: "https://accounts.google.com/v3/signin", title: "Sign in", text: "", elements: [] };
  await s.step("signed out", () => s.reader.runNow());
  await s.step("still signed out: no second notice", () => s.reader.runNow());
  s.reads[GEMINI_HOME] = undefined;
  await s.step("the page cannot be read", () => s.reader.runNow());
});

await story("a plan chat", { reads: { [GEMINI_HOME]: home(["plan01", "KesherAI plan: Next month"]), [at("plan01")]: page(LONG) } }, async (s) => {
  await s.step("run", () => s.reader.runNow());
});

await story("no project folder and no model", { noTarget: true, over: { cpuAsk: () => undefined }, reads: { [GEMINI_HOME]: home(side[0]!), [at("abc123")]: page(LONG) } }, async (s) => {
  await s.step("only the file and the log", () => s.reader.runNow());
});

await story("no browser", { over: { pane: () => false } }, async (s) => {
  await s.step("run", () => s.reader.runNow());
  await s.step("probe", () => s.reader.probe("abc123"));
});

const PLAN = "You said\nDeep Research\nKesherAI research: Sail comparison\nGemini said\nHere's a research plan for that topic.\n(1) Compare example sails.\nEdit plan\nStart research";
// Chats opened in tabs, matched by their first message; a deep research report behind its button.
const tabs: Record<string, PageRead> = {
  auto11: chat("Schedule this task: every day at 9:00\nKesherAI research: Folding machines", `Report on folding machines. ${LONG}`),
  home22: chat("Plan a trip", "Day 1: the old town."),
  deep33: page(PLAN, ['4: button "Start research"']),
};
const listed: Array<[string, string]> = [["auto11", "Folding Machines"], ["home22", "A Trip"], ["deep33", "Sail Comparison"]];
let note: unknown[] = [];
const open: ReaderDeps["open"] = async (url) => {
  note.push({ open: url });
  const id = url.split("/").pop()!;
  let cur: PageRead = url === GEMINI_HOME ? home(...listed) : { ...tabs[id]!, url };
  const tab: ReaderTab = {
    page: cur,
    click: async (ref) => {
      const line = cur.elements.find((l) => l.startsWith(`${ref}: `)) ?? "";
      note.push({ click: line });
      if (/button "Open"/.test(line)) cur = { ...cur, text: `${cur.text}\n\n${RESEARCH_DOC}\n# Sail Comparison\nThe sail comparison of example boats. ${LONG}`, elements: [] };
      return cur;
    },
    scroll: async (where) => (note.push({ scroll: where }), cur),
    read: async () => cur,
    close: () => void note.push({ closed: id }),
  };
  return tab;
};
await story("chats opened in tabs", { over: { open } }, async (s) => {
  const run = async () => {
    note = [];
    const view = await s.reader.runNow();
    return { view, browser: note };
  };
  await s.step("first run: deep research still at its plan", run);
  tabs.deep33 = page(`${PLAN}\nYou said\nStart research\nGemini said\nI've completed your research. Feel free to ask me follow-up questions.\nSail Comparison`, ['7: button "Open"']);
  s.later(HOUR);
  await s.step("the deep report is ready", run);
  await s.step("probe one chat", async () => {
    note = [];
    const probe = await s.reader.probe("auto11");
    return { probe, browser: note };
  });
  await s.step("probe: a wrong id", () => s.reader.probe("../x"));
});

// The prompts KesherAI writes, the queue the research agents take from, and the connector's own delivery.
await story("prompts and the connector", {}, async (s) => {
  await s.step("a prompt", () => s.reader.makePrompt({ topic: "How are example boats folded?", ref: "inbox:t1", category: "engines" }));
  await s.step("another", () => s.reader.makePrompt({ topic: "Which paper floats longest?" }));
  await s.step("a plan prompt", () => s.reader.makePrompt({ kind: "plan" }));
  await s.step("no topic", () => s.reader.makePrompt({}));
  await s.step("asked lately", () => s.reader.recentResearch("  how are example boats FOLDED? ", 24 * HOUR, { ref: "inbox:t1" }));
  await s.step("its id by the task", () => s.reader.promptIdFor("t1"));
  await s.step("make it deep", () => s.reader.setDeep(2, true));
  await s.step("deep: not yes or no", () => s.reader.setDeep(2, "x"));
  await s.step("back", () => s.reader.setDeep(2, false));
  await s.step("one batch of two", () => s.reader.batch({ ids: [1, 2, 3], time: "02:00" }));
  await s.step("one is not a batch", () => s.reader.batch({ ids: [1] }));
  await s.step("what a batch may take", () => s.reader.batchSource());
  await s.step("the batch was sent", () => s.reader.markBatchSent([1, 2]));
  await s.step("which are done", () => s.reader.batchDone([1, 2, 99]));
  await s.step("not sent after all", () => s.reader.unmarkBatchSent([1, 2]));
  await s.step("agents on", () => s.reader.configureAgents({ on: true, agents: 2, leaseHours: 6, refill: false }));
  await s.step("move one up", () => s.reader.queueAction(2, "top"));
  await s.step("a wrong action", () => s.reader.queueAction(2, "fly"));
  await s.step("set its category", () => s.reader.setPromptCategory(2, "models"));
  await s.step("an agent leases one", () => s.reader.leaseEvents([{ event: "leased", agent: "A", id: "1", at: T0, until: T0 + 6 * HOUR }, { event: "bad" }]));
  await s.step("the agents' queue", () => s.reader.agentQueue());
  await s.step("what goes to the hub", () => s.reader.researchOutbox());
  await s.step("sent by hand", () => s.reader.markSent(2));
  await s.step("no such prompt", () => s.reader.markSent(77));
  const sub = { title: "KesherAI#1 How are example boats folded?", report_markdown: `# Boats\n\n${LONG}`, sources: [{ title: "Example", url: "https://example.org/a" }], tasks: [{ size: "S" as const, task: "Fold one", done_check: "it floats" }], research_id: "1", agent: "A" };
  await s.step("the connector delivers it", () => s.reader.submitted(sub));
  await s.step("the same again", () => s.reader.submitted(sub));
  await s.step("an inbox report", () => s.reader.saveInboxReport("example-report", "# Example\n\ntext"));
  await s.step("the same name again", () => s.reader.saveInboxReport("example-report", "# Other"));
  await s.step("a bad name", () => s.reader.saveInboxReport("../x", "y"));
  await s.step("refill when low", async () => (await s.reader.configureAgents({ refill: true }), s.reader.refill()));
  await s.step("the list of prompts", () => s.reader.promptList());
  await s.step("the rows", () => s.reader.promptRows());
  await s.step("how many wait", () => s.reader.waitingCount());
  await s.step("the whole view", () => s.reader.view());
});

/** Temporary paths, Windows' separators and the outbox's random ids differ by machine and run. */
const masked = (v: unknown, key = ""): unknown => {
  if (typeof v === "string") {
    let t = v;
    for (let n = stories; n > 0; n--) {
      const root = join(top, `story${n}`);
      const quoted = JSON.stringify(root).slice(1, -1);
      if (t.includes(root) || t.includes(quoted)) t = t.split(quoted).join("ROOT").split(root).join("ROOT").replace(/\\+/g, "/");
    }
    return key === "rev" || key === "nonce" ? "<id>" : t;
  }
  if (Array.isArray(v)) return v.map((x) => masked(x));
  if (typeof v !== "object" || v === null) return v;
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, masked(x, k)]));
};
writeGolden("gemini-reader", lines.map((l) => masked(l)));
await rm(top, { recursive: true, force: true });
