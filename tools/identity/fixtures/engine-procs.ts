/** Golden fixtures of packages/core/src/llama-procs.ts for kesher-core's tests/engine_procs.rs (K21). Made-up data. */
import { argOf, classifyProcs, ownProgram, parsePsProcs, parseWinProcs } from "../../../packages/core/src/llama-procs.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });

for (const out of [
  "",
  "junk",
  JSON.stringify({ ProcessId: 10, ParentProcessId: 4, WorkingSetSize: 1572864000, PrivatePageCount: 0, CommandLine: "C:\\x\\llama-server.exe -m a.gguf" }),
  JSON.stringify([{ ProcessId: 11, ParentProcessId: null, WorkingSetSize: "3145728", PrivatePageCount: 2621440, CommandLine: null }, { ProcessId: 0 }, { ProcessId: "7" }]),
]) add("parseWinProcs", { out }, parseWinProcs(out));
for (const out of [
  "  12   1  2048 /opt/k/llama-server -m /m/a.gguf\n13 12 1535 llama-server --port 1   \r\n 14 1 9 /usr/bin/llama-server-x\n15 1 LLAMA-SERVER\n16 1 8 D:\\e\\LLAMA-SERVER.EXE -a chat\nx 1 2 llama-server\n171 2 llama-server",
]) add("parsePsProcs", { out }, parsePsProcs(out));
for (const cmd of ['s -m "a b.gguf" --alias=chat', 's --model="a b" -a', 's "--model" x', 's -mm x -m', 's "unclosed -m y', "s --model= -a b"]) {
  add("argOf", { cmd, flags: ["--model", "-m"] }, argOf(cmd, "--model", "-m"));
  add("argOf", { cmd, flags: ["--alias", "-a"] }, argOf(cmd, "--alias", "-a"));
}
const dirs = ["/opt/Kesher/engines/", " ", "/", "C:\\Kesher\\bin"];
const commands = ["/opt/Kesher/engines/llama/llama-server -m x", '"/opt/kesher/engines/llama-server"', "/opt/Kesher/engines-old/llama-server", "c:/kesher/BIN/llama-server.exe", "", undefined];
for (const platform of ["linux", "win32"] as const) for (const cmd of commands) add("ownProgram", { dirs, linux: platform === "linux", ...(cmd === undefined ? {} : { cmd }) }, ownProgram(dirs, platform)(cmd));

const own = "/opt/k/llama-server";
const procs = [
  { pid: 100, ppid: 1, rssMb: 5, cmd: `${own} --models-dir /m` },
  { pid: 101, ppid: 100, rssMb: 900, cmd: `${own} -m /m/chat.gguf --alias chat` },
  { pid: 102, ppid: 100, rssMb: 800, privateMb: 850, cmd: `${own} -m /m/code.gguf` },
  { pid: 200, ppid: 50, rssMb: 700, cmd: `${own} -m /m/main.gguf` },
  { pid: 300, ppid: 9999, rssMb: 600, cmd: `${own} -m /m/lost.gguf` },
  { pid: 301, ppid: 300, rssMb: 600, cmd: `${own} -m /m/lost-child.gguf` },
  { pid: 400, ppid: 9999, rssMb: 500, cmd: "/home/x/llama-server -m /m/user.gguf" },
  { pid: 500, ppid: 60, rssMb: 400, cmd: `${own}` },
  { pid: 600, ppid: 0, rssMb: 400 },
];
const pool = [[100, "router"]] as Array<[number, string]>;
const views = classifyProcs(procs, { selfPid: 50, poolPids: new Map(pool), alive: (p) => p === 60 || p === 1, roleOfModel: (f) => (f === "code.gguf" ? "code" : undefined), ours: ownProgram(["/opt/k"], "linux") });
add("classifyProcs", { procs, selfPid: 50, pool: pool.map(([pid, role]) => ({ pid, role })), alive: [60, 1], ours: ["/opt/k"] }, views);

writeGolden("engine-procs", cases);
