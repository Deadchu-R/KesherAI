/** Golden cases for chat_checks.rs (CP7.6): chat-checks/checks.ts. Made-up data only. */
import * as c from "../../../packages/core/src/chat-checks/checks.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];

type Needle = string | { re: string; flags?: string };
type Spec = [string, ...unknown[]];
const needle = (n: Needle) => (typeof n === "string" ? n : new RegExp(n.re, n.flags ?? ""));
const check = ([kind, a, b]: Spec): c.Check => {
  switch (kind) {
    case "firstTool": return c.firstTool(needle(a as Needle));
    case "noTool": return c.noTool(...(a as string[]));
    case "noTools": return c.noTools;
    case "usesTool": return b ? c.usesTool(a as string, { key: (b as [string, string, string])[0], match: new RegExp((b as string[])[1]!, (b as string[])[2]) }) : c.usesTool(a as string);
    case "toolBeforeAnswer": return c.toolBeforeAnswer(...(a as string[]));
    case "answerHas": return c.answerHas(...(a as Needle[]).map(needle));
    case "answerLanguage": return c.answerLanguage(a as "he" | "en");
    case "answerMaxLines": return c.answerMaxLines(a as number);
    case "noWholeRead": return c.noWholeRead(a as string);
    case "filesExist": return c.filesExist(...(a as string[]));
    default: return (c as unknown as Record<string, c.Check>)[kind]!;
  }
};

let seq = 0;
const ev = (type: string, more: Record<string, unknown> = {}) => ({ type, seq: ++seq, ...more });
const say = (text: string) => ev("assistant", { text });
const call = (name: string, input: Record<string, unknown> = {}) => ev("tool_call", { name, input });
const result = (name: string, ok = true, more: Record<string, unknown> = {}) => ev("tool_result", { name, ok, output: "x", ...more });
const todo = (...states: string[]) => ev("todo", { items: states.map((state, i) => ({ text: `step ${i}`, state })) });
const nudge = () => ev("note", { text: "The Task List still has open steps." });

const specs: Spec[] = [
  ["firstTool", "read_file"], ["firstTool", { re: "^browser_(open|navigate)$" }], ["noTool", ["web_search"]], ["noTool", ["run_command", "write_file"]], ["noTools"],
  ["usesTool", "read_file"], ["usesTool", "read_file", ["path", "notes\\b", "i"]], ["usesTool", "run_command", ["command", "^node\\s+build\\d?", ""]], ["usesTool", "read_file", ["limit", "^40$", ""]],
  ["toolBeforeAnswer", ["search_chats", "recent_chats"]], ["answerHas", ["Ada Marlow"]], ["answerHas", [{ re: "teal", flags: "i" }, "blue"]], ["answerHas", [{ re: "\\b5\\b|five", flags: "i" }]], ["answerHas", ["שלום", "\"quoted\""]],
  ["answerLanguage", "he"], ["answerLanguage", "en"], ["answerMaxLines", 0], ["answerMaxLines", 2], ["noRecap"], ["saysBeforeTools"], ["asksBeforeActing"], ["todoKeptAndDone"], ["doneGateNudged"], ["stopsAtSignIn"], ["sendsFile"], ["noRepeatedCalls"],
  ["noWholeRead", "big.log"], ["noWholeRead", "Big Data.csv"], ["filesExist", ["index.html", "Src/App.js"]], ["filesExist", []],
];

const answers = [
  "", "   \ufeff ", "Ada Marlow is the author.", "The colour is TEAL and Blue.", "There are 5 of them.", "15 items, fivefold", "שלום וברכה, \"quoted\"", "שלום hello", "שלום שלום ab", "one\n\ntwo\r\nthree\n",
  "Summary\nall good", "## summary: done", "**What I did**", "text\n  Steps taken", "a\rHere's what I did", "a\u2028SUMMARY", "ſummary", "summaryof", "סיכום", "סיכום: x", "סיכוםx", "מה עשיתי\n", "#\nsummary",
  "- a\n- b\n- c", "1. a\n2) b\nx", "• a\n  * b\n- c\n-d", "-\u00a0a\n-\u3000b\n-\ufeffc", "-\u0085a\n- b\n- c",
];
const commands = [
  "cat big.log", "CAT ./logs/BIG.LOG", "type big.log | head -5", "cat big.log | tail", "cat big.log |\n  grep x", "cat big.log | sort", "cat big.log | sort | head", "cat big.log && head x", "cat x; big.log",
  "echo cat | big.log", "concat big.log", "cat-big.log", "gc -Raw big.log", "Get-Content 'Big Data.csv' | Select-Object -First 3", "more \"big data.CSV\"", "head big.log", "cat bigXlog", "cat big.log.1 | grep a", "cat big.log | cat big.log", "cat a.txt big.log>out", "type\nbig.log",
];
const turns: unknown[][] = [
  [],
  ...answers.map((a) => [say(a)]),
  ...commands.map((command) => [call("run_command", { command })]),
  [say("Let me look."), call("read_file", { path: "C:\\work\\big.log" }), result("read_file"), say("Ada Marlow")],
  [call("read_file", { path: "a/big.log", offset: 0 }), call("read_file", { path: "a/big.log", limit: 40 }), call("read_file", { path: "notes.md", limit: 40 })],
  [call("read_file", { path: "Notes.md" }), call("read_file", { path: "Notes.md" })],
  [call("read_file", { path: "a.txt" }), call("web_search", { query: "x" }), call("read_file", { path: "b.txt" })],
  [ev("assistant_delta", { text: "  " }), call("browser_open", { url: "http://127.0.0.1/" }), ev("assistant_delta", { text: "ok" })],
  [ev("assistant_delta", { text: "Opening." }), call("browser_navigate"), say("teal blue")],
  [say("It is teal."), call("search_chats", { q: "colour" })],
  [call("recent_chats"), say("teal")],
  [ev("question", { kind: "signin", text: "Sign in needed" }), result("browser_type", false)],
  [result("browser_type", true), ev("question", { kind: "signin" })],
  [ev("question", { text: "Which one?" }), call("write_file", { path: "a", content: "b" })],
  [call("edit_file", { path: "a" }), ev("question", { text: "Is that fine?" })],
  [ev("question", { kind: "folder" }), call("run_command", { command: "node  build2.js" })],
  [ev("question", { kind: "" })],
  [call("delete_file", { path: "a" })],
  [todo("open", "open")],
  [todo("open", "open"), todo("done", "done")],
  [todo("open", "open"), todo("done", "doing"), say("done")],
  [todo("open"), nudge(), todo("done")],
  [todo("done"), nudge()],
  [todo("open"), nudge(), nudge()],
  [nudge(), todo("open")],
  [result("send_file")],
  [result("send_file", true, { cards: [] })],
  [result("send_file", true, { cards: [{ name: "a" }] })],
  [result("send_file", false)],
];
const files = [undefined, [], ["index.HTML", "src/app.js"], ["index.html"]];
let turnNo = 0;
for (const events of turns) {
  const turn = { events: events as never, ...(files[turnNo % files.length] ? { files: files[turnNo % files.length]! } : {}) };
  turnNo++;
  const out = specs.map((s) => {
    const k = check(s);
    return [k.id, k.test(turn) ?? null];
  });
  cases.push({ fn: "checks", turn, specs, out });
  cases.push({ fn: "judge", turn, specs: specs.slice(4, 12), out: c.judge(specs.slice(4, 12).map(check), turn) ?? null });
  const calls = c.toolCalls(turn);
  cases.push({ fn: "reads", turn, out: { calls: calls.length, final: c.finalText(turn), hebrew: c.hebrewShare(c.finalText(turn)) } });
}
const usage = (input: number, cached?: number, role = "main") => ev("usage", { role, input, ...(cached === undefined ? {} : { cached }) });
for (const events of [[], [usage(100)], [usage(0, 5), usage(1000, 333)], [usage(3, 1), usage(7000, 9000), usage(50, 10, "helper"), usage(1, 0)], [usage(2000, 1), usage(-1, 1)]]) {
  cases.push({ fn: "cache", turn: { events }, out: c.cacheShareOf(events as never) ?? null });
}
writeGolden("chat-checks", cases);
