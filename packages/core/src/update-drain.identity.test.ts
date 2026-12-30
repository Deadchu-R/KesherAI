import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { updateWaitsOf, type UpdateWaitFacts } from "@kesher/shared";
import { DRAIN_NOTE, DRAIN_NOTIFY_MS, INSTALL_CODE_MS, UpdateDrain } from "./update-drain.js";
import { freeStateOf } from "./update-waits.js";
// @ts-expect-error The golden helper is plain JavaScript.
import { FIXTURES, readGolden, writeGolden } from "../../../tools/identity/golden.mjs";

type Op = ["begin"] | ["end", boolean] | ["at", number] | ["notice"] | ["make"] | ["use", "right" | "wrong" | "short"] | ["pending"] | ["elapsed"];

/** Runs the steps on a drain with a fake clock; what each step answers goes into the list. */
function drainRun(ops: Op[]): unknown[] {
  let clock = 1_000_000;
  const d = new UpdateDrain(() => clock);
  let code = "";
  const out: unknown[] = [];
  for (const op of ops) {
    switch (op[0]) {
      case "begin": d.begin(); out.push(null); break;
      case "end": d.end(op[1]); out.push(null); break;
      case "at": clock = op[1]; out.push(null); break;
      case "notice": out.push(d.takeLongNotice()); break;
      case "make": code = d.makeCode(); out.push({ len: code.length, urlSafe: /^[A-Za-z0-9_-]+$/.test(code) }); break;
      case "use": out.push(d.useCode(op[1] === "right" ? code : op[1] === "wrong" ? "x".repeat(32) : "abc")); break;
      case "pending": out.push(d.pending); break;
      case "elapsed": out.push(d.elapsedMs); break;
    }
  }
  return out;
}

const T0 = 1_000_000;
const DRAINS: Op[][] = [
  [["pending"], ["elapsed"], ["notice"], ["begin"], ["pending"], ["at", T0 + 5000], ["elapsed"], ["begin"], ["elapsed"], ["end", false], ["pending"], ["elapsed"]],
  [["begin"], ["at", T0 + DRAIN_NOTIFY_MS - 1], ["notice"], ["at", T0 + DRAIN_NOTIFY_MS], ["notice"], ["notice"], ["end", false], ["begin"], ["notice"]],
  [["use", "right"], ["make"], ["use", "wrong"], ["use", "short"], ["use", "right"], ["use", "right"]],
  [["make"], ["at", T0 + INSTALL_CODE_MS - 1], ["use", "right"], ["make"], ["at", T0 + INSTALL_CODE_MS * 2], ["use", "right"], ["use", "right"]],
  [["begin"], ["make"], ["end", true], ["pending"], ["use", "right"]],
  [["begin"], ["make"], ["end", false], ["use", "right"]],
  [["make"], ["make"], ["use", "right"], ["use", "right"]],
];

const NOW = 1_700_000_000_000;
const long = "  A   very\n long\t" + "name ".repeat(30);
const FACTS: UpdateWaitFacts[] = [
  { chats: [], downloads: [], updating: false, study: 0, engineBusy: 0, builds: [] },
  {
    chats: [
      { id: "c1", name: "Waiting one", status: "waiting", since: 5 },
      { id: "c2", name: long, status: "running", since: 7, model: "claude  opus" },
      { name: "שיחה בעברית", status: "running" },
    ],
    selfWork: { goal: "  fix the tests  " },
    downloads: [{ id: "d1", label: "model.gguf" }, { label: "other" }],
    updating: false,
    study: 2,
    agentTask: { id: "t1", title: "Port a module" },
    engineBusy: 1,
    builds: [{ key: "release:win", since: 9 }, { key: "night" }],
    localRuns: [{ kind: "image", since: 3 }, { kind: "3d" }],
    lead: { lastSeen: 42 },
  },
  {
    chats: Array.from({ length: 12 }, (_, i) => ({ id: `c${i}`, name: `chat ${i}`, status: i % 3 === 0 ? ("waiting" as const) : ("running" as const) })),
    selfWork: { ownProcess: true, goal: "   " },
    downloads: Array.from({ length: 10 }, (_, i) => ({ id: `d${i}`, label: `file ${i}` })),
    updating: true,
    study: 0,
    engineBusy: 0,
    builds: Array.from({ length: 10 }, (_, i) => ({ key: `b${i}:x` })),
    localRuns: Array.from({ length: 9 }, () => ({ kind: "video" as const })),
    lead: { lastSeen: 1, capped: true },
  },
  { chats: [{ name: "only waiting", status: "waiting" }], selfWork: {}, downloads: [], updating: false, study: 0, engineBusy: 0, builds: [{ key: "pack" }], localRuns: [] },
  { chats: [{ name: "x".repeat(80), status: "waiting" }, { name: "y".repeat(81), status: "waiting" }, { name: "é".repeat(90), status: "running" }], downloads: [], updating: false, study: 1, engineBusy: 0, builds: [] },
];

function cases(): unknown[] {
  return [
    { fn: "consts", out: { DRAIN_NOTIFY_MS, INSTALL_CODE_MS, DRAIN_NOTE } },
    ...DRAINS.map((ops) => ({ fn: "drain", ops, out: drainRun(ops) })),
    ...FACTS.map((facts) => ({ fn: "freeStateOf", facts, out: freeStateOf(facts) })),
    ...FACTS.map((facts) => ({ fn: "updateWaitsOf", facts, now: NOW, out: updateWaitsOf(facts, NOW) })),
  ];
}

test("update drain and update waits: the cases match the golden fixture", () => {
  const all = cases();
  // A first run (no fixture yet) or KESHER_GOLDEN_WRITE=1 writes the fixture; every other run compares.
  if (process.env.KESHER_GOLDEN_WRITE === "1" || !existsSync(join(FIXTURES as string, "update_drain.jsonl"))) writeGolden("update_drain", all);
  const want = readGolden("update_drain") as unknown[];
  assert.equal(want.length, all.length);
  all.forEach((c, i) => assert.equal(JSON.stringify(want[i]), JSON.stringify(c), `case ${i}`));
});
