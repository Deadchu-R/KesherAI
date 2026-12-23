/**
 * Golden fixtures of the task decisions (K12): what packages/core's inbox-queue.ts and inbox-policy.ts answer, for
 * apps/kesherd/crates/kesher-core/tests/task_decisions.rs to replay. Made-up data only. Relative and posix paths, so
 * run it on Linux.
 */
import { freedSlotNote, periodicDue, queueStep, standingId, standingPlan } from "../../../packages/core/src/inbox-queue.js";
import * as P from "../../../packages/core/src/inbox-policy.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });

for (const queued of [0, 2]) for (const slotFree of [true, false]) for (const heavy of [undefined, "video"]) for (const ask of [true, false]) for (const afterEnd of [true, false]) {
  const i = { queued, slotFree, ...(heavy ? { heavy } : {}), ask, afterEnd };
  add("queueStep", i, queueStep(i));
}
const long = "Very long title ".repeat(8);
for (const i of [
  { ended: { title: "A", ok: true }, started: "B" },
  { ended: { title: long, ok: false }, asked: long },
  { ended: { title: "A", ok: true }, waiting: "C" },
  { ended: { title: "שלום", ok: false } },
]) add("freedSlotNote", i, freedSlotNote(i));
for (const i of [
  { busy: true, copies: [], hasTemplate: true, now: 100 },
  { busy: true, copies: [{ ended: false }], hasTemplate: true, now: 100 },
  { busy: false, copies: [], hasTemplate: false, now: 100 },
  { busy: false, copies: [{ ended: true, endedAt: 0 }], hasTemplate: true, now: 100 },
  { busy: false, copies: [{ ended: true, endedAt: 0 }], hasTemplate: true, now: 90_000_000 },
  { busy: false, copies: [{ ended: false }], hasTemplate: true, now: 90_000_000 },
]) add("standingPlan", i, standingPlan(i));
const week = 7 * 86_400_000;
for (const copies of [[], [{ ended: false }], [{ ended: true, at: 5 }]]) for (const now of [week - 1, week + 5]) add("periodicDue", { copies, everyDays: 7, now }, periodicDue(copies, 7, now));
for (const now of [0, 951_782_400_000, 1_798_675_199_999, 4_102_444_800_000]) add("standingId", { now, n: 2 }, standingId(now, 2));

const ctx = { worktree: "/w/task", allowedPaths: ["src/**", "docs/*.md", "{a,b}.txt"], forbiddenPaths: ["src/secret/**", "*.lock"], commands: ["pnpm test", "node script.js"], research: false };
const commands = [
  "pnpm test", "pnpm test && ls", "pnpm add left-pad", "git push origin main", "git commit -m x", "git checkout x", "git log --oneline", "git log --output=x", "git status; rm -rf /", "curl http://x", "npx foo", "pip install x",
  "rm -rf build", "rm file", "cat .env", "cat src/key.pem", "ls ~", "ls ../..", "rg x C:\\temp", "ls /w/task/src", 'cat "/w/task/src/a b.txt"', "Get-ChildItem /W/TASK", "ls | head", "ls | sh", "echo hi", "ls $(x)", "ls %TEMP%",
  "bash -c ls", "make build", "node script.js --flag", "ls `x`", "cat a || cat b", "ls & rm x", "PNPM add x", "Remove-Item x -Recurse", "wget x", "ls\nrm x", "rg --pre=x y", "gh pr create", "",
];
const steps: Array<{ title: string; toolKind?: string; diffs?: string[]; rawInput?: string }> = [
  ...commands.map((command) => ({ title: command, toolKind: "execute", rawInput: JSON.stringify({ command }) })),
  { title: "run", toolKind: "execute", rawInput: JSON.stringify({ args: ["pnpm", "test"], cwd: "/w/task" }) },
  { title: "run", rawInput: JSON.stringify({ input: { cmd: "pnpm test", cwd: "src" } }) },
  { title: "run", rawInput: JSON.stringify({ command: "ls", path: "/etc" }) },
  { title: "Buy more AI credits", toolKind: "execute" },
  { title: "edit docs/pricing.md", toolKind: "edit", rawInput: JSON.stringify({ path: "docs/pricing.md", text: "billing and payment" }) },
  { title: "upgrade your plan", toolKind: "other" },
  ...["src/a.ts", "SRC/A.ts", "src/secret/a.ts", "src/x.lock", "docs/a.md", "docs/sub/a.md", "{a,b}.txt", "a.txt", "other/a", "../x", "/etc/passwd", "/w/task/src/b.ts", "/w/task", "src/.env.local", "src/credentials.json"].flatMap((path) =>
    ["read", "edit", "delete"].map((toolKind) => ({ title: `step ${path}`, toolKind, rawInput: JSON.stringify({ file_path: path }) })),
  ),
  { title: "edit", toolKind: "edit" },
  { title: "edit", toolKind: "edit", diffs: ["src/a.ts", "docs/b.md"] },
  { title: "edit", toolKind: "edit", diffs: ["src/a.ts", "src/b.ts"] },
  { title: "think", toolKind: "think" },
  { title: "odd" },
  { title: "x", toolKind: "read", rawInput: "not json" },
];
const research = { ...ctx, research: true };
const urls = ["https://example.org/a", "http://localhost:3000", "http://127.1/", "http://2130706433/", "http://0x7f.0.0.1/", "http://[::1]/", "http://192.168.1.1", "http://172.20.0.1", "http://172.32.0.1", "example.org/page", "localhost:8188", "file:///etc/passwd", "ftp://example.org", "http://router.lan", "http://a.localhost", "http://nas.local.", "http://user@10.0.0.1@example.org", "http://example.org@10.0.0.1", "http://%31%32%37.0.0.1", "HTTPS:\\\\Example.ORG", "http://intranet", "http://exa mple.org", "http://example.org:99999", "http://8.8.8.8"];
const fetches = [
  ...urls.map((url) => ({ title: "fetch", toolKind: "fetch", rawInput: JSON.stringify({ url }) })),
  { title: "Fetch https://example.org/x", toolKind: "fetch" },
  { title: "Fetch http://127.0.0.1/x now", toolKind: "fetch" },
  { title: "web search", toolKind: "fetch", rawInput: JSON.stringify({ query: "rust" }) },
];
const pipes = ["ls | head", "ls | Select-Object Name", "ls | sh", "git log | sort | wc", "ls | | wc", "Get-Content a.txt"].map((command) => ({ title: command, toolKind: "execute", rawInput: JSON.stringify({ command }) }));
const rules = [{ key: "cmd:make build", tier: "always" as const, at: 1 }, { key: "cmd:echo hi", tier: "blocked" as const, at: 1 }, { key: "edit:other/", tier: "always" as const, at: 1 }];
for (const [c, list] of [[ctx, steps], [ctx, fetches.slice(0, 2)], [research, fetches], [research, pipes]] as const) {
  for (const s of list) {
    const p = { toolCallId: "t", options: [], title: s.title, ...(s.toolKind ? { toolKind: s.toolKind } : {}), ...(s.rawInput ? { rawInput: s.rawInput } : {}), ...(s.diffs ? { diffs: s.diffs.map((path) => ({ path, newText: "" })) } : {}) };
    const verdict = P.decideStep(p, c);
    const key = P.stepRuleKey(p, c);
    add("step", { ...s, ctx: c }, { verdict, key: key ?? null, ruled: P.applyStepRules(verdict, key, rules), command: P.stepCommandOf(p) ?? null });
  }
}
for (const command of ["make build", "echo hi", "git push", "pnpm test"]) add("checkStepEdit", { command, ctx }, P.checkStepEdit(command, ctx, rules));

const me = { username: "runner", home: "C:\\Users\\runner" };
const lines = [
  `key = "AKIA${"A".repeat(16)}"`, `t = ghp_${"a".repeat(36)}`, `-----BEGIN RSA PRIVATE KEY-----`, `sk-ant-${"b".repeat(30)}`, `AIza${"c".repeat(35)}`, `xoxb-${"1".repeat(12)}`, `hf_${"d".repeat(32)}`,
  "mail someone@corp.io", "mail a@example.com b@users.noreply.github.com", "pkg@1.2.3", "x@y", "C:\\Users\\you\\x", "c:/users/public/x", "/home/someone/x", "/home/user/x", "/Users/<name>/x", "C:\\\\Users\\\\runner\\\\a", "see /mnt/c/Users/name/notes", "D:/work/DANA/x", "path \\runner", "Dana wrote this", "nothing here",
];
for (const line of lines) {
  const diff = `+++ b/src/a.ts\n+${line}\n ${line}\n-${line}`;
  add("scanDiff", { diff, ...me }, P.scanDiff(diff, me));
  add("redactReport", { text: line, ...me }, P.redactReport(line, me));
}
const posix = { username: "runner", home: "/srv/people/runner" };
for (const text of ["/srv/people/runner/a and \\srv\\people\\DANA\\b /srv/people/danah /x/runner.txt /x/runner/y"]) add("redactReport", { text, ...posix }, P.redactReport(text, posix));
for (const diff of ['+++ b/package.json\n+  "version": "1"', '+++ b/a/package.json\n-"version" : 2', '+++ b/x.json\n+"version": 1', '+++ b/package.json\n+"name": 1']) add("changesVersion", { diff }, P.changesVersion(diff));
for (const path of ["docs/research/a.md", "docs/research/..md", "docs/research/x/a.md", "docs/a.md"]) add("isResearchReport", { path }, P.isResearchReport(path));
for (const path of ["", "etc/passwd", "src/a"]) add("writeGuard", { path, allowed: ctx.allowedPaths, forbidden: ctx.forbiddenPaths }, P.writeGuardFor(ctx.allowedPaths, ctx.forbiddenPaths)(path));
const files = ["src/a", "src/secret/b", "docs/c.md", "x"];
add("checkPaths", { files, allowed: ctx.allowedPaths, forbidden: ctx.forbiddenPaths, maxFiles: 3 }, P.checkPaths(files, { ...ctx, maxFiles: 3 }));

writeGolden("task-decisions", cases);
