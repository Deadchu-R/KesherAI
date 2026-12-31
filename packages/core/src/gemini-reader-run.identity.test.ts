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
  op: "run" | "due";
  /** What each address reads as; "fail" throws. */
  pages: Record<string, TabPage | null | "fail">;
  stopped?: boolean;
}
interface Case {
  name: string;
  state: object;
  pane?: boolean;
  steps: Step[];
}

const NOW = Date.UTC(2026, 0, 10);
const HOME = "https://gemini.google.com/app";
const id = (i: number) => `c${String(i).padStart(11, "0")}`;
const long = (word: string) => `${word} boats sailing harbors research findings. `.repeat(20);
const talk = (i: number, first: string, answer: string): TabPage => ({ url: `${HOME}/${id(i)}`, text: `You said\n${first}\nGemini said\n${answer}`, elements: [] });
const home = (titles: string[], more: string[] = []): TabPage => ({ url: HOME, text: "Gemini", elements: [...titles.map((t, i) => `${i + 10}: link "${t}" → /app/${id(i + 1)}`), ...more] });
const run = (pages: Step["pages"], more: Partial<Step> = {}): Step => ({ op: "run", pages, ...more });
const due = (pages: Step["pages"] = {}): Step => ({ op: "due", pages });
const signIn: TabPage = { url: "https://accounts.google.com/x", text: "sign in to continue with your account", elements: [] };
const first = "KesherAI#1 boats harbors";
const later: TabPage = { url: `${HOME}/${id(1)}`, text: "sign in to continue with your account", elements: ['1: button "Sign in"'] };
const full: Step["pages"] = {
  [HOME]: home([first, "KesherAI#2 plan boats", "KesherAI hub", "KesherAI agent a", "KesherAI#3 boats THROW"]),
  [id(1)]: talk(1, first, long("one")),
  [id(2)]: talk(2, "KesherAI#2 plan boats", long("plan")),
  [id(3)]: talk(3, "KesherAI#4 boats harbors", long("mega")),
  [id(4)]: { url: `${HOME}/${id(4)}`, text: `KesherAI#5 boats harbors\nKESHER-RESEARCH-ID: 5\n${long("agent")}`, elements: [] },
  [id(5)]: talk(5, "KesherAI#3 boats THROW", long("three")),
};
const req = { id: 5, kind: "research", title: "KesherAI#5 boats harbors", topic: "boats", at: 1, status: "asked" };

const cases: Case[] = [
  { name: "no pane", state: {}, pane: false, steps: [run({})] },
  { name: "home not read", state: {}, steps: [run({ [HOME]: null }), run({ [HOME]: "fail" })] },
  { name: "signed out", state: {}, steps: [run({ [HOME]: signIn }), run({ [HOME]: signIn })] },
  { name: "chats hidden", state: {}, steps: [run({ [HOME]: home([]) }), run({ [HOME]: home([], ['1: button "Google Account: someone"']) })] },
  { name: "all kinds", state: { settings: { planOn: true }, requests: { "5": req } }, steps: [run(full), run(full)] },
  { name: "one match", state: {}, steps: [run({ [HOME]: home([first]), [id(1)]: null })] },
  { name: "signed out later", state: {}, steps: [run({ [HOME]: home([first]), [id(1)]: later })] },
  { name: "mega signed out", state: {}, steps: [run({ [HOME]: home(["KesherAI hub"]), [id(1)]: later })] },
  { name: "agent signed out", state: {}, steps: [run({ [HOME]: home(["KesherAI agent a"]), [id(1)]: later })] },
  { name: "stopped", state: {}, steps: [run(full, { stopped: true })] },
  { name: "due off", state: {}, steps: [due()] },
  { name: "due on", state: { settings: { on: true, intervalHours: 6 } }, steps: [due({ [HOME]: home([]) }), due()] },
  { name: "due old run", state: { settings: { on: true, intervalHours: 1 }, lastRunAt: 5, refill: { lastCheckAt: NOW } }, steps: [due({ [HOME]: null })] },
  { name: "due told and refill fails", state: { notes: {}, lastNote: "FAIL" }, steps: [due()] },
  { name: "due no pane", state: { settings: { on: true } }, pane: false, steps: [due()] },
];

test("gemini reader run: Rust identity fixture", async () => {
  const out = [];
  for (const c of cases) {
    const root = await mkdtemp(join(tmpdir(), "reader-run-"));
    try {
      const file = join(root, "reader.json");
      await writeFile(file, JSON.stringify(c.state));
      const logs: string[] = [];
      let pages: Step["pages"] = {};
      const read = async (url: string) => {
        const p = pages[url] ?? pages[url.split("/").pop()!];
        if (p === "fail") throw new Error("no network ".repeat(30));
        return p ?? undefined;
      };
      const reader = new GeminiReader({ file, dataDir: root, pane: () => c.pane !== false, read, log: (line: string) => void logs.push(line), probeDelayMs: 0, agentsChanged: () => void logs.push("agents changed"), cpuAsk: () => undefined, gpuAsk: () => undefined, notify: (title: string, body: string) => void logs.push(`notify ${title} | ${body}`), record: async () => undefined, now: () => NOW }) as any;
      // The repairs (R256), the saving (R258, R259), the notes (R254) and the refill (R255) are their own cards.
      const result = (title: string) => reader.saved.results.push({ title, at: NOW, tasks: title.length % 3 });
      Object.assign(reader, {
        resetReaderData: async () => {},
        dropStaleDuplicates: async () => {},
        saveResearch: async (title: string) => {
          if (title.includes("THROW")) throw new Error("disk full");
          result(title);
          return `saved ${title}`;
        },
        saveBatch: async () => ({ made: [], later: false }),
        savePlan: async (title: string) => ((reader.saved.plan = { title, at: NOW, items: 2 }), `plan ${title}`),
        saveDesign: async () => 0,
        markAgentDone: async () => {},
        checkNotes: async () => (logs.push("check notes"), c.name.includes("told")),
        refill: async () => {
          logs.push("refill");
          if (c.name.includes("fails")) throw new Error("no model");
          return 0;
        },
        tell: (n: { title: string; body: string; path: string }) => void logs.push(`tell ${n.title} | ${n.body} | ${n.path}`),
      });
      await reader.view();
      const seen = [];
      for (const step of c.steps) {
        pages = step.pages;
        if (step.op === "due") await reader.due();
        else {
          // A stop raised before the run reaches the chats, as `stop()` does during one.
          const pick = reader.pickChats.bind(reader);
          if (step.stopped) reader.pickChats = (chats: unknown) => (reader.stopper.abort(), pick(chats, reader.stopper.signal));
          await reader.runNow();
        }
        seen.push({ view: JSON.stringify(await reader.view()), logs: logs.splice(0) });
      }
      out.push({ ...c, seen });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("gemini_reader_run", out);
  assert.deepEqual(readGolden("gemini_reader_run").map((value: unknown) => JSON.stringify(value)), out.map((value) => JSON.stringify(value)));
});
