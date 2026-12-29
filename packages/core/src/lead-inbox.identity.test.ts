/** The cases lead_inbox.rs replays (inbox and morning pass). Made-up data only. `KESHER_GOLDEN_WRITE=1` writes. */
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { morningProposals, plainShort, titleSimilarity, type MorningTask } from "@kesher/shared";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { LeadInbox } from "./lead-inbox.js";
import { LeadMorning } from "./lead-morning.js";

process.env.TZ = "UTC";
const DAY = 86_400_000;
const HOUR = 3_600_000;
const T0 = Date.UTC(2026, 11, 14, 8, 0, 0);
const task = (id: string, title: string, over: Record<string, unknown> = {}): MorningTask => ({ id, title, status: "waiting", runBy: "codex", addedAt: T0 - DAY, ...over }) as MorningTask;

const board: MorningTask[] = [
  task("a1", "Fix the login page crash", { addedAt: T0 - 3 * DAY }), task("a2", "fix the Login page crash!", { addedAt: T0 - 2 * DAY }), task("a3", "Fix bug"), task("a4", "Fix bug"),
  task("h1", "תיקון קריסה במסך הראשי"), task("h2", "תיקון קריסה במסך הראשי", { kind: "research" }), task("h3", "תיקון קריסה במסך, הראשי", { addedAt: undefined }),
  task("s1", "Old waiting one about flights", { addedAt: T0 - 50 * DAY }), task("s2", "Old queued thing", { addedAt: T0 - 90 * DAY, status: "queued" }), task("s3", "Old standing research", { addedAt: T0 - 90 * DAY, standing: true }),
  task("p1", "travel flights page", { priority: "high" }), task("p2", "autonomy research queue", { priority: "low" }), task("p3", "hub phone app", { priority: "high", category: "0b" }),
  task("p4", "unity game engine", { priority: "low", runBy: "opencode" }), task("p5", "study cards", { priority: "high", runBy: "opencode", category: "0a" }),
  task("b1", "A big change", { size: "L" }), task("b2", "Long goal here", { goal: "g".repeat(2501) }), task("b3", "Long goal but sized", { goal: "g".repeat(2501), size: "S" }), task("b4", "Big research", { size: "L", kind: "research" }),
  task("b5", "Another large item", { size: "L" }), task("b6", "Third large item", { size: "L" }), task("b7", "Fourth large item", { size: "L" }), task("b8", "Fifth large item", { size: "L", status: "deferred-quota" }),
  task("d1", "Running large", { size: "L", status: "running" }), task("t", `${"long title ".repeat(20)}end`, { size: "L" }),
];

async function cases(): Promise<unknown[]> {
  const root = mkdtempSync(join(tmpdir(), "ki-"));
  try {
    const out: unknown[] = [];
    for (const [text, max] of [["  <b>Hi</b>&amp; <script>x()</script> there\n\t", 140], ["<STYLE>a{}</style><p>אב&nbsp;גד</p>", 5], ["abcdef", 1], ["abc def", 5], ["a<script>open", 40], ["", 3]] as const) out.push({ fn: "short", text, max, value: plainShort(text, max) });
    for (const [a, b] of [["Fix the login page", "fix login page"], ["a b c", "abc"], ["שלום עולם גדול", "שלום עולם"], ["x1 y2 z3", "X1, y2 - z3"]] as const) out.push({ fn: "similar", a, b, value: titleSimilarity(a, b) });
    out.push({ fn: "proposals", now: T0, tasks: board, decided: [], value: morningProposals(board, T0) });
    const decided = ["close:a2:dup:a1", "split:b1", "split:b2"];
    out.push({ fn: "proposals", now: T0, tasks: board, decided, value: morningProposals(board, T0, (id) => decided.includes(id)) });

    const file = join(root, "i.json");
    const start = JSON.stringify([{ id: "old", text: "kept", from: "lead", read: false, extra: 1 }, { id: 5, text: "no" }, null, { id: "r", text: "was read", from: "lead", read: true }]);
    writeFileSync(file, start);
    let clock = T0;
    const inbox = await new LeadInbox(file, () => clock).load();
    const steps: unknown[] = [];
    const flush = () => (inbox as unknown as { saving?: Promise<void> }).saving;
    const step = async (op: Record<string, unknown>, value: unknown) => {
      await flush();
      const made = value as { id?: string };
      steps.push({ ...op, ...(op.op === "send" || op.op === "reply" ? { id: made.id } : {}), at: clock, value, file: readFileSync(file, "utf8"), list: inbox.list() });
    };
    await step({ op: "pending", keep: true }, inbox.pending(true));
    await step({ op: "pending", keep: false }, inbox.pending());
    await step({ op: "pending", keep: false }, inbox.pending());
    for (const [kind, text] of [["decision", "<i>pick</i> one"], ["nonsense", "x".repeat(700)], ["move-ask", "שאלה"]] as const) { clock++; await step({ op: "send", kind, text }, inbox.send(kind, text)); }
    for (const [text, replyTo] of [["ok &lt;done&gt;", "abc-_1"], ["y".repeat(900), "bad id"], ["z", "q".repeat(17)], ["w", null]] as const) { clock++; await step({ op: "reply", text, replyTo }, inbox.reply(text, replyTo ?? undefined)); }
    for (let i = 0; i < 100; i++) inbox.send("question", `n${i}`);
    await flush();
    out.push({ fn: "inbox", start, steps, capped: inbox.list().length });

    const mfile = join(root, "m.json");
    const mstart = JSON.stringify({ lastDay: "2026-12-13", pending: [{ id: "bad" }], memory: [{ key: "split:b1", decision: "reject", at: T0 - DAY, x: 1 }, { key: "old", decision: "later", at: T0 - DAY }, { key: "k".repeat(121), decision: "approve", at: T0 }, { key: "z", decision: "maybe", at: T0 }] });
    writeFileSync(mfile, mstart);
    let calls: unknown[] = [];
    let settings: Record<string, unknown> | undefined;
    let refuse = false;
    const morning = await new LeadMorning({
      file: mfile, now: () => clock, settings: () => settings as never, tasks: async () => board, notify: (n) => calls.push(["notify", n]),
      actors: {
        setPriority: async (id, to) => { calls.push(["priority", id, to]); if (refuse) throw new Error("refused"); },
        skip: async (id, note) => { calls.push(["skip", id, note]); if (refuse) throw new Error("refused"); },
        forClaude: (kind, text) => calls.push(["claude", kind, text]),
      },
    }).load();
    const msteps: unknown[] = [];
    const mstep = async (op: Record<string, unknown>, run: () => Promise<unknown> | unknown) => {
      calls = [];
      let value: unknown;
      try { value = (await run()) ?? null; } catch (e) { value = (e as Error).message; }
      await (morning as unknown as { saving?: Promise<void> }).saving;
      msteps.push({ ...op, at: clock, value, calls, list: morning.list(), size: morning.memorySize(), file: readFileSync(mfile, "utf8") });
    };
    for (const [at, s] of [[T0, undefined], [T0, { on: true, time: "08:01" }], [T0 - HOUR, { on: true, time: "nope" }], [T0 + 90_000, { on: true, time: "08:01" }], [T0 + 2 * HOUR, { on: true, time: "08:01" }]] as const) {
      clock = at;
      settings = s as never;
      await mstep({ op: "tick", settings: s ?? null }, () => morning.tick());
    }
    const ids = () => morning.list();
    const first = (kind: string) => ids().find((p) => p.action.type === kind)!.id;
    for (const [kind, decision, fail] of [["close", "approve", true], ["close", "approve", false], ["priority", "approve", false], ["split", "approve", false], ["close", "later", false], ["split", "reject", false]] as const) {
      const id = first(kind);
      clock += 1000;
      refuse = fail;
      await mstep({ op: "decide", id, decision, refuse: fail }, () => morning.decide(id, decision));
    }
    await mstep({ op: "decide", id: "gone", decision: "approve", refuse: false }, () => morning.decide("gone", "approve"));
    clock += 21 * HOUR;
    await mstep({ op: "run" }, () => morning.run());
    out.push({ fn: "morning", start: mstart, tasks: board, steps: msteps });
    out.push({ fn: "noFile", present: existsSync(join(root, "none")) });
    return out;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("lead inbox and morning pass Rust identity", async () => {
  const c = await cases();
  // Ids are random: the fixture keeps the ones it was written with.
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("lead_inbox", c);
  const plain = (x: unknown[]) => x.map((v) => JSON.stringify(v).replace(/(\\?"(?:id|replyTo)\\?":\\?")[0-9a-f]{8}(?=\\?")/g, "$1*"));
  assert.deepEqual(plain(readGolden("lead_inbox")), plain(c));
});
