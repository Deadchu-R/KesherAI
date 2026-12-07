import { test } from "node:test";
import assert from "node:assert/strict";
import { argOf, classifyProcs, ownProgram, parsePsProcs, parseWinProcs, reapOrphans, type LlamaProc } from "./llama-procs.js";

test("parseWinProcs reads PowerShell's JSON (one object or an array) in MB", () => {
  const one = JSON.stringify({ ProcessId: 10, ParentProcessId: 4, WorkingSetSize: 7.3 * 1024 ** 3, PrivatePageCount: 7 * 1024 ** 3, CommandLine: "llama-server.exe -m \"C:\\m\\a b.gguf\"" });
  const [p] = parseWinProcs(one);
  assert.equal(p?.pid, 10);
  assert.equal(p?.ppid, 4);
  assert.equal(p?.rssMb, Math.round(7.3 * 1024));
  assert.equal(p?.privateMb, 7 * 1024);
  assert.equal(parseWinProcs(`[${one},${one.replace('"ProcessId":10', '"ProcessId":11')}]`).length, 2);
  assert.deepEqual(parseWinProcs(""), []);
  assert.deepEqual(parseWinProcs("not json"), []);
});

test("parsePsProcs keeps only llama-server, RSS from KB to MB", () => {
  const out = [" 100   1 1048576 /opt/engines/llama-server --models-preset x.ini", " 101 100  204800 /opt/engines/llama-server -m /m/q.gguf --alias chat", " 102   1   5000 /usr/bin/node server.js"].join("\n");
  const procs = parsePsProcs(out);
  assert.deepEqual(procs.map((p) => [p.pid, p.ppid, p.rssMb]), [[100, 1, 1024], [101, 100, 200]]);
});

test("argOf reads a flag's value, spaced, with = or quoted", () => {
  assert.equal(argOf('x -m "C:\\a b\\m.gguf" --alias chat', "--model", "-m"), "C:\\a b\\m.gguf");
  assert.equal(argOf("x --alias=gate", "--alias"), "gate");
  assert.equal(argOf("x", "--alias"), undefined);
});

test("classifyProcs: pool (router and its children), KesherAI's own, an orphan with its children, and another program's", () => {
  const sep = process.platform === "win32" ? "\\" : "/";
  const m = (name: string) => ["", "models", name].join(sep);
  const procs: LlamaProc[] = [
    { pid: 20, ppid: 1, rssMb: 30, cmd: "llama-server --models-preset p.ini" }, // our router
    { pid: 21, ppid: 20, rssMb: 1900, cmd: `llama-server -m ${m("Qwen3.5-2B-Q4_K_M.gguf")}` }, // its chat child
    { pid: 30, ppid: 1, rssMb: 18000, cmd: `llama-server -m ${m("big.gguf")}` }, // the main chat model (started by us)
    { pid: 40, ppid: 999, rssMb: 25, cmd: "llama-server --models-preset p.ini" }, // a router left by a crashed run
    { pid: 41, ppid: 40, rssMb: 7300, cmd: `llama-server -m ${m("Qwen3.5-2B-Q4_K_M.gguf")}` }, // and its child
    { pid: 50, ppid: 77, rssMb: 3100, cmd: `llama-server -m ${m("other.gguf")}` }, // another program's
  ];
  // Pid 30's starter is this server (selfPid 1 here); 999 is gone; 77 is alive.
  const views = classifyProcs(procs, { selfPid: 1, poolPids: new Map([[20, "router"]]), alive: (pid) => pid === 77, roleOfModel: (f) => (f === "Qwen3.5-2B-Q4_K_M.gguf" ? "chat" : undefined) });
  const by = new Map(views.map((v) => [v.pid, v]));
  assert.equal(by.get(20)?.owner, "pool");
  assert.equal(by.get(20)?.role, "router");
  assert.equal(by.get(21)?.owner, "pool");
  assert.equal(by.get(21)?.role, "chat");
  assert.equal(by.get(21)?.model, "Qwen3.5-2B-Q4_K_M.gguf", "file name only, never the folder");
  assert.equal(by.get(40)?.owner, "orphan");
  assert.equal(by.get(41)?.owner, "orphan", "a child of an orphaned router is an orphan too");
  assert.equal(by.get(50)?.owner, "other");
  assert.deepEqual(views.map((v) => v.pid).slice(0, 2), [30, 41], "biggest first");
  assert.equal(by.get(30)?.owner, "kesher", "started by this server, not the pool's: KesherAI's own");
});

test("reapOrphans stops only the orphans", async () => {
  const stopped: number[] = [];
  const views = classifyProcs(
    [
      { pid: 2, ppid: 1, rssMb: 1 },
      { pid: 3, ppid: 555, rssMb: 1 },
      { pid: 4, ppid: 77, rssMb: 1 },
    ],
    { selfPid: 1, poolPids: new Map(), alive: (pid) => pid === 77 },
  );
  const reaped = await reapOrphans(views, async (pid) => void stopped.push(pid));
  assert.deepEqual(stopped, [3]);
  assert.deepEqual(reaped.map((v) => v.pid), [3]);
});

test("ownProgram: KesherAI's engines folder only, quoted or not, Windows case and slashes (made-up paths)", () => {
  const win = ownProgram(["C:\\Kesher\\engines", undefined, ""], "win32");
  assert.equal(win('"c:\\kesher\\engines\\b7400\\llama-server.exe" --models-preset p.ini'), true);
  assert.equal(win("C:/Kesher/engines/llama-server.exe -m x.gguf"), true);
  assert.equal(win("C:\\Kesher\\engines-old\\llama-server.exe"), false, "a sibling folder with the same start is not ours");
  assert.equal(win("D:\\tools\\llama-server.exe -m C:\\Kesher\\engines\\x.gguf"), false, "only the program's own path counts");
  assert.equal(win(undefined), false, "an unknown command line is never ours");
  const nix = ownProgram(["/opt/Kesher Data/engines/"], "linux");
  assert.equal(nix("/opt/Kesher Data/engines/llama-server --port 1"), true);
  assert.equal(nix("/opt/kesher data/engines/llama-server"), false, "Linux paths are case-sensitive");
  assert.equal(ownProgram([], "linux")("/x/llama-server"), false);
});

test("classifyProcs with `ours`: a starter-less server that is not KesherAI's is `other` and never reaped; children follow their root", async () => {
  const ours = ownProgram(["/k/engines"], "linux");
  const views = classifyProcs(
    [
      { pid: 40, ppid: 999, rssMb: 25, cmd: "/k/engines/llama-server --models-preset p.ini" }, // KesherAI's router, its starter gone
      { pid: 41, ppid: 40, rssMb: 7300, cmd: "llama-server -m a.gguf" }, // its child
      { pid: 60, ppid: 888, rssMb: 4000, cmd: "/home/u/llama.cpp/llama-server -m b.gguf" }, // the user's own, its window closed
      { pid: 61, ppid: 777, rssMb: 10 }, // no command line (another user's process)
    ],
    { selfPid: 1, poolPids: new Map(), alive: () => false, ours },
  );
  const by = new Map(views.map((v) => [v.pid, v.owner]));
  assert.deepEqual([by.get(40), by.get(41), by.get(60), by.get(61)], ["orphan", "orphan", "other", "other"]);
  const stopped: number[] = [];
  await reapOrphans(views, async (pid) => void stopped.push(pid));
  assert.deepEqual(stopped.sort(), [40, 41]);
});
