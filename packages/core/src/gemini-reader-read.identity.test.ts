/* eslint-disable @typescript-eslint/no-explicit-any -- the test drives private members of GeminiReader */
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { GeminiReader } from "./gemini-reader.js";

interface TabPage {
  url: string;
  text: string;
  elements: string[];
}
interface Step {
  op: "chat" | "mega" | "agent";
  chat: { id: string; title: string; url: string; sidebar?: string; page?: TabPage };
  /** What the chat's address reads as. */
  hidden?: TabPage | null;
  plan?: boolean;
  stopped?: boolean;
}
interface Case {
  name: string;
  state: object;
  steps: Step[];
}

const id = (i: number) => `c${String(i).padStart(11, "0")}`;
const url = (i: number) => `https://gemini.google.com/app/${id(i)}`;
const chat = (i: number, title = "KesherAI#1 boats harbors") => ({ id: id(i), title, url: url(i) });
const picked = (i: number, title?: string, sidebar = title ?? "KesherAI#1 boats harbors", page?: TabPage) => ({ ...chat(i, title), sidebar, ...(page ? { page } : {}) });
const long = (word: string, n = 20) => `${word} boats sailing harbors research findings. `.repeat(n);
const page = (i: number, text: string, elements: string[] = []): TabPage => ({ url: url(i), text, elements });
const talk = (i: number, first: string, answer: string, elements: string[] = []) => page(i, `You said\n${first}\nGemini said\n${answer}`, elements);
const signIn = (i: number): TabPage => ({ url: url(i), text: "sign in to continue with your account", elements: ['1: button "Sign in"'] });
const req = (n: number, more: object = {}) => ({ id: n, kind: "research", title: `KesherAI#${n} boats harbors`, topic: "boats", at: 1, status: "asked", ...more });
const one = (i: number, p: TabPage | undefined, more: Partial<Step> = {}, title?: string, sidebar?: string): Step => ({ op: "chat", chat: picked(i, title, sidebar, p), ...more });
const first = "KesherAI#1 boats harbors";
const good = talk(1, first, long("one"));
const report = (n: number, word: string) => `KesherAI#${n} boats harbors\nKESHER-RESEARCH-ID: ${n}\n${long(word)}`;
const design = (d: string) => `KesherAI-D#${d} main screen\nnotes here\n\`\`\`html\n<div>${d}</div>\n\`\`\``;
const mega = (turns: Array<[string, string]>) => page(2, turns.map(([q, a]) => `You said\n${q}\nGemini said\n${a}`).join("\n"));
const megaStep = (p: TabPage | null, more: Partial<Step> = {}): Step => ({ op: "mega", chat: chat(2, "KesherAI hub"), hidden: p, ...more });
const agentStep = (p: TabPage | null, more: Partial<Step> = {}): Step => ({ op: "agent", chat: chat(3, "KesherAI agent b"), hidden: p, ...more });
const turns: Array<[string, string]> = [
  [first, long("alpha")],
  ["KesherAI#2 plan boats", long("plan")],
  ["KesherAI#3 plan nomodel", long("later")],
  ["KesherAI batch KesherAI#4 KesherAI#5", long("batch")],
  ["KesherAI#6 boats harbors", "short"],
  ["KesherAI#7 boats harbors", long("seven")],
  ["KesherAI#8 boats harbors\nrun it once at 10:30", "I scheduled it. I'll send the results at 10:30."],
];

const cases: Case[] = [
  {
    name: "one chat",
    state: { requests: { "1": req(1) }, results: [{ title: "x", at: 1, file: "old.md", tasks: 0 }] },
    steps: [
      one(1, undefined, { hidden: null }),
      one(1, undefined, { hidden: null, stopped: true }),
      one(1, signIn(1)),
      one(1, talk(1, first, long("w"), ['1: button "Stop response"'])),
      one(1, talk(1, first, "tiny")),
      one(1, good),
      one(1, good),
      one(2, { ...good, url: url(2) }),
      one(3, talk(3, "a private chat", long("mine")), {}, "שיחה", "שיחה"),
      one(4, page(4, `You said\n${first}\nGemini said\n${long("a")}\nYou said\nKesherAI#9 other\nGemini said\nok`)),
      one(5, talk(5, "KesherAI#1 boats harbors", "unrelated words only here. ".repeat(20).replace(/boats|harbors/g, "x")), {}, "KesherAI#20 zebras giraffes"),
      one(6, talk(6, "KesherAI#1 nothing", long("one"))),
      one(7, talk(7, "KesherAI#2 boats harbors", long("new") + " THROW"), {}, "KesherAI#2 boats THROW"),
    ],
  },
  {
    name: "schedule then report",
    state: {},
    steps: [
      one(1, talk(1, `${first}\nrun it once at 10:30`, `${"I scheduled it. I'll send the results at 10:30. ".repeat(6)}`)),
      one(1, talk(1, `${first}\nrun it once at 10:30`, `${"I scheduled it. I'll send the results at 10:30. ".repeat(7)}`)),
      one(1, talk(1, first, long("later"))),
      one(1, talk(1, first, `${long("later")}\nplus one line`)),
      one(1, talk(1, first, `${long("later")}\nplus one line\n${long("second")}`)),
    ],
  },
  { name: "deep report", state: {}, steps: [one(1, page(1, `You said\n${first}\nGemini said\nStart research\n[Research document]\n${long("doc")}`))] },
  { name: "plans", state: {}, steps: [one(1, good, { plan: true }, "KesherAI#1 nomodel"), one(1, good, { plan: true }), one(2, talk(2, first, `I scheduled it. I'll send the results. ${"x ".repeat(120)}`), { plan: true })] },
  { name: "batch", state: {}, steps: [one(1, talk(1, "KesherAI batch KesherAI#4 KesherAI#5", long("LATER"))), one(2, talk(2, "KesherAI batch KesherAI#4 KesherAI#5", long("now")))] },
  { name: "connector", state: { requests: { "1": req(1, { connectorAt: 500 }) }, chats: { [id(2)]: { title: "t", readAt: 100, hash: "h", file: "f.md" } } }, steps: [one(1, good), one(2, talk(2, first, long("two")))] },
  {
    name: "mega",
    state: { requests: { "7": req(7, { connectorAt: 1 }) } },
    steps: [megaStep(null), megaStep(signIn(2)), megaStep(mega(turns)), megaStep(mega(turns)), megaStep(mega([...turns, ["KesherAI#9 boats harbors", long("nine")]]))],
  },
  { name: "mega from here", state: { mega: { [id(2)]: "from-here" } }, steps: [megaStep(mega(turns)), megaStep(mega(turns)), megaStep(mega(turns), { stopped: true })] },
  {
    name: "agent",
    state: { requests: { "1": req(1), "2": req(2, { status: "done" }), "3": req(3, { kind: "plan" }), "4": req(4) }, agentDone: [4] },
    steps: [
      agentStep(null),
      agentStep(signIn(3)),
      agentStep(page(3, report(1, "x"), ['1: button "Stop response"'])),
      agentStep(page(3, [report(1, "r1"), report(2, "r2"), report(3, "r3"), report(4, "r4"), report(5, "r5"), "open this link: x", design("d1"), design("bad")].join("\n"))),
      agentStep(page(3, [report(1, "r1"), design("d1")].join("\n"))),
    ],
  },
  { name: "agent stopped", state: { requests: { "1": req(1) } }, steps: [agentStep(page(3, `${report(1, "r1")}\n${design("d1")}`), { stopped: true })] },
];

test("gemini reader read: Rust identity fixture", async () => {
  const out = [];
  for (const c of cases) {
    const root = await mkdtemp(join(tmpdir(), "reader-read-"));
    try {
      const file = join(root, "reader.json");
      await writeFile(file, JSON.stringify(c.state));
      const calls: string[][] = [];
      const logs: string[] = [];
      let hidden: TabPage | null | undefined;
      const reader = new GeminiReader({ file, dataDir: root, pane: () => true, read: async () => hidden ?? undefined, log: (line: string) => void logs.push(line), designFromChat: async (d) => (calls.push(["design from chat", d.id, d.title, d.notes, ...d.pages]), d.id !== "bad"), agentsChanged: () => void calls.push(["agents changed"]), cpuAsk: () => undefined, gpuAsk: () => undefined, notify: () => {}, record: async () => undefined, now: () => Date.UTC(2026, 0, 10) }) as any;
      // The repairs (R256) and the saving (R258, R259) are their own cards.
      Object.assign(reader, {
        resetReaderData: async () => {},
        dropStaleDuplicates: async () => {},
        saveResearch: async (title: string, text: string, _signal: unknown, _given: unknown, via?: string) => {
          if (title.includes("THROW")) throw new Error("disk full");
          calls.push(["research", title, text, String(via === "reader-agent")]);
          return `saved ${title}`;
        },
        saveBatch: async (ids: number[], answer: string) => (calls.push(["batch", ids.join(","), answer]), { made: ids.map((n) => `made ${n}`), later: answer.includes("LATER") }),
        savePlan: async (title: string, text: string) => (calls.push(["plan", title, text]), title.includes("nomodel") ? undefined : `plan ${title}`),
        saveDesign: async (title: string, text: string) => (calls.push(["design", title, text]), 1),
        markAgentDone: async (agent: string, n: number, title: string) => void calls.push(["done", agent, String(n), title]),
      });
      await reader.view();
      const seen = [];
      for (const step of c.steps) {
        const signal = step.stopped ? AbortSignal.abort() : new AbortController().signal;
        hidden = step.hidden;
        let result: unknown;
        try {
          result = step.op === "chat" ? await reader.readChat(step.chat, signal, !!step.plan) : step.op === "mega" ? await reader.readMega(step.chat, signal) : await reader.readAgentChat(step.chat, signal);
        } catch (e) {
          result = `error: ${(e as Error).message}`;
        }
        seen.push({ result: JSON.stringify(result ?? null), view: JSON.stringify(await reader.view()), calls: calls.splice(0), logs: logs.splice(0) });
      }
      out.push({ ...c, seen });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("gemini_reader_read", out);
  assert.deepEqual(readGolden("gemini_reader_read").map((value: unknown) => JSON.stringify(value)), out.map((value) => JSON.stringify(value)));
});
