/** Golden cases for agent/shape.rs (K119). Made-up data only. */
import { asksManySteps, asksPermission, cleanSaid, finishFollowUp, forgotSendFile, hasStepRecap, needsHebrewRewrite, proseLines, shapeFollowUp, stripCode } from "../../../packages/agent/src/turn-shape.js";
import { verifyTurn, EffortCalibrator } from "../../../packages/agent/src/effort.js";
import { checkDistilled, clipForModel, distillSkip, distillUser, formatDistilled, openOriginal } from "../../../packages/agent/src/distill.js";
import { ReadMemo, wholeLongDocNote } from "../../../packages/agent/src/read-memo.js";
import { cutPoint, shortenOldToolOutputs, transcript } from "../../../packages/agent/src/context.js";
import { writeGolden } from "../golden.mjs";

async function main(): Promise<void> {
  const cases: unknown[] = [];
  const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });

  const answers = [
    "Done.", "First, I read it. Then I fixed it.", "1. created a\n2. ran b", "שלב 1 ושלב 2", "```\nfirst, i x\nthen i y\n``` ok", "- קראתי את הקובץ\n- תיקנתי\n- הרצתי בדיקות",
    "I changed the parser and the reader and all of the tests are now passing with no errors at all.", "Shall I go on?", "I can do it.\nShould I write the file?", "Want me to delete the folder?",
    "The plan is ready.\n\nרוצה שאמשיך?", "<tool_call>\nI will read it", "`x` " + "word ".repeat(60), "First, I did a. " + "line\n".repeat(30) + "Finally, I did b.",
    "see https://example.com/a/b and C:\\x\\y.txt notes.txt", "עשיתי את זה בקובץ app.ts",
  ];
  const users = ["please fix it", "תתקן את זה בבקשה", "what is this?", "make a report file", "תכין לי סיכום", "can you write the readme"];
  for (const a of answers) {
    add("strip", a, stripCode(a));
    add("recap", a, hasStepRecap(a));
    add("lines", a, proseLines(a));
    add("said", a, cleanSaid(a));
    add("many", a, asksManySteps(a));
    for (const u of users) {
      add("permission", [a, u], asksPermission(a, u, false));
      add("hebrew", [u, a], needsHebrewRewrite(u, a));
      add("shape", [a, u], shapeFollowUp(a, u));
    }
  }
  for (const u of users) add("forgot", u, forgotSendFile(u, true, false, true));
  for (const used of [[], ["act"], ["act", "send-file"]]) {
    const o = { answer: "Shall I go on?", userText: "make a report file", askedUser: false, used: new Set(used), skip: false, madeFile: true, sentFile: false, canSend: true };
    add("follow", used, finishFollowUp(o));
  }

  const spec = [{ name: "t", description: "", inputSchema: { type: "object", required: ["a"], properties: { a: { type: "string" }, n: { type: "integer" }, o: { type: "object" }, l: { type: "array" }, b: { type: "boolean" }, f: { type: "number" } } } }];
  const call = (args: object, name = "t") => ({ id: "1", name, arguments: args });
  for (const turn of [
    { text: "x", toolCalls: [], truncated: true }, { text: "  ", toolCalls: [] }, { text: "", toolCalls: [call({ a: "1", n: 2, o: {}, l: [], b: true, f: 1.5, extra: null })] },
    { text: "", toolCalls: [call({}, "u")] }, { text: "", toolCalls: [call({})] }, { text: "", toolCalls: [call({ a: 1 })] }, { text: "", toolCalls: [call({ a: "", n: 1.5 })] }, { text: "", toolCalls: [call({ a: "", o: [] })] },
  ]) {
    const v = verifyTurn(turn as never, spec);
    add("verify", turn, v.ok ? null : (v as { reason: string }).reason);
  }
  const cal = new EffortCalibrator();
  for (const passed of [true, false, false, true, false, false, true, true, true, true, true, true]) {
    cal.record("k", passed);
    add("effort", passed, [cal.startLevel("k"), cal.stats("k").samples, cal.stats("k").failed]);
  }

  const long = "ok line\n".repeat(500);
  for (const [tool, args, output, goal] of [
    ["read_file", {}, long, ""], ["run_command", {}, "short", ""], ["run_command", { full: true }, long, ""], ["run_command", {}, long, "show me the full log"], ["run_command", {}, long, "הפלט המלא"],
    ["run_command", {}, long + "password = x", ""], ["run_command", { command: "npm audit" }, long, ""], ["run_command", {}, long + "Bearer abcdefghijklmnop", ""], ["check_code", {}, long, "fix it"],
  ] as const) add("skip", [tool, args, output, goal], distillSkip(tool, args as never, output, goal));
  add("user", ["the  goal\nhere", "cmd".repeat(200), "x".repeat(30000)], distillUser("the  goal\nhere", "cmd".repeat(200), "x".repeat(30000)));
  add("clip", "ab".repeat(13000), clipForModel("ab".repeat(13000)));
  const out = "compile src/a.ts\n" + "noise\n".repeat(50) + "error TS2304: missing name in src/b.ts:4:2\nExit code 1.\n";
  for (const a of ["", "x".repeat(400), "error TS2304: missing name in src/b.ts:4:2", "see src/zz.ts", "failed in b.ts", "nothing about it", "made.py was wrong. error TS2304: missing name in src/b.ts:4:2", "at src/b.ts:4:2: error TS2304: missing name in src/b.ts:4:2"]) add("check", [a, out], checkDistilled(a, out));
  add("format", ["c1", "  short  ", out], formatDistilled("c1", "  short  ", out));
  const big = Array.from({ length: 900 }, (_, i) => `line ${i} ${i % 7 ? "" : "seven (x"}`).join("\n") + "\n\n";
  const messages = [{ role: "tool" as const, content: "d", toolCallId: "c", original: big }];
  add("original-text", big, null);
  for (const o of [{}, { from: 100 }, { from: 999999 }, { tail_lines: 3 }, { tail_lines: 5000 }, { grep: "seven" }, { grep: "line 1[0-2] " }, { grep: "(x" }, { grep: "absent" }]) add("original", o, openOriginal(messages, "c", o));
  for (const p of ["docs/WORK_LIST.md", "a\\HANDOFF.md", "a/README.md"]) for (const range of [false, true]) add("doc", [p, range], wholeLongDocNote(p, range ? { offset: 1 } : {}));

  const memo = new ReadMemo();
  for (let i = 0; i < 4; i++) {
    const key = ReadMemo.key("/a", i === 3 ? { offset: 5, limit: 10 } : {});
    const step = memo.tick();
    const again = await memo.repeat(key, { size: 1, mtimeMs: 2 }, () => true, "a", async () => (i === 2 ? "Outline" : ""));
    add("memo", i, [key, again ?? null, memo.record(key, { size: 1, mtimeMs: 2 }, `c${i}`, step) ?? null]);
  }

  const talk = [
    { role: "system", content: "s" }, { role: "user", content: "u1 " + "a".repeat(2000) }, { role: "assistant", content: "", toolCalls: [{ id: "1", name: "n", arguments: { p: "q".repeat(300) } }] },
    { role: "tool", content: "t".repeat(3000), toolCallId: "1", toolName: "n" }, { role: "user", content: "u2" }, { role: "assistant", content: "done" },
  ] as never[];
  add("talk", talk, null);
  for (const [keep, step] of [[0, 1], [2, 1], [2, 4], [8, 0]]) add("shorten", [keep, step], shortenOldToolOutputs(talk, keep, step));
  for (const budget of [100000, 5000, 100, 1]) add("cut", budget, cutPoint(talk, budget));
  for (const max of [100000, 200]) add("transcript", max, transcript(talk, max, (c) => (c === "u2" ? "<guest>u2</guest>" : undefined)));
  writeGolden("agent-shape", cases);
}
void main();
