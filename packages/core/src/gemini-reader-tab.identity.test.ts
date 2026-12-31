/* eslint-disable @typescript-eslint/no-explicit-any -- the test drives private members of GeminiReader */
import assert from "node:assert/strict";
import { test } from "node:test";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { GeminiReader } from "./gemini-reader.js";

interface TabPage {
  url: string;
  text: string;
  elements: string[];
  tabId?: number;
  wc?: number;
}
/** One scripted answer: a page, nothing, a failure, or a stop (then nothing). */
type Reply = TabPage | null | { fail: string } | { stop: true };
interface Case {
  name: string;
  op: "openList" | "openChat" | "readOpened" | "waitLoaded";
  page?: TabPage;
  replies?: Reply[];
  chat?: { id: string; title: string; url: string };
  sidebarTitle?: string;
  tail?: boolean;
  plainOpens?: number;
  before?: TabPage;
  open?: "tab" | "none" | "fail";
  hidden?: Reply;
  stopped?: boolean;
}

const chat = (id: string, title = `KesherAI#1 ${id}`) => ({ id, title, url: `https://gemini.google.com/app/${id}` });
const links = (n: number) => Array.from({ length: n }, (_, i) => `${i + 10}: link "שיחה ${i}" → /app/c${String(i).padStart(8, "0")}`);
const page = (more: Partial<TabPage> = {}): TabPage => ({ url: "https://gemini.google.com/app", text: "", elements: [], ...more });
const c1 = "abcdef123456";
const loaded = (more: Partial<TabPage> = {}): TabPage => page({ url: `https://gemini.google.com/app/${c1}?x=1#y`, text: "You said\nמחקר על משהו ארוך מספיק\nGemini said\nanswer text", tabId: 3, wc: 7, ...more });
const writing = loaded({ elements: ['1: button "Stop response"'] });
const menu = '1: button "Main menu"';
const recent = '2: button "Recent"';
const more = '3: button "Show more"';
const report = loaded({ elements: ['4: button "Open report"', '5: button "Start research"'] });

const cases: Case[] = [
  { name: "list already there", op: "openList", page: page({ elements: links(30) }) },
  { name: "signed out", op: "openList", page: page({ url: "https://accounts.google.com/x", elements: [menu] }) },
  { name: "menu then recent", op: "openList", page: page({ elements: [menu] }), replies: [page({ elements: [recent] }), page({ elements: links(30) })] },
  { name: "menu fails", op: "openList", page: page({ elements: [menu] }), replies: [{ fail: "no" }] },
  { name: "empty", op: "openList", page: page() },
  { name: "scroll grows four times", op: "openList", page: page({ elements: links(2) }), replies: [page({ elements: links(3) }), page({ elements: links(4) }), page({ elements: links(5) }), page({ elements: links(6) }), page({ elements: links(7) })] },
  { name: "more stops growing", op: "openList", page: page({ elements: [...links(2), more] }), replies: [null] },
  { name: "list stopped", op: "openList", page: page({ elements: links(2) }), stopped: true },
  { name: "wait twice the same", op: "waitLoaded", page: loaded(), replies: [loaded()] },
  { name: "wait never loads", op: "waitLoaded", page: page(), replies: Array.from({ length: 10 }, () => null) },
  { name: "wait writing", op: "waitLoaded", page: writing },
  { name: "wait changes", op: "waitLoaded", page: loaded(), replies: [loaded({ text: "a different text that is long enough" }), { fail: "x" }, loaded(), loaded()] },
  { name: "wait same as before", op: "waitLoaded", page: loaded(), before: loaded(), replies: Array.from({ length: 10 }, () => loaded()) },
  { name: "wait stopped", op: "waitLoaded", page: loaded(), replies: [{ stop: true }] },
  { name: "read plain", op: "readOpened", page: loaded(), replies: [loaded(), loaded({ elements: [more] }), loaded({ text: "הטקסט המלא של השיחה הזאת כאן", elements: [more] }), null] },
  { name: "read waits for the answer", op: "readOpened", page: writing, replies: [writing, { fail: "r" }, loaded(), null] },
  { name: "read writing forever", op: "readOpened", page: writing, replies: [writing, writing, writing, writing, writing, writing, null] },
  { name: "read tail", op: "readOpened", tail: true, page: report, replies: [report, report] },
  { name: "read opens report", op: "readOpened", page: report, replies: [report, null, loaded({ text: "[Research document]\nדוח" })] },
  { name: "read report there", op: "readOpened", page: loaded({ text: "[Research document]\nדוח ארוך מספיק כדי להיטען", elements: report.elements }), replies: [loaded({ text: "[Research document]\nדוח ארוך מספיק כדי להיטען", elements: report.elements }), null] },
  { name: "read ends elsewhere", op: "readOpened", page: loaded(), replies: [loaded(), page({ text: "somewhere else entirely, long" })] },
  { name: "open ours", op: "openChat", chat: chat(c1), open: "tab", page: loaded(), replies: [loaded(), loaded()] },
  { name: "open no ids", op: "openChat", chat: chat(c1), open: "tab", page: loaded({ tabId: undefined, wc: undefined }), replies: [loaded({ tabId: undefined, wc: undefined }), null] },
  { name: "open not loaded", op: "openChat", chat: chat(c1), open: "tab", page: page({ url: "not a url" }), replies: Array.from({ length: 10 }, () => null) },
  { name: "open plain counted", op: "openChat", chat: chat(c1, "שיחה"), plainOpens: 4, open: "none", hidden: loaded() },
  { name: "open plain capped", op: "openChat", chat: chat(c1, "שיחה"), plainOpens: 5, open: "none", hidden: loaded() },
  { name: "sidebar title is ours", op: "openChat", chat: chat(c1, "שיחה"), sidebarTitle: "kesherAI note", plainOpens: 5, open: "fail", hidden: loaded() },
  { name: "sidebar title is plain", op: "openChat", chat: chat(c1), sidebarTitle: "", plainOpens: 5, open: "none", hidden: loaded() },
  { name: "hidden elsewhere", op: "openChat", chat: chat(c1), open: "none", hidden: page() },
  { name: "hidden nothing", op: "openChat", chat: chat(c1), open: "none", hidden: null },
  { name: "hidden fails", op: "openChat", chat: chat(c1), open: "none", hidden: { fail: "שגיאה ".repeat(40) } },
];

test("gemini reader tab: Rust identity fixture", async () => {
  const out = [];
  for (const c of cases) {
    const calls: string[] = [];
    const logs: string[] = [];
    const stopper = new AbortController();
    if (c.stopped) stopper.abort();
    const replies = [...(c.replies ?? [])];
    const answer = async (reply: Reply | undefined) => {
      if (reply && "fail" in reply) throw new Error(reply.fail);
      if (reply && "stop" in reply) stopper.abort();
      return !reply || "stop" in reply ? undefined : reply;
    };
    const next = (call: string) => (calls.push(call), answer(replies.shift()));
    const tab = { page: c.page!, click: (ref: number) => next(`click ${ref}`), scroll: (where: string) => next(`scroll ${where}`), read: () => next("read"), close: () => void calls.push("close") };
    const reader = new GeminiReader({
      file: "/nowhere/reader.json",
      dataDir: "/nowhere",
      pane: () => true,
      read: (url: string) => (calls.push(`hidden ${url}`), answer(c.hidden)),
      ...(c.open === "none" ? {} : { open: async (url: string) => (calls.push(`open ${url}`), c.open === "fail" ? Promise.reject(new Error("no tab")) : tab) }),
      log: (line: string) => void logs.push(line),
      loadWaitMs: 0,
      answerWaitMs: 0,
      cpuAsk: () => undefined,
      gpuAsk: () => undefined,
      notify: () => {},
      record: async () => undefined,
      now: () => 1000,
    }) as any;
    reader.plainOpens = c.plainOpens ?? 0;
    const signal = stopper.signal;
    const result =
      c.op === "openList"
        ? await reader.openList(tab, c.page, signal)
        : c.op === "openChat"
          ? await reader.openChat(c.chat, signal, c.sidebarTitle, c.tail)
          : c.op === "readOpened"
            ? await reader.readOpened(tab, c1, signal, c.tail)
            : await reader.waitLoaded(tab, c1, c.before, Promise.resolve(c.page), signal);
    out.push({ ...c, result: result ?? null, calls, logs, opens: reader.plainOpens });
  }
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("gemini_reader_tab", out);
  assert.deepEqual(readGolden("gemini_reader_tab").map((value: unknown) => JSON.stringify(value)), out.map((value) => JSON.stringify(value)));
});
