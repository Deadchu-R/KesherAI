/* eslint-disable @typescript-eslint/no-explicit-any -- the test drives private members of GeminiReader */
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { GeminiReader, pageHash } from "./gemini-reader.js";

interface TabPage {
  url: string;
  text: string;
  elements: string[];
}
type Step = { op: string; chats?: object[]; chat?: object; id?: string; page?: TabPage; why?: string; plainOpens?: number; stopped?: boolean };
interface Case {
  name: string;
  state: string | null;
  /** What each chat's address reads as. */
  pages: Record<string, TabPage | null>;
  steps: Step[];
}

const url = (id: string) => `https://gemini.google.com/app/${id}`;
const chat = (id: string, title: string) => ({ id, title, url: url(id) });
const id = (i: number) => `c${String(i).padStart(11, "0")}`;
const talk = (i: number, first: string, more = "", elements: string[] = []): TabPage => ({ url: url(id(i)), text: `You said\n${first}\nGemini said\nHere is a long enough answer number ${i}. ${more}`, elements });
const many = (from: number, n: number, title: (i: number) => string) => Array.from({ length: n }, (_, i) => chat(id(from + i), title(from + i)));
const talks = (from: number, n: number, first = "what is the weather today") => Object.fromEntries(Array.from({ length: n }, (_, i) => [id(from + i), talk(from + i, first)]));
const same = talk(1, "hello there my friend");
const req = (n: number, status = "asked") => ({ id: n, kind: "research", title: `KesherAI#${n} t`, topic: "t", at: 1, status });
const pick = (chats: object[], more: Partial<Step> = {}): Step => ({ op: "pick", chats, ...more });

const cases: Case[] = [
  { name: "nothing", state: null, pages: {}, steps: [pick([])] },
  {
    name: "titles",
    state: JSON.stringify({ settings: { megaChatIds: [id(1)], planOn: true } }),
    pages: {},
    steps: [pick([chat(id(1), "standing"), chat(id(2), "KesherAI MEGA"), chat(id(3), "KesherAI agent a"), chat(id(4), "  kesherai   design H "), chat(id(5), "KesherAI#7 research"), chat(id(6), "KesherAI#8 plan"), chat(id(7), "KesherAI#9 תוכנית"), ...many(10, 14, (i) => `KesherAI#${i} topic`), ...many(30, 10, (i) => `KesherAI agent ${"abcdefgh"[i % 8]}`)])],
  },
  { name: "plain cap", state: null, pages: talks(1, 8), steps: [pick(many(1, 8, (i) => `שיחה ${i}`))] },
  { name: "ours cap", state: null, pages: talks(1, 17), steps: [pick(many(1, 17, (i) => `kesherai note ${i}`))] },
  { name: "cap already used", state: null, pages: talks(1, 3), steps: [pick(many(1, 3, (i) => `x ${i}`), { plainOpens: 4 })] },
  {
    name: "seen before",
    state: JSON.stringify({
      settings: { planOn: true },
      probed: { [id(1)]: { as: "KesherAI#1 a", v: 2, at: 1 }, [id(2)]: { v: 2, at: 2 }, [id(3)]: { v: 2, at: 3 }, [id(4)]: { v: 1, at: 4 }, [id(5)]: { v: 2, at: 5, writing: true }, [id(6)]: { as: "not ours", v: 2, at: 6 } },
    }),
    pages: talks(4, 6),
    steps: [pick(many(1, 8, (i) => `chat ${i}`))],
  },
  { name: "seen before but full", state: JSON.stringify({ probed: { [id(1)]: { as: "KesherAI#1 a", v: 2, at: 1 } } }), pages: {}, steps: [pick([chat(id(1), "plain")], { plainOpens: 5 })] },
  { name: "stopped", state: null, pages: talks(1, 2), steps: [pick(many(1, 2, (i) => `x ${i}`), { stopped: true })] },
  {
    name: "first messages",
    state: JSON.stringify({ settings: { planOn: true }, chats: { other: { hash: pageHash(talk(6, "saved already")) } } }),
    pages: {
      [id(1)]: talk(1, "KesherAI#3 research about boats"),
      [id(2)]: null,
      [id(3)]: { url: url(id(3)), text: "short", elements: [] },
      [id(4)]: same,
      [id(5)]: { ...same, url: url(id(5)) },
      [id(6)]: talk(6, "saved already"),
      [id(7)]: talk(7, "KesherAI#4 research x", "", ['1: button "Stop response"']),
      [id(8)]: talk(8, "KesherAI#5 research one", "\nYou said\nKesherAI#6 research two\nGemini said\nok"),
      [id(9)]: talk(9, "KesherAI research\nשאלה"),
    },
    steps: [pick(many(1, 9, (i) => `KesherAI notes ${i}`))],
  },
  { name: "signed out", state: null, pages: { [id(1)]: { url: url(id(1)), text: "please sign in to continue now", elements: ['1: button "Sign in"'] } }, steps: [pick([chat(id(1), "x")]), { op: "needSignIn" }, { op: "needSignIn" }] },
  { name: "old probes dropped", state: JSON.stringify({ probed: Object.fromEntries(Array.from({ length: 502 }, (_, i) => [`p${i}`, { v: 2, at: (i * 7) % 502 }])) }), pages: {}, steps: [pick([]), { op: "finish" }] },
  {
    name: "stale",
    state: JSON.stringify({ chats: { a: { hash: pageHash(same) } } }),
    pages: {},
    steps: [{ op: "stale", id: "a", page: same }, { op: "stale", id: "b", page: same }, { op: "stale", id: "c", page: talk(2, "q") }, { op: "stale", id: "c", page: talk(2, "q") }, { op: "stale", id: "d", page: talk(2, "q") }],
  },
  {
    name: "why not read",
    state: JSON.stringify({ requests: { "1": req(1), "2": req(2, "done"), "3": { ...req(3), readFail: { chat: id(3), why: "old" } } }, probed: { [id(4)]: { as: "KesherAI#1 found", v: 2, at: 1 } } }),
    pages: {},
    steps: [
      pick([chat(id(1), "KesherAI#1 a"), chat(id(2), "KesherAI#2 b")]),
      { op: "note", chat: { ...chat(id(1), "new title"), sidebar: "KesherAI#1 a" }, why: "too short" },
      { op: "note", chat: { ...chat(id(1), "new title"), sidebar: "gone" }, why: "no row" },
      { op: "skipped", chat: chat(id(1), "KesherAI#1 a"), why: "שגיאה ארוכה ".repeat(20) },
      { op: "skipped", chat: chat(id(2), "KesherAI#2 b"), why: "done already" },
      { op: "readState", chat: chat(id(4), "plain"), why: "by memo" },
      { op: "readState", chat: chat(id(5), "KesherAI#9 none"), why: "no request" },
      { op: "readState", chat: chat(id(5), "no id"), why: "x" },
      { op: "finish" },
      { op: "readState", chat: chat(id(4), "plain") },
      { op: "readState", chat: chat(id(3), "c") },
      { op: "finish" },
    ],
  },
];

test("gemini reader pick: Rust identity fixture", async () => {
  const out = [];
  for (const c of cases) {
    const root = await mkdtemp(join(tmpdir(), "reader-pick-"));
    try {
      const file = join(root, "reader.json");
      if (c.state !== null) await writeFile(file, c.state);
      const logs: string[] = [];
      const reader = new GeminiReader({ file, dataDir: root, pane: () => true, read: async (at: string) => c.pages[at.split("/").pop()!] ?? undefined, log: (line: string) => void logs.push(line), probeDelayMs: 0, cpuAsk: () => undefined, gpuAsk: () => undefined, notify: (title: string, body: string) => void logs.push(`notify ${title} | ${body}`), record: async () => undefined, now: () => 1000 }) as any;
      // The one-time repairs are their own card (R256).
      Object.assign(reader, { resetReaderData: async () => {}, dropStaleDuplicates: async () => {} });
      await reader.view();
      const seen = [];
      for (const step of c.steps) {
        const signal = step.stopped ? AbortSignal.abort() : new AbortController().signal;
        if (step.plainOpens !== undefined) reader.plainOpens = step.plainOpens;
        let result: unknown = null;
        if (step.op === "pick") result = await reader.pickChats(step.chats, signal);
        else if (step.op === "stale") result = reader.staleRead(step.id, step.page);
        else if (step.op === "note") reader.note(step.chat, step.why);
        else if (step.op === "skipped") reader.skipped(step.chat, new Error(step.why));
        else if (step.op === "readState") reader.readState(step.chat, step.why);
        else if (step.op === "needSignIn") result = await reader.needSignIn();
        else result = await reader.finish();
        seen.push({ result: JSON.stringify(result), view: JSON.stringify(await reader.view()), file: await readFile(file, "utf8").catch(() => null), logs: logs.splice(0) });
      }
      out.push({ ...c, seen });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("gemini_reader_pick", out);
  assert.deepEqual(readGolden("gemini_reader_pick").map((value: unknown) => JSON.stringify(value)), out.map((value) => JSON.stringify(value)));
});
