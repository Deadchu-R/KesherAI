/** The cases external_agents.rs replays. Made-up data only. `KESHER_GOLDEN_WRITE=1` writes the fixture. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { cleanExternalInput, ExternalAgents, parseHelperTrailer } from "./external-agents.js";
import { setUiLang } from "./ui-lang.js";

process.env.TZ = "UTC";
const T0 = Date.UTC(2026, 11, 14, 21, 0, 0);
const MIN = 60_000;
const SHA = (n: number) => n.toString(16).padStart(40, "0");
const commit = (n: number, id: string | null, subject: string, at = T0) => `${SHA(n)}\x1f${at / 1000}\x1f${subject}\n\nbody${id ? `\nHelper: ${id}` : ""}\n\x1e`;

type Op = Record<string, unknown> & { op: string; at: number };

async function run(lang: "he" | "en", git: boolean, stored: string | null, ops: Op[]): Promise<unknown> {
  setUiLang(lang);
  let now = T0;
  let calls: unknown[] = [];
  let tip = SHA(1);
  let log = "";
  let fail: string | null = null;
  const ext = new ExternalAgents({
    observe: (s) => calls.push(["observe", s]), phone: (n) => calls.push(["phone", n]), now: () => now, manual: true,
    git: () => (git ? async (args) => { calls.push(["git", args]); if (args[0] === fail) throw new Error("offline"); return args[0] === "rev-parse" ? `${tip}\n` : args[0] === "log" ? log : ""; } : undefined),
    store: { load: async () => stored ?? undefined, save: (sha) => calls.push(["save", sha]) },
  });
  const steps = [];
  for (const o of ops) {
    calls = [];
    now = T0 + o.at;
    tip = (o.tip as string) ?? tip;
    log = (o.log as string) ?? "";
    fail = (o.fail as string) ?? null;
    let value: unknown = null;
    if (o.op === "report") value = ext.report(o.input as never);
    else if (o.op === "tick") ext.tick();
    else if (o.op === "watch") value = await ext.watch(o.always === true);
    else value = ext.fromLog(log);
    steps.push(JSON.parse(JSON.stringify({ ...o, tip, value, calls, list: ext.list() })) as unknown);
  }
  return { fn: "run", english: lang === "en", git, stored, t0: T0, steps };
}

async function cases(): Promise<unknown[]> {
  const out: unknown[] = [];
  const bodies = [
    null, [], "x", {}, { id: "../x", status: "running" }, { id: "a b", status: "running" }, { id: "a".repeat(41), status: "running" }, { id: "a", status: "paused" }, { id: "a", status: "running", title: 5 }, { id: "a", status: "running", step: null },
    { id: "a", status: "running", result: {} }, { id: "a", status: "running", steps: 0 }, { id: "a", status: "running", steps: 1.5 }, { id: "a", status: "running", steps: 201 }, { id: "a", status: "running", steps: "3" }, { id: "a.b_c-1", status: "done", title: `T\n${"x".repeat(500)}`, result: "ok\u0000\n done\u007f", step: " s ", steps: 5 }, { id: "a", status: "failed", title: " \n ", step: "", result: "א".repeat(500), steps: 200 },
  ];
  for (const body of bodies) out.push({ fn: "input", body, value: cleanExternalInput(body) });
  for (const message of ["Fix x\n\nHelper: claude-live\nCo-Authored-By: C", "a\n\nHelper: one\nHELPER:\ttwo  \n", "a\n\nHelper: a b\n", "see Helper: x", "a\r\n\r\nHelper: win\r\n", "Helper:", "Helper: " + "z".repeat(41), "x\u2028helper:ok", ""]) out.push({ fn: "trailer", message, value: parseHelperTrailer(message) ?? null });

  const rep = (at: number, input: Record<string, unknown>): Op => ({ op: "report", at, input });
  out.push(await run("he", true, null, [
    { op: "watch", at: 0 }, rep(0, { id: "h1", title: "Live notify", status: "running", steps: 4 }), { op: "watch", at: 1000 }, rep(1500, { id: "h1", status: "running", step: "read the code" }), { op: "tick", at: 2000 }, { op: "tick", at: 22_000 },
    { op: "watch", at: 2 * MIN, tip: SHA(2), log: commit(2, "h1", "Add a thing") + commit(3, "other", "Other work", T0 - 13 * 3600_000) + commit(4, null, "No trailer") + "junk\x1e" + commit(2, "h1", "Add a thing") },
    { op: "watch", at: 3 * MIN }, { op: "watch", at: 4 * MIN, tip: SHA(5), fail: "fetch", log: commit(5, "h1", "s".repeat(200)) }, { op: "watch", at: 5 * MIN, tip: "not-a-sha" }, { op: "watch", at: 5 * MIN, tip: SHA(6), fail: "rev-parse" }, { op: "watch", at: 5 * MIN, fail: "log" },
    rep(10 * MIN, { id: "h1", status: "running", step: "three" }), rep(20 * MIN, { id: "h1", status: "running", step: "four" }), rep(21 * MIN, { id: "h1", status: "running", step: "five", result: "so far" }), { op: "tick", at: 4 * 3600_000 }, rep(4 * 3600_000 + MIN, { id: "h1", status: "running" }), rep(4 * 3600_000 + 2 * MIN, { id: "h1", status: "done", result: "All good", title: "Renamed" }),
    { op: "log", at: 5 * 3600_000, log: commit(7, "h1", "after the end") + `${SHA(8)}\x1f\x1fNo time\n\nHelper: late\n\x1e` }, rep(6 * 3600_000, { id: "solo", status: "failed" }),
  ]));
  out.push(await run("en", true, SHA(1), [{ op: "watch", at: 0, tip: SHA(9), always: true, log: commit(9, "off", "one", T0 - MIN) + commit(10, "off", "two") }, rep(1000, { id: "e", status: "running", steps: 3, step: "a" }), rep(10 * MIN, { id: "e", status: "running", step: "b" })]));
  out.push(await run("en", true, null, [{ op: "watch", at: 0, always: true, tip: SHA(3), log: commit(3, "first", "s") }]));
  const many: Op[] = [];
  for (let i = 0; i < 34; i++) many.push(rep(i * 1000, { id: `r${i}`, status: i % 3 === 0 ? "running" : "done" }));
  out.push(await run("he", false, null, [...many, { op: "watch", at: MIN, always: true }]));
  setUiLang("he");
  return out;
}

test("external agents Rust identity", async () => {
  const c = await cases();
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("external_agents", c);
  assert.deepEqual(readGolden("external_agents").map((x) => JSON.stringify(x)), c.map((x) => JSON.stringify(x)));
});
