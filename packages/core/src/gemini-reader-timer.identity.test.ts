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
}
interface Case {
  name: string;
  op: "probe" | "openGemini" | "timer";
  id?: unknown;
  pane?: boolean;
  running?: boolean;
  /** The driven tab's page and what each later read gives; absent: no driven tab. */
  tab?: { page: TabPage; reads: Array<TabPage | null> };
  hidden?: TabPage | null | { fail: string };
  gemini?: "ok" | "fail" | "none";
  steps?: Array<"start" | "stop">;
}

const id = "abcdef123456";
const url = `https://gemini.google.com/app/${id}`;
const page: TabPage = { url, text: `You said\n${"מחקר על סירות ".repeat(30)}\nsecond line\nthird\nGemini said\nI scheduled it. I'll send the results.\nGemini said\n${"long answer ".repeat(40)}`, elements: [], tabId: 4 };
const other: TabPage = { url: "https://gemini.google.com/app", text: "home", elements: [] };
const probe = (name: string, more: Partial<Case>): Case => ({ name, op: "probe", id, ...more });

const cases: Case[] = [
  probe("hidden", { hidden: page }),
  probe("id trimmed", { id: `  ${id}\n`, hidden: page }),
  probe("no id", { id: null }),
  probe("short", { id: "abc" }),
  probe("number", { id: 1234567, hidden: other }),
  probe("hebrew", { id: "אבגדהוזח" }),
  probe("slash", { id: "abc/defgh" }),
  probe("no pane", { pane: false }),
  probe("busy", { running: true }),
  probe("nothing read", { hidden: null }),
  probe("read fails", { hidden: { fail: "no network" } }),
  probe("elsewhere", { hidden: other }),
  probe("tab loads", { tab: { page, reads: [page] } }),
  probe("tab never loads", { tab: { page: other, reads: [...Array.from({ length: 10 }, () => other), other] } }),
  probe("tab reads nothing", { tab: { page: other, reads: [] } }),
  { name: "gemini opens", op: "openGemini", gemini: "ok" },
  { name: "gemini fails", op: "openGemini", gemini: "fail" },
  { name: "gemini cannot", op: "openGemini", gemini: "none" },
  { name: "gemini no pane", op: "openGemini", gemini: "ok", pane: false },
  { name: "start twice then stop twice", op: "timer", steps: ["start", "start", "stop", "stop", "start"] },
  { name: "stop first", op: "timer", steps: ["stop"] },
];

test("gemini reader timer: Rust identity fixture", async () => {
  const out = [];
  for (const c of cases) {
    const calls: string[] = [];
    const reads = [...(c.tab?.reads ?? [])];
    const tab = { page: c.tab?.page, read: async () => (calls.push("read"), reads.shift() ?? undefined), close: () => void calls.push("close") };
    const reader = new GeminiReader({
      file: "/nowhere/reader.json",
      dataDir: "/nowhere",
      pane: () => c.pane !== false,
      read: async (at: string) => {
        calls.push(`hidden ${at}`);
        if (c.hidden && "fail" in c.hidden) throw new Error(c.hidden.fail);
        return c.hidden ?? undefined;
      },
      ...(c.tab ? { open: async (at: string) => (calls.push(`open ${at}`), tab as any) } : {}),
      ...(c.gemini === "none" ? {} : { openGemini: async () => (calls.push("open gemini"), c.gemini === "fail" ? Promise.reject(new Error("no window")) : undefined) }),
      log: (line: string) => void calls.push(`log ${line}`),
      loadWaitMs: 0,
      cpuAsk: () => undefined,
      gpuAsk: () => undefined,
      notify: () => {},
      record: async () => undefined,
      now: () => 1000,
    }) as any;
    reader.loaded = Promise.resolve();
    reader.load = async () => {};
    if (c.running) reader.current = Promise.resolve();
    let result: unknown = null;
    const real = { setInterval, setTimeout, clearInterval };
    try {
      if (c.op === "probe") result = await reader.probe(c.id);
      else if (c.op === "openGemini") await reader.openGemini();
      else {
        const handle = { unref: () => {} };
        Object.assign(globalThis, { setInterval: (_f: unknown, ms: number) => (calls.push(`every ${ms}`), handle), setTimeout: (_f: unknown, ms: number) => (calls.push(`after ${ms}`), handle), clearInterval: () => void calls.push("cancel") });
        for (const step of c.steps!) reader[step]();
      }
    } catch (e) {
      result = { status: (e as { statusCode?: number }).statusCode ?? null, message: (e as Error).message };
    } finally {
      Object.assign(globalThis, real);
    }
    out.push({ ...c, result: JSON.stringify(result ?? null), calls });
  }
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("gemini_reader_timer", out);
  assert.deepEqual(readGolden("gemini_reader_timer").map((value: unknown) => JSON.stringify(value)), out.map((value) => JSON.stringify(value)));
});
