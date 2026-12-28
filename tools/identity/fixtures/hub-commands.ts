/** Golden cases for hub_commands.rs (DH4.3): hub-commands.ts and hub-board.ts. Made-up data only. */
import { boardCommand, hubBoardSnapshot } from "../../../packages/core/src/hub-board.js";
import { agentLabelCommand, inboxCommand, type InboxCommandDeps } from "../../../packages/core/src/hub-commands.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });

// The inbox: each script says what the computer has and what fails.
interface Script {
  has: string[];
  drive?: Record<string, string>;
  note?: string;
  running?: boolean;
  stops?: boolean;
  fail?: Record<string, string>;
}
const all = ["fromDrive", "ask", "queue", "unqueue", "askNext", "built"];
const scripts: Script[] = [
  { has: all, drive: { rec1: "t1", rec2: "gone" } },
  { has: [] },
  { has: all, running: true, stops: true, note: "Queued behind another" },
  { has: all, running: true, stops: false, note: "started" },
  { has: all, fail: { run: "Over the daily limit.", ask: "", queue: "x".repeat(400), unqueue: "no", built: "no", skip: "cannot skip", running: "cannot tell" } },
  { has: all, fail: { stop: "busy" }, running: true },
  { has: all, fail: { ids: "unreadable" } },
  { has: all, fail: { askNext: "not saved" } },
  { has: all, drive: {}, fail: { fromDrive: "offline" } },
];
const actions = ["inbox-run", "inbox-cancel", "inbox-ask", "inbox-queue", "inbox-unqueue", "inbox-asknext", "inbox-built", "agent-label", "assign", "board"] as const;
for (const script of scripts) {
  for (const action of actions) {
    for (const task of ["t1", "rec1", "rec2", "nothing", "antigravity", "local"]) {
      if (action !== "inbox-asknext" && (task === "antigravity" || task === "local")) continue;
      for (const [on, note] of [[false, undefined], [true, "abc123"]] as const) {
        if (on && action !== "inbox-asknext" && action !== "inbox-built") continue;
        const log: unknown[] = [];
        const call = <T>(name: string, value: T, ...args: unknown[]) => {
          log.push([name, ...args]);
          return script.fail && name in script.fail ? Promise.reject(new Error(script.fail[name])) : Promise.resolve(value);
        };
        const has = (name: string) => script.has.includes(name);
        const deps: InboxCommandDeps = {
          ids: () => call("ids", ["t1", "t2"]),
          ...(has("fromDrive") ? { fromDrive: (r: string) => call("fromDrive", script.drive?.[r], r) } : {}),
          run: (id, by) => call("run", script.note === undefined ? undefined : { note: script.note }, id, by),
          running: (id) => call("running", script.running === true, id),
          stop: (id) => call("stop", script.stops === true, id),
          skip: (id) => call("skip", undefined, id),
          ...(has("ask") ? { ask: (id: string) => call("ask", undefined, id) } : {}),
          ...(has("queue") ? { queue: (id: string, by: string) => call("queue", undefined, id, by) } : {}),
          ...(has("unqueue") ? { unqueue: (id: string) => call("unqueue", undefined, id) } : {}),
          ...(has("askNext") ? { askNext: (e: string, v: boolean) => call("askNext", undefined, e, v) } : {}),
          ...(has("built") ? { built: (id: string, n?: string) => call("built", undefined, id, n ?? null) } : {}),
        };
        const reply = await inboxCommand(deps, action, task, { id: "dev1" }, on, note).catch((e: Error) => ({ error: e.message }));
        add("inbox", { ...script, action, task, on, ...(note ? { said: note } : {}) }, { reply, log });
      }
    }
  }
}

// Naming an agent.
for (const known of [true, false, "fails"] as const) {
  for (const label of [{}, { name: "Builder" }, { note: "n" }, { name: "", note: "" }, { name: "a", note: "b" }]) {
    for (const kept of ["same", "none", "empty"] as const) {
      const log: unknown[] = [];
      const reply = await agentLabelCommand(
        { known: async () => (known === "fails" ? Promise.reject(new Error("x")) : known), set: (_, l) => (log.push(l), kept === "same" ? l : kept === "empty" ? {} : undefined) },
        "run1",
        label,
      );
      add("label", { known, label, kept }, { reply, log });
    }
  }
}

// The board.
const task = (id: string, over: Record<string, unknown> = {}) => ({ id, title: `Task ${id}`, status: "open", priority: 3, updatedAt: "2026-03-10T12:00:00.000Z", ...over });
const boards: unknown[][] = [
  [],
  [
    task("t1", { title: "[CoolDown] tidy", result: "  first   line \nsecond" }),
    task("t2", { title: " [ cooldown]", priority: 1, status: "claimed", owner: "claude" }),
    task("t3", { title: "[Fable] story", status: "blocked", owner: "roee", forKesher: true, updatedAt: "not a date" }),
    task("t4", { title: "[cool  down]", status: "done", owner: "kesher", result: "", updatedAt: "2026-03-11" }),
    task("t5", { category: "fable", size: "small", forKesher: false }),
    task("t6", { category: "cooldown", title: "[fable] kept", owner: "" }),
    task("t7", { category: "other", title: "[FABLE]", priority: 0 }),
    task("t8", { priority: 500, updatedAt: "1969-01-01T00:00:00Z" }),
    task("bad id", {}),
    task("t9", { title: "   " }),
    task("t10", { status: "odd" }),
    task("t11", { title: "x".repeat(250), result: "r".repeat(400), priority: 2.7 }),
  ],
  Array.from({ length: 90 }, (_, i) => task(`a${i}`, { priority: (i % 5) + 1, status: ["open", "claimed", "blocked"][i % 3], updatedAt: `2026-03-10T12:${String(i % 60).padStart(2, "0")}:00Z` })),
  Array.from({ length: 30 }, (_, i) => task(`d${i}`, { status: "done", title: "ש".repeat(150), result: "תוצאה ".repeat(60), updatedAt: `2026-03-${String((i % 28) + 1).padStart(2, "0")}T10:00:00Z` })),
  [...Array.from({ length: 20 }, (_, i) => task(`o${i}`, { title: "y".repeat(300), result: "z".repeat(300) })), ...Array.from({ length: 5 }, (_, i) => task(`p${i}`, { status: "done", result: "z".repeat(300) }))],
  [...Array.from({ length: 60 }, (_, i) => task(`q${i}`, { title: "w".repeat(120), result: "v".repeat(200) })), ...Array.from({ length: 20 }, (_, i) => task(`r${i}`, { status: "done", title: "w".repeat(120) }))],
];
for (const tasks of boards) add("snapshot", tasks, hubBoardSnapshot({ tasks } as never));

const commands = [{ op: "reopen" }, { op: "raise" }, { op: "for-kesher", on: true }, { op: "for-kesher", on: false }, { op: "note", text: "n".repeat(1200) }, { op: "note", text: "שלום" }, { op: "delete" }];
const tasks = [task("open"), task("done", { status: "done" }), task("top", { priority: 1 }), task("low", { priority: 1.5, status: "blocked" })];
for (const id of ["open", "done", "top", "low", "missing"]) {
  for (const command of commands) {
    const log: unknown[] = [];
    const reply = await boardCommand({ read: async () => ({ tasks }), change: async (by: string, changes: unknown[]) => void log.push([by, changes]) } as never, id, command as never);
    add("board", { tasks, id, command }, { reply, log });
  }
}
writeGolden("hub-commands", cases);
