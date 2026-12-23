/** Golden cases for agent/text.rs (K106). Made-up data only. */
import { askItems, chatContextLanguage, dateFirst, failureKey, gateView, languageNote, languageReminder, lineDelta, todayLine, withLanguageReminder, withoutNotes, sortSpecs } from "../../../packages/agent/src/session.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });
const now = "[KesherAI] Now: Sunday, 2026-11-29 14:05 (Asia/Jerusalem).";

const texts = [
  "Please fix the login page", "תתקן את handleClick בקובץ src/app.ts", "שלום וברכה לכולם", "hi", "```js\nconst a = 1\n``` מה זה עושה כאן",
  "look at https://example.com/a/b and `npm test` שלום", "Привет, как дела", "こんにちは世界", "مرحبا بكم", "[שלום עולם] hello there friend", "`unclosed ``` x",
  `fix it\n\n${now}`, `${now}\n\nfix it\n\n[KesherAI] Reply to the user in Hebrew.`, `a\n\n[KesherAI] two\nlines\n\nb\n\n[KesherAI] last`, `x\n\n${now}\n\ny`,
];
for (const t of texts) {
  add("context", t, chatContextLanguage(t));
  add("without", t, withoutNotes(t));
  add("first", t, dateFirst(t));
  add("note", t, languageNote(t));
}
add("reminder", "Russian (or the Cyrillic-script language they use)", languageReminder("Russian (or the Cyrillic-script language they use)"));
add("today", ["Sunday", 2026, 11, 29, 14, 5, "Asia/Jerusalem"], todayLine(new Date("2026-11-29T12:05:00Z"), "Asia/Jerusalem"));
for (const output of [
  "ok\n  TypeError: x is not a function at a.ts:12:5\n", "src/a.ts(3,14): error TS2304: Cannot find name 'foo'.", "Exit code 1.", "Exit code 0.", "all good", 'failed to open "/tmp/a" after 30 tries: `x`', "error 'unclosed 12",
]) add("failure", output, failureKey("run_command", output));
for (const x of [
  "no", [],
  [{ header: "  A very long header that is cut off here  ", question: " Which? ", options: ["one", " two ", "", { label: "three", description: "d" }, "four", "five"], multiSelect: true }],
  [{ question: "q", options: [] }, { question: "", options: ["a"] }, null, { question: "q2", options: [{ description: "no label" }, { label: "l" }] }],
]) add("ask", x, askItems(x));
const msg = (role: "system" | "user" | "assistant" | "tool", content: string) => ({ role, content });
const talk = [msg("system", "s"), msg("user", "1"), msg("assistant", "a"), msg("user", "2"), msg("system", "s2"), msg("user", "3"), msg("tool", "t"), msg("user", "4")];
add("gate", talk, gateView(talk));
add("gate", talk.slice(0, 3), gateView(talk.slice(0, 3)));
add("remind", talk, withLanguageReminder(talk, "Hebrew"));
for (const [a, b] of [["", ""], ["a\nb\n", "a\nc\nc\n"], ["a\r\nb", "a\nb\n"], ["x\nx\nx", "x"], ["", "one\n\ntwo"]]) add("delta", [a, b], lineDelta(a!, b!));
const spec = (name: string) => ({ name, description: "", inputSchema: {} });
add("sort", [spec("b"), spec("A"), spec("a_b"), spec("aa")], sortSpecs([spec("b"), spec("A"), spec("a_b"), spec("aa")]));

writeGolden("agent-text", cases);
