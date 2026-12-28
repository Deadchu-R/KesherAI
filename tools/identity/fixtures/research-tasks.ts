/** Golden fixtures of research tasks and the research tab's logic, for tests/research_tasks.rs (UA5.3). All made up. */
import * as t from "../../../packages/core/src/research-tasks.js";
import * as s from "../../../packages/core/src/research-status.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
let seed = 29;
const rand = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
const one = <T>(a: readonly T[]): T => a[rand(a.length)]!;
const some = <T>(a: readonly T[], max: number, min = 0): T[] => Array.from({ length: min + rand(max - min + 1) }, () => one(a));
const add = (fn: string, i: unknown, o: unknown) => cases.push({ fn, i, o: o === undefined ? null : o });

const WORDS = ["the", "add", "Fix", "research", "Compare", "sign up", "buy", "account", "for", "with", "API key", "הרשמה", "לקנות", "מחקר", "חקר", "test", "Cache", "cache.", "of", "it", "x", "וגם", "done", "DONE", "PARTIAL", "size S", "Size: L", "(M)", "(S)", "who LOCAL", "Who: agy", "who lead", "who Claude", "Antigravity", "—", "-", ":", ".", "!", "?", "**", "`", "*", "_", "…", "#12", "T1", "CD-3", "٣", "ſize S", "\u00a0", "\u200f", "😀", "ünï", "a-b", "(done when: it works)", "— how to check: run it", "(how to check it is done: yes).", "— check: x y"];
const phrase = (max = 9) => some(WORDS, max).join(rand(8) ? " " : "  ");
const IDS = ["T1", "T2", "CD-1", "CH-2", "GE3", "AB-12a", "ZZZZ-999", "t9", "TOOLONG-1"];
const start = (): string => {
  const id = one(IDS);
  const body = phrase();
  const size = rand(5) ? "" : ` (${one(["S", "M", "L"])})`;
  return one([
    `**${id} ${body}** — ${phrase()}`, `**${id}. ${body}**`, `### ${id}${size}: ${body}`, `#### ${id} — ${body}`, `- **${id}**${size} ${body}: ${phrase()}`, `- **${id}** — ${body}`,
    `- ${id}${size}: ${body}: ${phrase()}`, `* ${id} — ${body}. ${phrase()}`, `**${id}:** ${body}. ${phrase()}`, `**${id}${size}:** ${body}`, `${id}${size}: ${body}`,
    `**${id} (S):** ${body}`, `**${id} \`**\`** ${body}`,
  ]);
};
const report = (): string => {
  const lines: string[] = [];
  const n = rand(16);
  for (let k = 0; k < n; k++) {
    lines.push(one([start(), start(), start(), phrase(), phrase(20), "", "## Tasks", "## tasks of today", "## Other", "  ## Tasks", "# Title", "### note", "  " + start(), "x".repeat(rand(8) ? 200 : 3100)]));
  }
  if (rand(2)) lines.splice(rand(lines.length + 1), 0, "## Tasks");
  return lines.join(rand(5) ? "\n" : "\r\n");
};
for (let n = 0; n < 200; n++) {
  const md = report();
  const source = one(["c-1.md", "BACKLOG.md", "x#y.md"]);
  const tasks = t.parseResearchTasks(md, source);
  add("parse", { md, source }, { tasks, goals: tasks.slice(0, 3).map(t.goalFor), local: t.nextForExecutor(tasks, "local")?.key ?? null, agy: t.nextForExecutor(tasks, "antigravity")?.key ?? null });
}
for (let n = 0; n < 200; n++) {
  const a = phrase(), b = rand(3) ? phrase() : `${a} ${one(WORDS)}`;
  add("titles", { a, b }, { key: t.titleKey(a), norm: t.normTitle(a), same: t.sameTask(a, b), junk: s.isJunkTitle(a), owner: s.forOwner(a), title: s.taskTitle(a), short: s.taskTitle(a, 20), library: s.LIBRARY_ID.test(a) });
}
add("titles", { a: "word ".repeat(50), b: "ם".repeat(80) }, { key: t.titleKey("word ".repeat(50)), norm: t.normTitle("word ".repeat(50)), same: false, junk: false, owner: false, title: s.taskTitle("word ".repeat(50)), short: s.taskTitle("word ".repeat(50), 20), library: false });

for (let n = 0; n < 60; n++) {
  const title = `${one(["KesherAI#", "  kesherai#", "\u200fKESHERAI#", "x KesherAI#", "KesherAI#1234567"])}${rand(99)} ${phrase()}`;
  add("promptId", title, s.promptIdOf(title) ?? null);
}
const taskLine = () => one([
  `${one(["S", "M", "L", "X"])} ${one(["—", "–", "-", ":", ")", ""])} ${phrase()}`, `**${one(["S", "M"])}** — ${phrase()} — ${phrase()}`, `- L: ${phrase()} (done when: ${phrase()})`, `${rand(9)}. (L) ${phrase()}`,
  `**T1 (S):** ${phrase()}`, `- T2 (M): ${phrase()} — How to check it is done: ${phrase()}`, `**(S)** ${phrase()}`, `• [M] - ${phrase()}`, `S -x ${phrase()}`, `S -  ${phrase()}`, `M — ${phrase()} — done when: ${phrase()}`, `M — ${phrase()} — איך לבדוק: ${phrase()}`,
]);
const body = () => Array.from({ length: rand(14) }, () => one([taskLine(), phrase(), phrase(30), "", "# H", "**Bold**", "| a |", "> q", "---", "1.2 Heading words", "Tasks:", "## **Tasks**", "- item here", "1) item", "You said", "אמרת", "Gemini said", "Gemini אמר", "Show thinking", "KesherAI#3 a title that is long enough to be a paragraph of its own", "Source: connector", "a long sentence, ".repeat(rand(30)) + "end."])).join(rand(6) ? "\n" : "\r\n");
for (let n = 0; n < 400; n++) {
  const line = taskLine();
  add("line", line, s.parseTaskLine(line));
}
for (let n = 0; n < 120; n++) {
  const text = [rand(4) ? `# ${phrase()}` : "## no", one(["", "Source: kesher_submit_research", "source: Research Agent run", "Source: chat"]), "", body()].join("\n");
  const id = one(["gemini-2026-11-03-x", "r-7", ""]);
  const parts = s.reportParts(text);
  const tasks = s.reportTasks(parts.report);
  add("report", { id, text }, { parts, summary: s.reportSummary(parts.report), short: s.reportSummary(parts.report, 60), tasks, entry: s.libraryEntry(id, text) });
}
const lineTasks = (): s.ReportTask[] => Array.from({ length: rand(12) }, () => ({ size: one(["S", "M", "L"] as const), title: rand(4) ? phrase() : one(["Fix the cache of chats", "fix cache chats", "Research the best model", "buy a domain"]), check: rand(2) ? phrase() : " " }));
const items = (): s.InboxLite[] => Array.from({ length: rand(5) }, (_, k) => ({ id: `i${k}`, title: rand(2) ? phrase() : "Fix cache for the chats", status: one(["queued", "done"]), ...(rand(2) ? { summary: rand(2) ? phrase(20) : "Fix cache for the chats and more" } : {}), ...(rand(2) ? { source: one(["docs/research/r1.md", "r1", "docs/r2.md", ""]) } : {}), ...(rand(2) ? { kind: one(["research", "code"]) } : {}) }));
for (let n = 0; n < 120; n++) {
  const tasks = lineTasks(), list = items();
  const existing = list.map((i) => i.title);
  const max = one([8, 2, 0]);
  const links = rand(3) ? { ids: some(["i0", "i1", "zz"], 3), needsRoee: [], at: 1 } : undefined;
  add("inbox", { tasks, items: list, max, links: links?.ids ?? [] }, { states: s.tasksInInbox(tasks, list, "r1"), plan: s.researchQueuePlan(tasks, existing, { title: "R", id: "r1" }, max), linked: s.linkedTasks(links, list) });
}
const chat = (k: number): s.ChatRecord => ({ id: `c${k}`, title: "t", at: rand(5) * 86_400_000 * 3, ...(rand(4) ? { reqId: 1 + rand(3) } : {}), ...(rand(3) ? {} : { scheduled: true }), ...(rand(3) ? {} : { file: rand(5) ? "f.md" : "" }), ...(rand(5) ? {} : { mark: one(["deleted", "keep"] as const) }) });
for (let n = 0; n < 200; n++) {
  const chats = Array.from({ length: rand(7) }, (_, k) => chat(k));
  const done = some([1, 2, 3], 2);
  const req = { id: 1 + rand(3), status: one(["asked", "asked", "done"] as const) };
  const now = rand(10) * 86_400_000 * 3;
  const days = one([7, 1, 0]);
  const list = Array.from({ length: rand(5) }, () => ({ id: rand(9), status: one(["not-sent", "sent", "done", "scheduled"] as const) }));
  const time = one(["09:30", "23:59", "24:00", "9:30", "00:00", "09:30\n", ""]);
  add("chats", { chats, done, req, now, days, list, time }, { status: s.promptStatus(req, chats), next: s.nextPrompt(list) ?? null, hints: s.deleteHints(chats, new Set(done), now, days), schedule: s.withSchedule("p\nq", time) });
}
// A cut inside a surrogate pair drops the half here.
writeGolden("research-tasks", cases.map((c) => JSON.parse(JSON.stringify(c), (_k, v) => (typeof v === "string" ? v.replace(/\p{Cs}/gu, "") : v))));
