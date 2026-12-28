/** Golden fixtures of closing research, the prompts' rows and the research merge, for tests/research_close.rs (UA5.4). */
import { answeredIds, closeInQueue, normalizeTopic, requestForReport, type OpenRequest } from "../../../packages/core/src/research-close.js";
import { numberedTitle, promptOnlyRows, researchNumbers, type PromptInfo } from "../../../packages/core/src/research-prompt-rows.js";
import { indexWithLine, publishResearch, researchPathAllowed } from "../../../packages/core/src/research-publish.js";
import { cleanQueue } from "../../../packages/core/src/research-queue.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
let seed = 31;
const rand = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
const one = <T>(a: readonly T[]): T => a[rand(a.length)]!;
const some = <T>(a: readonly T[], max: number): T[] => Array.from({ length: rand(max + 1) }, () => one(a));
const add = (fn: string, i: unknown, o: unknown) => cases.push({ fn, i, o: o === undefined ? null : o });

const TITLES = ["KesherAI#1 Cache of chats", "\u200fkesherai #2: Cache, of CHATS!", "Cache of chats", "מחקר על זיכרון", "KesherAI#3 מחקר על-זיכרון", "abc", "KesherAI#007 other", "  KesherAI#12x nothing", "Voice models 2026 — ünï ٣", "KesherAI#5", ""];
const requests = () => Object.fromEntries(some([1, 2, 3, 5, 7, 12, 40], 4).map((id) => [String(id), { id, kind: one(["research", "research", "research", "plan"] as const), title: one(TITLES), topic: one(TITLES), status: one(["asked", "asked", "done"] as const) }])) as Record<string, OpenRequest>;
for (let n = 0; n < 400; n++) {
  const reqs = requests();
  const report = { title: one(TITLES), ...(rand(2) ? { researchId: one(["1", "2", "007", "x", "1234567890", "", "40"]) } : {}) };
  const results = Array.from({ length: rand(3) }, () => ({ ...(rand(2) ? { reqId: one([1, 2, 5]) } : {}), title: one(TITLES) }));
  const log = some(["Asked by: KesherAI#1", "Asked by: KesherAI#12 and more", "asked by: KesherAI#3", "Asked by: KesherAI#x", "text"], 3).join("\n");
  add("close", { requests: reqs, report, results, log }, { topic: normalizeTopic(report.title), found: requestForReport(reqs, report)?.id ?? null, answered: answeredIds(reqs, results, log) });
}
for (let n = 0; n < 60; n++) {
  const q = cleanQueue({ on: true, leases: Object.fromEntries(some([1, 2, 3, 9], 3).map((k) => [k, { agent: "A", until: 5 + k }])), submitted: Array.from({ length: rand(3) ? rand(5) : 198 + rand(5) }, (_, k) => k + 1) });
  const id = one([1, 2, 3, 9, 200, 500]);
  const next = closeInQueue(q, id);
  add("queue", { q, id }, { submitted: next.submitted, leases: Object.keys(next.leases) });
}
const prompt = (): PromptInfo => ({
  id: rand(3) ? 1 + rand(60) : 1 + rand(5), title: one(["KesherAI#1 a", "KesherAI#12 b", "plain title", "KesherAI #3", "#5 five", "#50", "KesherAI#x", ""]), at: rand(20) * 100, status: one(["not-sent", "sent", "scheduled", "done", "done", "done"] as const),
  ...(rand(2) ? { ref: one(["inbox:t1", "inbox:t2", "inbox:", "other:t1", ""]) } : {}), ...(rand(2) ? { doneAt: one([0, rand(30) * 100]) } : {}), ...(rand(4) ? {} : { readFail: one(["", "it failed ".repeat(25)]) }),
  ...(rand(3) ? {} : { deep: !!rand(2) }), ...(rand(6) ? {} : { cancelled: !!rand(2) }), ...(rand(3) ? {} : { chat: one(["", "c".repeat(130), "chat"]) }), ...(rand(3) ? {} : { report: one(["", "docs/research/r-1.md", "a/b/c.md.md", "name", "x.md/"]) }),
});
for (let n = 0; n < 150; n++) {
  const prompts = Array.from({ length: rand(10) === 0 ? 60 + rand(20) : rand(8) }, prompt);
  const tasks = some(["t1", "t2", ""], 2);
  add("rows", { prompts, tasks }, { numbers: [...researchNumbers(prompts)], rows: promptOnlyRows(prompts, new Set(tasks)) });
}
for (let n = 0; n < 100; n++) {
  const title = one(["#1 a", "#12 a", "a #1", "a#1b", "#1#12", "x"]);
  const num = one([1, 12, null]);
  add("numbered", { title, n: num }, numberedTitle(title, num ?? undefined));
}
const PATHS = ["docs/research/a.md", "docs/research/INDEX.md", "docs/research/a..md", "docs/research/.a.md", "docs/research/a/b.md", "docs/research/a.txt", "docs/a.md", "docs/research/" + "a".repeat(81) + ".md", "docs/research/" + "a".repeat(82) + ".md", "docs/research/ש.md", "docs/research/a.md\n", "docs/research/a.MD"];
for (const p of PATHS) add("path", p, researchPathAllowed(p));
const INDEXES = ["", "# Research\n\n| Id | Topic | File |\n|---|---|---|\n| r1 | Old | [r1.md](r1.md) |\n", "# Research\n\nno table yet\n\n  \n", "| - |\nrow", "| r2 | x |\n| r1 | y |\r\n| -- |\r\n"];
for (let n = 0; n < 60; n++) {
  const index = one(INDEXES), id = one(["r1", "r2", "n-3"]), title = one([...TITLES, "a | b\r\nc", "  many   spaces  ", "t".repeat(200)]);
  add("index", { index, id, title }, indexWithLine(index, id, title));
}
const CODES = [0, 0, 0, 0, 0, 0, 0, 1];
const OUTS: Record<string, string[]> = { fetch: ["", "fatal: no " + "x".repeat(300)], commit: ["On branch: Nothing to commit", "no changes added to commit", "hook said no " + "y".repeat(400)], diff: ["docs/research/r1.md\r\ndocs/research/INDEX.md\n", "docs/research/r1.md\n src/evil.ts\nbad.md\n", ""], push: ["! [rejected] non-fast-forward", "Fetch first", "permission denied " + "z".repeat(400)], "rev-parse": ["abc123\n"] };
for (let n = 0; n < 150; n++) {
  const calls: unknown[] = [];
  const answers: unknown[] = [];
  const id = rand(10) ? one(["r1", "r-2.x"]) : "../x";
  const report = { id, title: one([...TITLES, "t".repeat(120)]), text: one(["body", "body\n", ""]) };
  const author = ["-c", "user.name=K", "-c", "user.email=k@example.invalid"];
  const git = async (_wt: string, args: string[], timeoutMs?: number) => {
    const verb = args.find((a) => a in OUTS) ?? args[0]!;
    const code = verb === "push" ? one([0, 1, 1]) : one(CODES);
    const out = verb === "diff" ? one([OUTS.diff![0]!, OUTS.diff![0]!, ...OUTS.diff!]) : one(OUTS[verb] ?? [""]);
    calls.push(["git", args, timeoutMs ?? null]);
    answers.push({ code, out });
    return { code, out };
  };
  const index = one(INDEXES);
  const write = async (path: string, text: string) => void calls.push(["write", path, text]);
  const read = async (path: string) => (calls.push(["read", path]), index);
  let ok: string | null = null, error: string | null = null;
  try {
    ok = await publishResearch(git, "wt", report, author, write, read);
  } catch (e) {
    error = (e as Error).message;
  }
  add("publish", { report, author, answers, index }, { calls, ok, error });
}
writeGolden("research-close", cases.map((c) => JSON.parse(JSON.stringify(c), (_k, v) => (typeof v === "string" ? v.replace(/\p{Cs}/gu, "") : v))));
