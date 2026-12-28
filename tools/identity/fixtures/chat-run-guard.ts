/** Golden cases for chat_run_guard.rs and attach_outline.rs (CP2.1): chat-run-guard.ts, attach-outline.ts. Made-up data only. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { mock } from "node:test";
import { folderOutline, sizeText, zipOutline } from "../../../packages/core/src/attach-outline.js";
import { CHAT_GUARD_EVERY_MS, chatGuardOn, PROGRESS_EVENTS, watchChatTurns } from "../../../packages/core/src/chat-run-guard.js";
import { writeGolden } from "../golden.mjs";

/* eslint-disable @typescript-eslint/no-explicit-any */
const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });

add("const", null, [CHAT_GUARD_EVERY_MS, [...PROGRESS_EVENTS]]);
for (const setting of [undefined, true, false]) for (const unattended of [false, true]) for (const personaId of [undefined, "", "p"]) for (const group of [undefined, [], ["a"]]) add("on", { setting: setting ?? null, unattended, personaId: personaId ?? null, group: group?.length ?? 0 }, chatGuardOn({ ...(setting === undefined ? {} : { setting }), unattended, ...(personaId === undefined ? {} : { personaId }), ...(group ? { group } : {}) }));

mock.timers.enable({ apis: ["setInterval"] });
const status = (s: string) => ({ type: "status", status: s });
const call = (name: string, input?: unknown) => ({ type: "tool_call", name, ...(input === undefined ? {} : { input }) });
const MIN = 60_000;
type Op = { e: unknown } | { tick: number } | { wait: number } | { set: Record<string, unknown> };
const steps = (n: number, f: (i: number) => unknown): Op[] => Array.from({ length: n }, (_, i) => ({ e: f(i) }));
const run = status("running");
const scripts: Array<{ set: Record<string, unknown>; ops: Op[] }> = [];
for (const set of [{}, { auto: 15 }, { auto: 0 }, { on: false }, { on: false, auto: 5 }, { stall: 2, requests: 5, max: 130 }, { auto: 3, requests: 5 }]) {
  for (const ops of [
    [{ e: run }, { tick: 0 }, { tick: 9 }, { tick: 2 }, { tick: 20 }, { tick: 200 }],
    [{ e: run }, ...steps(4, () => call("read_file", { path: "a" })), { tick: 30 }],
    [{ e: run }, ...steps(100, (i) => call("read_file", { path: `${i}` })), { tick: 30 }],
    [{ e: run }, ...steps(30, (i) => call("search", { q: i % 2, b: 1 })), { tick: 5 }, { tick: 6 }, { tick: 30 }],
    [{ e: run }, { tick: 0 }, { wait: 9 }, { e: { type: "assistant" } }, { tick: 0 }, { tick: 9 }, { tick: 9 }],
    [{ e: run }, { e: status("waiting") }, { tick: 0 }, { tick: 60 }, { tick: 60 }, { e: run }, { tick: 0 }, { tick: 60 }],
    [{ e: run }, { tick: 0 }, { set: { hold: true } }, { tick: 60 }, { set: { hold: false } }, { tick: 9 }, { tick: 20 }],
    [{ e: run }, { tick: 0 }, { set: { touched: 5 } }, { tick: 14 }, { set: { touched: 6 } }, { tick: 14 }, { tick: 30 }],
    [{ e: run }, { tick: 0 }, { e: { type: "tool_result" } }, { e: { type: "run_guard" } }, { tick: 60 }, { e: status("idle") }, { tick: 60 }, { e: call("x") }, { e: run }, { tick: 0 }, { tick: 60 }],
    [{ e: status("waiting") }, { e: call("x") }, { tick: 60 }, { e: run }, ...steps(4, () => call("run_command", { command: "git push --force" })), { tick: 60 }],
    [{ e: run }, ...steps(4, () => call("list_files")), { e: status("idle") }, { e: run }, ...steps(4, () => call("list_files"))],
    // A limit that does not stop the turn leaves the no-progress clock running.
    [{ e: run }, { tick: 121 }, { tick: 2 }, { tick: 14 }, { tick: 20 }],
    [{ e: run }, ...steps(5, () => call("read_file", { path: "a" })), { tick: 2 }, { tick: 14 }, { tick: 20 }],
  ] as Op[][]) scripts.push({ set, ops });
}
for (const script of scripts) {
  const s: Record<string, any> = { on: true, hold: false, touched: 0, ...script.set };
  let now = 1_000_000;
  let listener: (e: any) => void = () => undefined;
  let got: unknown[] = [];
  const stop = watchChatTurns(
    { on: (_n, f) => void (listener = f), off: () => undefined, runGuardAdvice: (reason) => got.push({ advise: reason }), note: (note) => got.push({ note }), stop: () => got.push("stop") },
    {
      on: () => s.on,
      limits: () => ({ ...(s.max ? { maxMinutes: s.max } : {}), ...(s.stall ? { stallMinutes: s.stall } : {}), ...(s.requests ? { maxRequests: s.requests } : {}) }),
      now: () => now,
      everyMs: 1,
      autoStop: () => s.auto,
      hold: () => s.hold,
      touched: () => s.touched,
      onStuck: (minutes) => got.push({ stuck: minutes }),
    },
  );
  const out: unknown[] = [];
  for (const op of script.ops) {
    got = [];
    if ("e" in op) listener(op.e);
    else if ("set" in op) Object.assign(s, op.set);
    else if ("wait" in op) now += op.wait * MIN;
    else {
      now += op.tick * MIN;
      mock.timers.tick(1);
    }
    await new Promise((r) => setImmediate(r));
    out.push(got);
  }
  stop();
  add("watch", script, out);
}
mock.timers.reset();

for (const n of [0, 1, 1023, 1024, 1535, 1536, 1048575, 1048576, 1310720, 2883584, 1073741823, 1073741824, 1342177280, 5e12]) add("size", n, sizeText(n));

const tree: Array<[string, number | null]> = [
  ["README.md", 10], ["readme2.txt", 1], ["package.json", 1536], ["Cargo.toml", 0], ["a.uproject", 1023], ["b.sln", 1024], ["ProjectSettings/ProjectVersion.txt", 5], ["src/b.ts", 1], ["src/A.ts", 1], ["src/a2.ts", 1], ["src/a_b.ts", 1], ["src/a-b.ts", 1], ["src/a.b.ts", 1], ["src/deep/one/two/three/four.txt", 3], ["src/אב.txt", 2], ["src/אגוז.txt", 2],
  ["node_modules/x/package.json", 1], [".git/config", 1], [".env", 1], ["build/out.bin", 1], ["Zeta/z.txt", 1310720], ["empty", null], ["alpha/go.mod", 1], ["Library/x", 1], ["libraryx/x", 1],
];
const dir = mkdtempSync(join(tmpdir(), "outline-"));
for (const [path, size] of tree) {
  if (size === null) mkdirSync(join(dir, path), { recursive: true });
  else {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), Buffer.alloc(size));
  }
}
for (const [max, depth] of [[150, 3], [150, 0], [5, 3], [0, 3], [12, 1]]) add("folder", { tree, max, depth }, await folderOutline(dir, { max: max!, depth: depth! }));
add("folder", { tree: [], max: 10, depth: 3 }, await folderOutline(join(dir, "missing")));
rmSync(dir, { recursive: true, force: true });

function zip(names: string[], count = names.length): Buffer {
  const entries = names.map((name) => {
    const n = Buffer.from(name, "utf8");
    const head = Buffer.alloc(46);
    head.writeUInt32LE(0x02014b50, 0);
    head.writeUInt16LE(n.length, 28);
    return Buffer.concat([head, n]);
  });
  const body = Buffer.concat(entries);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(count, 10);
  end.writeUInt32LE(0, 16);
  return Buffer.concat([body, end]);
}
const names = ["readme.md", "a/", "a/package.json", "a/b/package.json", "__MACOSX/x", "a/.git/config", "a/node_modules/x", "node_modules", "x__MACOSX/y", "dup", "dup", "../up", "/abs", "אב.txt", "g.csproj", "p/Cargo.TOML", "projectsettings/projectversion.txt", "go.mod"];
const bytes = [zip(names), zip(names, 3), zip(names, 500), zip([]), Buffer.from("not a zip at all, but long enough"), Buffer.alloc(5), zip(names).subarray(0, 60), Buffer.concat([zip(["a"]), Buffer.from("tail")])];
for (const data of bytes) {
  for (const max of [150, 2]) {
    let out: unknown;
    try {
      out = zipOutline(data, max);
    } catch (e) {
      out = { error: (e as Error).message };
    }
    add("zip", { hex: data.toString("hex"), max }, out);
  }
}
writeGolden("chat-run-guard", cases);
