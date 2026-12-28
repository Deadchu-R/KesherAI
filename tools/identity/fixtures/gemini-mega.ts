/** Golden cases for gemini_mega.rs (MD6.2): gemini-mega.ts. Made-up data only. */
import {
  boardSlug, designBoards, isMegaChat, megaFromHere, megaPending, megaSegments, megaTail, megaText, newMegaSegments, nextMegaMemo, segmentText, type LineKind, type MegaMemo, type MegaSegment,
} from "../../../packages/core/src/gemini-mega.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });

// The test's own line reader and confirmation check; the Rust test has the same ones.
const kindOf: LineKind = (line) => {
  if (line.startsWith("KesherAI research:")) return { kind: "research" };
  if (line.startsWith("KesherAI plan:")) return { kind: "plan" };
  const n = /^KesherAI#(\d+)/.exec(line);
  return n ? { kind: "research", id: Number(n[1]) } : undefined;
};
const confirmation = (a: string) => a.startsWith("Scheduled");

const said = (user: string[], ...answers: string[][]) => ["You said", ...user, ...answers.flatMap((a) => ["Gemini said", ...a])].join("\n");
const one = said(["KesherAI research: first topic"], ["The report.", "  Second   line. "]);
const waiting = said(["Schedule this task: KesherAI#7 later topic"], ["Scheduled for tomorrow."]);
const arrived = said(["Schedule this task: KesherAI#7 later topic"], ["Scheduled for tomorrow."], ["Report seven."]);
const plan = said(["Today", "KesherAI plan: a plan"], ["Plan text", "Nov 30"]);
const pages = [
  "",
  "no turns at all",
  one,
  [one, waiting, plan].join("\n"),
  [one, arrived, plan, said(["hello"], ["not ours"])].join("\n"),
  said(["x", "y", "z", "KesherAI research: fourth line"], ["r"]),
  said(["x", "y", "z", "w", "KesherAI research: fifth line"], ["r"]),
  said(["Schedule this task:", "KesherAI research: next line"], ["r"]),
  said(["Schedule this task: please do KesherAI#9 topic"], ["Scheduled."]),
  said(["KesherAI design: Home screen"], ["```html", "<!-- home.html -->", "<html></html>", "```"]),
  said(["KesherAI design:"], ["r"]),
  said(["kesherai DESIGN:   spaced   title"], ["r"]),
  ["אמרת", "KesherAI research: בעברית", "אתמול", "gemini אמר", "הצגת תהליך החשיבה", "הדוח", "Show thinking", "עוד דוח"].join("\n"),
  ["YOU SAID", "KesherAI research: \u200fmarks\ufeff here", "Show thinking", "gemini SAID", "text", "Show Thinking", "more", "30.11.2026", "3 Dec 2026", "September 5, 2026", "5/6"].join("\n"),
  said(["KesherAI research: in the sidebar"], ["Sidebar Title", "kept"]),
  said(["KesherAI research: no answer yet"]),
  said([`KesherAI research: ${"long ".repeat(60)}`], ["r"]),
  [one, said(["KesherAI research: still writing"], ["half"])].join("\n"),
  Array.from({ length: 14 }, (_, i) => said([`KesherAI#${i} topic ${i}`], [`report ${i}`])).join("\n"),
];
const labels = ["sidebar title"];
const read = (text: string, writing = false) => megaSegments({ text }, kindOf, confirmation, { labels: new Set(labels), writing });
for (const text of pages) for (const writing of [false, true]) add("segments", { text, labels, writing }, read(text, writing));

for (const k of [0, 1, 3, 10, 40]) add("tail", { text: pages.at(-1), k }, megaTail(read(pages.at(-1)!), k));
for (const [text, max] of [["short", 10], ["line one\nline two\nline three", 12], ["abcdefgh", 4], ["ab\ncd", 0], ["אבגד\n😀😀\nend", 6]] as const) add("text", { text, max }, megaText(text, max));
for (const [title, ids] of [["KesherAI hub one", []], ["  kesherai HUB", []], ["KesherAI hubs", []], ["KesherAI hub_x", []], ["KesherAI hubי", []], ["\u200fKesherAI hub: x", []], ["Other", ["c1"]], ["Other", ["c2"]]] as Array<[string, string[]]>) {
  add("isMega", { id: "c1", title, ids }, isMegaChat({ id: "c1", title }, ids));
}

// One run after another, each with the memo the one before it left.
const due = (s: MegaSegment) => (s.id === 7 ? 1_700_000_100_000 : undefined);
const runs = [
  [one, waiting].join("\n"),
  [one, waiting, plan].join("\n"),
  [one, arrived, plan].join("\n"),
  [plan, said(["KesherAI research: newest"], ["new"])].join("\n"),
  [said(["KesherAI research: unrelated tail"], ["other"]), waiting].join("\n"),
  "",
];
let memo: MegaMemo | undefined;
let now = 1_700_000_000_000;
for (const text of runs) {
  const segs = read(text);
  const fresh = newMegaSegments(segs, memo);
  const handled = new Set(fresh.map((s) => s.promptKey));
  const pending = megaPending(segs, memo?.pending ?? [], handled, now, due);
  const next = nextMegaMemo(memo, segs, fresh, pending, now);
  add("run", { text, labels, now, ...(memo ? { memo } : {}) }, { fresh, pending, next, texts: fresh.map(segmentText), fromHere: megaFromHere(segs, now) });
  memo = next;
  now += 60_000;
}
const many: MegaMemo = { lastIndex: 3, lastHash: "x", known: Array.from({ length: 205 }, (_, i) => `h${i}`), pending: Array.from({ length: 55 }, (_, i) => ({ key: `k${i % 53}`, title: `t${i}`, at: i })), readAt: 1, lastDate: "Today" };
{
  const segs = read(pages[3]!);
  const fresh = newMegaSegments(segs, many);
  const pending = megaPending(segs, many.pending, new Set(["k1"]), now, due);
  add("run", { text: pages[3], labels, now, memo: many }, { fresh: newMegaSegments(segs, many), pending: megaPending(segs, many.pending, new Set(fresh.map((s) => s.promptKey)), now, due), next: nextMegaMemo(many, segs, fresh, megaPending(segs, many.pending, new Set(fresh.map((s) => s.promptKey)), now, due), now), texts: fresh.map(segmentText), fromHere: megaFromHere(segs, now) });
  add("pending", { text: pages[3], labels, before: many.pending, handled: ["k1"], now }, pending);
}

const names = ["<!-- home-screen.html -->", "<!-- file: Home Page.HTM -->", "  <!--filename:x_y.html-->", "<!-- File Name : a -- b -->", "<!-- מסך -->", `<!-- ${"abcde-".repeat(20)} -->`, "<!---->", "<html>", "\n\n<!-- later -->", "text <!-- no -->", "<!-- ../../etc/passwd -->", "<!-- A.html.html -->"];
for (const html of names) add("slug", { html, fallback: "board-1" }, boardSlug(html, "board-1"));
const block = (body: string, open = "```html", close = "```") => [open, body, close].join("\n");
const reports = [
  "",
  block("<!-- a.html -->\n<html></html>"),
  `text\n${block("<html>x</html>")}\nmore\n${block("<div>cut</div>", "``` HTML")}\n${block("y", "```js")}`,
  "```html\n<html>\nnever closed",
  block(""),
  block("<HTML></HTML>  ", "   ```html   ", "  ```  "),
  block("a\n```html\nb</html>"),
];
for (const report of reports) add("boards", report, designBoards(report));
writeGolden("gemini-mega", cases);
