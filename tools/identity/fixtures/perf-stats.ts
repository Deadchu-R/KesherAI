/** Golden cases for perf_stats.rs (SH3.2): perf-monitor.ts and spawn-stats.ts. Made-up data only. */
import { LAG_FAULT_EVERY_MS, LAG_FAULT_MS, loopLagLine, loopLagSnapshot, LOOP_LAG_MS, noteLoopLag, SLOW_ROUTE_MS, slowRouteLine } from "../../../packages/core/src/perf-monitor.js";
import { lowPriorityCategory, SLOW_GIT_MS, slowGitLine, spawnCategory, SpawnStats } from "../../../packages/core/src/spawn-stats.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });

add("const", null, [LOOP_LAG_MS, SLOW_ROUTE_MS, LAG_FAULT_MS, LAG_FAULT_EVERY_MS, SLOW_GIT_MS]);
const windows = [[0, 1, null], [199.5, 2, null], [200, 3, null], [200.4, 4, null], [5000.5, 5, null], [10, 6, 5], [300, 7, 1000], [2.4999999999999996, 8, 1]] as const;
add("lag", windows, windows.map(([max, at, limit]) => [limit === null ? noteLoopLag(max, at) : noteLoopLag(max, at, limit), loopLagSnapshot()]));
for (const [max, p99, limit] of [[0, 0, null], [200, 1, null], [200.0001, 0.5, null], [1234.5, 999.4999, null], [3, 2, 2], [1e22, -0.2, null]] as const)
  add("line", { max, p99, limit }, limit === null ? loopLagLine(max, p99) : loopLagLine(max, p99, limit));
const routes = ["/api/x/:id", "/api/events", "/api/events/:id", "/api/eventsx", "/api/streams", "/a/live?x", "/a/sse_", "/a/sse-b", "events", "/api/streamא", `/api/${"a".repeat(130)}`, `/${"ש".repeat(130)}`];
for (const route of routes) for (const [ms, limit] of [[1000, null], [1000.4, null], [45_000.5, null], [5, 1]] as const)
  add("route", { route, ms, limit }, limit === null ? slowRouteLine("POST", route, ms, 500) : slowRouteLine("POST", route, ms, 500, limit));

const commands: Array<[string, string[]]> = [
  ["", []], ["   ", []], ["git", []], ["git status --short", []], ['"C:\\Program Files\\Git\\cmd\\git.exe" -C "a b" log -1', []], ["C:\\Program Files\\Git\\git.exe", ["status"]], ["git", ["-c", "core.quotepath=off", "-C", "dir", "diff"]], ["git", ["--version"]], ["git", ["-C"]], ["git -c a=b", []], ["git --no-pager", []], ["GIT.EXE\u00a0 fetch  origin", []],
  ["powershell.exe -NoProfile", []], ["/usr/bin/pwsh", ["-c"]], ["POWERSHELL.CMD", []], ["pnpm.cmd install", []], ["node", ["x.js"]], ['"unclosed path', []], ['""', []], ["dir/", []], ["x.bat", []], ["x.exe.cmd", []], [".exe", []], ["  claude  ", ["-p"]], ['"a"b c', []], ['"git"x status', []],
];
for (const [command, args] of commands) add("category", { command, args }, spawnCategory(command, args));
for (const c of ["git", "git:", "git:status", "gitk", "agy", "opencode", "claude", "gemini", "pnpm", "npm", "yarn", "powershell", "node", "other", "llama-server", ""]) add("low", c, lowPriorityCategory(c));
for (const category of ["git", "git:", "git:fetch", "gitk", "pnpm"]) for (const ms of [0, 299.9, 300, 1234.5]) for (const sync of [false, true]) add("git", { category, ms, sync }, slowGitLine(category, ms, sync));

const runs: Array<{ notes: string[]; top: number | null }> = [
  { notes: [], top: null },
  { notes: ["node", "git:status", "git:status", "pnpm"], top: null },
  { notes: Array.from({ length: 30 }, (_, i) => `p${i % 11}`), top: null },
  { notes: ["b", "a", "a", "b", "c"], top: 2 },
  { notes: ["x"], top: 0 },
];
for (const run of runs) {
  const s = new SpawnStats();
  for (const n of run.notes) s.note(n);
  add("stats", run, [run.top === null ? s.flush() ?? null : s.flush(run.top) ?? null, s.flush() ?? null]);
}
writeGolden("perf-stats", cases);
