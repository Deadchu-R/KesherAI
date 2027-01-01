import assert from "node:assert/strict";
import { test } from "node:test";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { READER_STATE, runReaderCases, type ReaderCase } from "./test-reader-identity.js";
import { setUiLang } from "./ui-lang.js";

/** The cases `gemini_reader_outbox.rs` replays. Made-up data only. The revision is nine zero bytes. */
const req = (id: number, more: object = {}) => ({ id, kind: "research", title: `KesherAI#${id} topic ${id}`, topic: `topic number ${id}`, at: 5, status: "asked", ...more });
const now = Date.UTC(2026, 11, 31, 22, 30);
const H = 3_600_000;
const event = (kind: string, agent: string, id?: string, more: object = {}) => ({ event: kind, agent, at: now - 10, ...(id ? { id } : {}), ...more });

const full = JSON.stringify({
  requests: {
    "1": req(1),
    "2": req(2, { topic: "מחקר בעברית" }),
    "3": req(3, { deep: true }),
    "4": req(4),
    "5": req(5, { topic: "read C:\\Users\\somebody\\secret.txt and dana@example.com" }),
  },
  queue: { on: true, agents: 3, paused: [4], leases: { "1": { agent: "C", title: "T1", at: 10, until: now + H } }, log: { C: { lastPullAt: 3 } } },
  agentDone: [9, "10"],
  designDone: ["d1"],
});
const design = { designs: [{ id: "d2", title: "Design two", prompt: "Draw it" }], ending: "D-END" };
const code = { codes: [{ id: "k1", title: "Code one", prompt: "Fix it" }], ending: "C-END" };

const notes = JSON.stringify({
  requests: { "1": req(1), "2": req(2) },
  chats: {
    late: { title: "KesherAI#7 late", readAt: 1, scheduled: true, dueAt: now - 3 * H },
    soon: { title: "soon", readAt: 1, scheduled: true, dueAt: now - H },
    saved: { title: "saved", readAt: 1, scheduled: true, dueAt: 1, file: "f.md" },
    undated: { title: "undated", readAt: 1, scheduled: true },
  },
  mega: { m1: { pending: [{ key: "k", title: "KesherAI מתוזמן", at: 1, dueAt: now - 5 * H }, { key: "n", title: "no due", at: 1 }] }, m2: "from-here" },
});

const cases: ReaderCase[] = [
  { name: "empty", files: {}, now, steps: [["outbox"], ["leases", "x"], ["leases", []], ["notes"], ["tell", "t", "b"], ["notes"]] },
  { name: "outbox", files: { [READER_STATE]: full }, now, design, code, steps: [["outbox"]] },
  { name: "nothing offered", files: { [READER_STATE]: full }, now, design: { designs: [], ending: "D" }, code: { codes: [], ending: "C" }, steps: [["outbox"]] },
  { name: "off", files: { [READER_STATE]: JSON.stringify({ requests: { "1": req(1) } }) }, now, steps: [["outbox"]] },
  {
    name: "leases",
    files: { [READER_STATE]: full },
    now,
    steps: [
      ["leases", [null, 5, { event: "hack", agent: "A", at: 1 }, event("leased", "Z", "1"), event("done", "A"), event("done", "A", "bad id"), { event: "idle", agent: "A", at: "1" }]],
      ["leases", [event("done", "A", "7", { queue: "design" })]],
      ["leases", [event("leased", "B", "8", { queue: "code", title: " Code\u0001task ", until: now + H })]],
      ["leases", [event("leased", "B", "2", { until: now + H, title: "T2" }), event("leased", "A", "4"), event("expired", "A", "1")]],
      ["leases", [event("done", "A", "2", { title: "Two" }), event("idle", "A"), event("done", "?", "9"), event("done", "B", "x-1")]],
      ["leases", [event("expired", "C", "1"), event("idle", "D", undefined, { title: "ignored" })]],
    ],
  },
  {
    name: "queue empties",
    files: { [READER_STATE]: JSON.stringify({ requests: { "1": req(1) }, queue: { on: true } }) },
    now,
    steps: [
      ["leases", [event("idle", "A")]],
      ["leases", [event("leased", "A", "1", { until: now + H, title: "One" })]],
      ["leases", [event("idle", "B")]],
      ["leases", [event("done", "A", "1"), event("idle", "A")]],
      ["leases", [event("idle", "A")]],
    ],
  },
  { name: "notes", files: { [READER_STATE]: notes }, now, steps: [["notes"], ["notes"], ["outbox"]] },
  { name: "notes in hebrew", files: { [READER_STATE]: notes }, now, steps: [["lang", "he"], ["notes"], ["lang", "en"], ["notes"]] },
  { name: "notes in english", files: { [READER_STATE]: notes }, now, steps: [["lang", "en"], ["notes"]] },
  { name: "told before", files: { [READER_STATE]: JSON.stringify({ requests: { "1": req(1), "2": req(2) }, notes: { extra: 1, waitingCount: 5, waitingDay: "2027-01-01", overdueTold: ["chat:late"] }, chats: { late: { title: "late", readAt: 1, scheduled: true, dueAt: 1 } } }) }, now, steps: [["notes"], ["notes"]] },
  { name: "grown", files: { [READER_STATE]: JSON.stringify({ requests: { "1": req(1), "2": req(2) }, notes: { waitingCount: 1, waitingDay: "2027-01-01" } }) }, now, steps: [["notes"]] },
  { name: "none waiting", files: { [READER_STATE]: JSON.stringify({ notes: { waitingDay: "2026-01-01" } }) }, now, steps: [["notes"]] },
  { name: "notes off", files: { [READER_STATE]: JSON.stringify({ settings: { notifyOn: false }, requests: { "1": req(1) }, queue: { on: true } }) }, now, steps: [["notes"], ["tell", "t", "b"], ["leases", [event("done", "A", "1")]]] },
];

test("gemini reader outbox: Rust identity fixture", async (t) => {
  t.mock.method(globalThis.crypto, "getRandomValues", <T>(a: T): T => a);
  // The chosen language is one for the process: a case that does not choose one runs before those that do.
  const out = await runReaderCases(cases, {
    outbox: (r) => r.researchOutbox(),
    leases: (r, raw) => r.leaseEvents(raw),
    notes: (r) => (r as unknown as { checkNotes(): Promise<boolean> }).checkNotes(),
    tell: async (r, title: string, body: string) => (r as unknown as { tell(n: object): void }).tell({ title, body, path: "#/x" }),
    lang: async (_r, lang: "he" | "en") => setUiLang(lang),
  });
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("gemini_reader_outbox", out);
  assert.deepEqual(readGolden("gemini_reader_outbox").map((value: unknown) => JSON.stringify(value)), out.map((value) => JSON.stringify(value)));
});
