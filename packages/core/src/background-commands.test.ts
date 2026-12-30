import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtemp, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import type { AgentTool } from "@kesher/agent";
import type { ChildProcess } from "node:child_process";
import { waitFor } from "./test-util.js";
import { BackgroundCommands, duration, isLowMemory, LOW_MEMORY_NOTE, RUNNING_PER_CHAT, RUNNING_TOTAL, tailLines } from "./background-commands.js";

/** A fake process: write to `out`, end it with `exit(code)`. */
class Fake extends EventEmitter {
  stdout = new PassThrough();
  stderr = new PassThrough();
  pid = 4000 + Math.floor(Math.random() * 1000);
  killed = false;
  kill() {
    this.killed = true;
    return true;
  }
  exit(code: number | null) {
    this.emit("close", code);
  }
}

async function setup() {
  const dir = await mkdtemp(join(tmpdir(), "bg-"));
  const sent: Array<{ convId: string; text: string }> = [];
  const woke: string[] = [];
  const procs: Fake[] = [];
  const killed: Array<number | undefined> = [];
  let t = 1_000_000;
  /** What the "OS" says each pid's process started at (restart tests); unknown pids are gone. */
  const osStart = new Map<number, number>();
  const mk = () =>
    new BackgroundCommands({
      dir,
      send: async (convId, text) => void sent.push({ convId, text }),
      onWake: (c) => void woke.push(c),
      spawn: () => {
        const f = new Fake();
        procs.push(f);
        return f as unknown as ChildProcess;
      },
      kill: (pid, child) => {
        killed.push(pid);
        (child as unknown as Fake | undefined)?.kill();
      },
      startedAtOf: async (pid) => osStart.get(pid),
      now: () => t,
      // Never the real free memory: on a loaded computer a command still running after 5 s would be stopped for low
      // memory, and its output would end with that note.
      memory: () => ({ free: 8 * 1024 ** 3, total: 16 * 1024 ** 3 }),
    });
  return { dir, sent, woke, procs, killed, osStart, mk, tick: (ms: number) => (t += ms) };
}

const flush = () => new Promise((r) => setTimeout(r, 30));
/** A log file's text, or "" while it is not on the disk yet (the stream opens it on its own time). */
const readOrEmpty = (file: string): Promise<string> => readFile(file, "utf8").catch(() => "");

/** Polls until `cond` holds (up to ~10 s): a fixed sleep is too short on a slow Windows runner, where file writes lag. */
async function until(cond: () => boolean): Promise<void> {
  for (let i = 0; i < 400 && !cond(); i++) await new Promise((r) => setTimeout(r, 25));
}

test("duration and tailLines", () => {
  assert.equal(duration(134_000), "2m 14s");
  assert.equal(duration(45_000), "45s");
  assert.equal(duration(3_900_000), "1h 05m");
  assert.deepEqual(tailLines("a\nb\nc\n", 2), ["b", "c"]);
  assert.deepEqual(tailLines("ok 1\nERROR x\nok 2\nerror y\n", 5, "error"), ["ERROR x", "error y"]);
  assert.equal(tailLines(Array.from({ length: 500 }, (_, i) => `l${i}`).join("\n"), 9999).length, 200);
});

test("start returns at once; output tail and grep; the output is a file", async () => {
  const s = await setup();
  const bg = s.mk();
  const c = await bg.run("c1", "npm run build", "/p");
  assert.equal(c.state, "running");
  s.procs[0]!.stdout.write("compiling\nwarning: a\nERROR boom\n");
  // The log stream reaches the disk on its own time (slow on the Windows runner): wait for it, not a fixed 30 ms.
  await waitFor(async () => /ERROR boom/.test(await readOrEmpty(c.file)));
  const tools = bg.tools("c1");
  const out = tools.find((t) => t.spec.name === "command_output")!;
  const r = await out.run({ id: c.id, grep: "error" }, { signal: new AbortController().signal, recordChange: () => undefined });
  assert.match(r.output, /ERROR boom/);
  assert.doesNotMatch(r.output, /compiling/);
  await assert.rejects(out.run({ id: "nope" }, { signal: new AbortController().signal, recordChange: () => undefined }), /No background command/);
  const list = await tools.find((t) => t.spec.name === "commands")!.run({}, { signal: new AbortController().signal, recordChange: () => undefined });
  assert.match(list.output, /npm run build/);
});

test("stop kills the process; no wake turn for a stop", async () => {
  const s = await setup();
  const bg = s.mk();
  const c = await bg.run("c1", "node server.js", "/p");
  assert.equal(await bg.stop("c1", c.id), true);
  assert.equal(c.state, "stopped");
  assert.equal(s.procs[0]!.killed, true);
  s.procs[0]!.exit(null);
  await flush();
  assert.equal(s.sent.length, 0);
  assert.equal(await bg.stop("c1", c.id), false);
  assert.equal(await bg.stop("other", c.id), false);
});

test("an exit wakes the chat with the last 30 lines, once, and tells the phone", async () => {
  const s = await setup();
  const bg = s.mk();
  const c = await bg.run("c1", "npm test", "/p");
  s.procs[0]!.stdout.write(Array.from({ length: 50 }, (_, i) => `line ${i}`).join("\n") + "\n");
  s.tick(134_000);
  s.procs[0]!.exit(2);
  await waitFor(() => s.sent.length > 0); // a fixed 30 ms was too short on a slow CI runner
  assert.equal(c.state, "exited");
  assert.equal(c.exit, 2);
  assert.equal(s.sent.length, 1);
  assert.deepEqual(s.woke, ["c1"]);
  const m = s.sent[0]!.text;
  assert.match(m, /^\[KesherAI\] Background command finished: npm test \(exit 2, 2m 14s\)/);
  assert.match(m, /line 49/);
  assert.match(m, /line 20/);
  assert.doesNotMatch(m, /line 19\b/);
});

test("limits: 4 per chat, 12 in all", async () => {
  const s = await setup();
  const bg = s.mk();
  for (let i = 0; i < RUNNING_PER_CHAT; i++) await bg.run("c1", `cmd ${i}`, "/p");
  await assert.rejects(bg.run("c1", "one more", "/p"), /already has 4/);
  for (const chat of ["c2", "c3"]) for (let i = 0; i < RUNNING_PER_CHAT; i++) await bg.run(chat, `cmd ${i}`, "/p");
  assert.equal(bg.list().filter((c) => c.state === "running").length, RUNNING_TOTAL);
  await assert.rejects(bg.run("c4", "x", "/p"), /already 12/);
});

test("deleting the chat kills its processes and removes its files", async () => {
  const s = await setup();
  const bg = s.mk();
  const a = await bg.run("c1", "a", "/p");
  const b = await bg.run("c2", "b", "/p");
  await bg.forget("c1");
  assert.equal(s.procs[0]!.killed, true);
  assert.equal(s.procs[1]!.killed, false);
  assert.equal(bg.list("c1").length, 0);
  assert.equal(bg.list("c2")[0]!.id, b.id);
  await waitFor(() => stat(a.file).then(() => false, () => true));
  assert.equal(s.sent.length, 0);
});

test("on restart a command still marked running is killed by pid and marked ended with KesherAI", async () => {
  const s = await setup();
  const first = s.mk();
  const c = await first.run("c1", "npm run dev", "/p");
  s.osStart.set(c.pid!, c.startedAt + 300); // the same process, still running
  const second = s.mk();
  await second.start();
  assert.deepEqual(s.killed, [c.pid]);
  const again = second.list("c1")[0]!;
  assert.equal(again.state, "ended");
  const listed = await second.tools("c1").find((t) => t.spec.name === "commands")!.run({}, { signal: new AbortController().signal, recordChange: () => undefined });
  assert.match(listed.output, /ended with KesherAI/);
});

test("the output file is a ring: past 5 MB the older half is dropped", async () => {
  const s = await setup();
  const bg = s.mk();
  const c = await bg.run("c1", "yes", "/p");
  const chunk = "x".repeat(1023) + "\n";
  for (let i = 0; i < 5300; i++) s.procs[0]!.stdout.write(chunk);
  s.procs[0]!.stdout.write("THE END\n");
  // The writes are queued, one file append each: wait until the last line is in the file. A loaded computer can need far
  // more than the few seconds this takes alone, so the deadline is generous.
  const deadline = Date.now() + 120_000;
  while (!(await readFile(c.file, "utf8")).endsWith("THE END\n") && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100));
  const text = await readFile(c.file, "utf8");
  assert.ok(text.endsWith("THE END\n"));
  assert.ok(text.length <= 5 * 1024 * 1024 + 1024, `size ${text.length}`);
  assert.ok(text.length > 1024 * 1024, "keeps the recent part");
});

test("run_command wrap: background starts one, plain calls pass through", async () => {
  const s = await setup();
  const bg = s.mk();
  const calls: unknown[] = [];
  const orig: AgentTool = { risk: "exec", spec: { name: "run_command", description: "", inputSchema: { type: "object", properties: {} } }, run: async (i) => (calls.push(i), { output: "plain" }) };
  const w = bg.wrap("c1", orig);
  const ctx = { signal: new AbortController().signal, recordChange: () => undefined, workspace: "/p" };
  assert.equal((await w.run({ command: "ls" }, ctx)).output, "plain");
  const r = await w.run({ command: "npm run build", background: true }, ctx);
  assert.match(r.output, /Started in the background \(id [0-9a-f]{8}\)/);
  assert.equal(calls.length, 1);
  assert.equal(w.risk, "exec");
  assert.equal(bg.wrap("c1", { ...orig, spec: { ...orig.spec, name: "read_file" } }).spec.name, "read_file");
  await assert.rejects(w.run({ command: "x", background: true }, { ...ctx, workspace: undefined as unknown as string }), /no project folder/);
});

test("on restart a pid the OS gave to another program (or a gone process) is never killed", async () => {
  const s = await setup();
  const first = s.mk();
  const a = await first.run("c1", "npm run dev", "/p");
  await first.run("c1", "npm run build", "/p");
  s.osStart.set(a.pid!, a.startedAt + 3_600_000); // pid reused by a program started an hour later
  // b: gone (no start time)
  const second = s.mk();
  await second.start();
  assert.deepEqual(s.killed, []);
  assert.ok(second.list("c1").every((c) => c.state === "ended"));
});

test("adopt: a foreground process moves in with its output so far, keeps writing, and wakes the chat at its end", async () => {
  const s = await setup();
  const bg = s.mk();
  const f = new Fake();
  const d = bg.detachFor("c1", "npm test", "/p", "call1");
  const note = d.adopt(f as unknown as ChildProcess, "before\n");
  assert.match(note ?? "", /moved to the background as [0-9a-f]{8}/);
  f.stdout.write("after\n");
  const c = bg.list("c1")[0]!;
  // Wait for the write to land (CI 0.6.587 on Windows read only "before" after a fixed 30 ms).
  await waitFor(async () => (await readOrEmpty(c.file)).includes("after"));
  assert.equal(await readFile(c.file, "utf8"), "before\nafter\n");
  assert.equal(s.procs.length, 0, "nothing was started again");
  f.exit(0);
  await until(() => s.sent.length > 0);
  assert.equal(bg.list("c1")[0]!.state, "exited");
  assert.equal(s.sent.length, 1);
});

test("adopt refuses at the per-chat limit; the Run in background button hands over the call's process once", async () => {
  const s = await setup();
  const bg = s.mk();
  for (let i = 0; i < RUNNING_PER_CHAT; i++) await bg.run("c1", `x${i}`, "/p");
  assert.equal(bg.detachFor("c1", "y", "/p", "k").adopt(new Fake() as unknown as ChildProcess, ""), undefined);
  let handed = 0;
  bg.detachFor("c2", "y", "/p", "call9").onReady(() => handed++);
  assert.equal(bg.handoffForeground("c2", "call9"), true);
  assert.equal(bg.handoffForeground("c2", "call9"), false);
  assert.equal(bg.handoffForeground("c3", "call9"), false);
  assert.equal(handed, 1);
});

test("a stopped command is killed, not handed over", async () => {
  const s = await setup();
  const bg = s.mk();
  const f = new Fake();
  const c = bg.adopt("c1", "npm run dev", "/p", f as unknown as ChildProcess, "")!;
  assert.equal(await bg.stop("c1", c.id), true);
  assert.equal(f.killed, true);
  assert.equal(bg.list("c1")[0]!.state, "stopped");
});

test("isLowMemory: under 5% of the RAM or 1.5 GB, whichever is more", () => {
  const GB = 1024 ** 3;
  assert.equal(isLowMemory(1 * GB, 16 * GB), true);
  assert.equal(isLowMemory(2 * GB, 16 * GB), false);
  assert.equal(isLowMemory(3 * GB, 64 * GB), true, "5% of 64 GB is 3.2 GB");
  assert.equal(isLowMemory(4 * GB, 64 * GB), false);
});

test("low memory stops the newest command first, records why, tells the chat once; the setting turns it off", async () => {
  const s = await setup();
  let free = 8 * 1024 ** 3;
  let on = true;
  const bg = new BackgroundCommands({
    dir: s.dir,
    send: async (convId, text) => void s.sent.push({ convId, text }),
    onWake: (c) => void s.woke.push(c),
    spawn: () => {
      const f = new Fake();
      s.procs.push(f);
      return f as unknown as ChildProcess;
    },
    kill: (_pid, child) => void (child as unknown as Fake | undefined)?.kill(),
    now: () => Date.now(),
    memory: () => ({ free, total: 16 * 1024 ** 3 }),
    memoryPollMs: 20,
    lowMemoryStop: () => on,
  });
  const old = await bg.run("c1", "old job", "/p");
  await new Promise((r) => setTimeout(r, 5));
  const newest = await bg.run("c1", "new job", "/p");
  await flush();
  assert.equal(old.state, "running", "enough memory: nothing stops");
  on = false;
  free = 100 * 1024 ** 2;
  await flush();
  assert.equal(newest.state, "running", "setting off: nothing stops");
  on = true;
  // Wait on the outcome, not a fixed time: Windows timers are coarse (≈16 ms) and CI machines slow.
  const until = async (ok: () => boolean | Promise<boolean>) => {
    for (let i = 0; i < 200 && !(await ok()); i++) await new Promise((r) => setTimeout(r, 10));
  };
  await until(() => newest.state === "stopped" && s.sent.some((m) => m.text.includes(LOW_MEMORY_NOTE) && m.text.includes(newest.id)));
  assert.equal(newest.state, "stopped");
  assert.equal(s.procs[1]!.killed, true);
  assert.match(await readFile(newest.file, "utf8"), new RegExp(LOW_MEMORY_NOTE));
  assert.equal(s.sent.filter((m) => m.text.includes(LOW_MEMORY_NOTE) && m.text.includes(newest.id)).length, 1, "the chat is told once");
  assert.ok(s.woke.includes("c1"));
  // Memory still low: the next reading stops the older one too (one per reading).
  await until(() => old.state === "stopped" && s.sent.filter((m) => m.text.includes(LOW_MEMORY_NOTE)).length === 2);
  assert.equal(old.state, "stopped");
  assert.equal(s.sent.filter((m) => m.text.includes(LOW_MEMORY_NOTE)).length, 2);
});

test("command_output: the same look with nothing new waits a little and returns what arrived meanwhile", async () => {
  const s = await setup();
  const bg = s.mk();
  const c = await bg.run("c1", "cargo test", "/p");
  const out = bg.tools("c1").find((t) => t.spec.name === "command_output")!;
  const look = () => out.run({ id: c.id }, { signal: new AbortController().signal, recordChange: () => undefined });
  await look();
  setTimeout(() => s.procs[0]!.stdout.write("test result: ok\n"), 400);
  assert.match((await look()).output, /test result: ok/);
});
