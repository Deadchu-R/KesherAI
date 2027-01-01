import assert from "node:assert/strict";
import { test } from "node:test";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { READER_STATE, runReaderCases, type ReaderCase } from "./test-reader-identity.js";

/** The cases `gemini_reader_agents.rs` replays. Made-up data only. */
const req = (id: number, more: object = {}) => ({ id, kind: "research", title: `KesherAI#${id} topic ${id}`, topic: `topic number ${id}`, at: 5, status: "asked", ...more });
const now = Date.UTC(2026, 11, 31, 22, 30);
const address = `https://hub.example/mcp/gemini/${"a".repeat(43)}`;

const full = JSON.stringify({
  agentAddress: address,
  requests: {
    "1": req(1),
    "2": req(2, { topic: "מחקר בעברית", category: "2", categoryManual: true }),
    "3": req(3, { deep: true }),
    "4": req(4, { status: "done" }),
    "5": req(5),
    "6": req(6),
    "7": req(7, { topic: "read C:\\Users\\somebody\\secret.txt and dana@example.com" }),
    "8": req(8),
  },
  queue: { on: false, agents: 5, order: [6], paused: [5], removed: [8], leases: { "1": { agent: "B", title: "T1", at: 10, until: now + 5000 }, "6": { agent: "A", title: "old", at: 1, until: 2 } }, log: { C: { lastPullAt: 3 }, A: { lastSubmitAt: 4, lastTitle: "x" } } },
  refill: { on: true, day: "2027-01-01", addedToday: 2, lastCheckAt: 100, next: [] },
  designDone: ["d1"],
});
const design = { designs: [{ id: "d1", title: "Design one", prompt: "Draw it" }, { id: "d2", title: "עיצוב", prompt: "ציירו" }], ending: "END" };

const cases: ReaderCase[] = [
  { name: "empty", files: {}, now, steps: [["queue"], ["category", 1, ""], ["act", 1, "up"], ["act", 1, "x"], ["act", "x", "top"], ["connector", "nope"], ["connector", ""], ["connector", `  ${address}  `], ["queue"], ["connector", null], ["configure", null], ["configure", { agents: 99, leaseHours: "0", everyHours: "x", refill: false }]] },
  {
    name: "queue",
    files: { [READER_STATE]: full },
    now,
    design,
    steps: [
      ["queue"],
      ["category", 99, ""], ["category", 1, "nope"], ["category", 1, 3], ["category", 1, "7"], ["category", "1", ""], ["category", 2, ""], ["category", 5, "1"],
      ["act", 99, "up"], ["act", 1.5, "up"], ["act", 1, "sideways"], ["act", 1, null],
      ["act", 5, "top"], ["act", 1, "down"], ["act", 1, "up"], ["act", 1, "pause"], ["act", 5, "resume"], ["act", 6, "remove"], ["act", 6, "restore"], ["act", 3, "up"], ["act", 4, "pause"],
    ],
  },
  {
    name: "settings",
    files: { [READER_STATE]: full },
    now,
    design: { designs: [{ id: "d2", title: "t", prompt: "p" }], ending: "" },
    steps: [
      ["configure", { agents: 2, leaseHours: 30, everyHours: 5.5 }],
      ["configure", { agents: "3", leaseHours: null, everyHours: null, on: "yes", refill: "no" }],
      ["configure", { agents: "many", refill: false }],
      ["configure", { address: "https://hub.example/mcp/other", agents: 8 }],
      ["configure", { address: "" }],
      ["configure", { address }],
      ["configure", []],
      ["connector", "https://hub.example/mcp/gemini/short"],
      ["connector", null],
      ["queue"],
    ],
  },
  { name: "no saved queue", files: { [READER_STATE]: JSON.stringify({ requests: { "1": req(1), "2": req(2) } }) }, now, steps: [["queue"], ["act", 2, "top"], ["configure", { refill: false }]] },
  { name: "turned on", files: { [READER_STATE]: JSON.stringify({ requests: { "1": req(1) } }) }, now: Date.UTC(2026, 11, 31, 9, 0), steps: [["configure", { on: true }], ["configure", { refill: true }], ["queue"]] },
  { name: "bad chat title", files: { [READER_STATE]: JSON.stringify({ requests: { "1": req(1) }, chats: { c: { title: 5, readAt: 1 } } }) }, now, steps: [["queue"], ["act", 1, "top"]] },
];

test("gemini reader agents: Rust identity fixture", async () => {
  const out = await runReaderCases(cases, {
    queue: (r) => r.agentQueue(),
    category: (r, id, category) => r.setPromptCategory(id, category),
    configure: (r, input) => r.configureAgents(input),
    connector: (r, a: string | null) => r.connectorAddress(a ?? undefined),
    act: (r, id, action) => r.queueAction(id, action),
  });
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("gemini_reader_agents", out);
  assert.deepEqual(readGolden("gemini_reader_agents").map((value: unknown) => JSON.stringify(value)), out.map((value) => JSON.stringify(value)));
});
