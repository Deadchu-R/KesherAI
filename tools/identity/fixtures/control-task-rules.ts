/**
 * Golden fixtures of a computer task's rules, for tests/control_task_rules.rs (MC1.3). Everything is made up. Control
 * and invisible characters, and the first letter of anything shaped like a key, are written as `⟂hex;` (the test turns
 * them back), so the fixture file holds nothing that looks like a real one.
 */
import { readFileSync } from "node:fs";
import { actionableCount, choosePlanner, chooseSense, FRAME_W, frameChanged, frameSignature, goalAllowsInstall, goalRefusal, looksSecret, parsePlan, parseTaskRequest, scrubLog, stepVerdict, targetOf, TASK_LIMITS, TREE_ENOUGH } from "../../../packages/core/src/control-task-rules.js";
import { writeGolden } from "../golden.mjs";

const HIDDEN = /(?![\t\n\r])[\p{Cc}\p{Cf}]|[\u2028\u2029]/gu;
const hex = (c: string) => `⟂${c.codePointAt(0)!.toString(16)};`;
const show = (s: string) => s.replace(/\p{Cs}/gu, "\uFFFD").replace(HIDDEN, hex).replace(/(sk|pk|rk)(?=[-_])|gh[pousr]_|xox[abpr]-|AIza|eyJ/g, (m) => hex(m[0]!) + m.slice(1));
const cases: unknown[] = [];
const add = (fn: string, i: unknown, o: unknown) => cases.push(JSON.parse(JSON.stringify({ fn, i, o: o ?? null }), (_k, v) => (typeof v === "string" ? show(v) : v)));
let seed = 23;
const rand = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
const one = <T>(a: readonly T[]): T => a[rand(a.length)]!;
const maybe = <T>(key: string, a: readonly T[], of = 2): Record<string, T> => (rand(of) ? {} : { [key]: one(a) });

add("constants", null, [TASK_LIMITS.goalChars, TASK_LIMITS.apps, TASK_LIMITS.maxSteps, TASK_LIMITS.maxMinutes, TASK_LIMITS.defaultSteps, TASK_LIMITS.defaultMinutes, FRAME_W, TREE_ENOUGH]);

// Every word of every expression of the source, so a word missing on either side shows.
const source = readFileSync(new URL("../../../packages/core/src/control-task-rules.ts", import.meta.url), "utf8");
const words = [...new Set([...source.matchAll(/(?:\[\/|= \/|test\(\/|\(\/)((?:\\.|[^/\n])+)\/i?[,;)]/g)].flatMap((m) => m[1]!.replace(/\\[bsdS][*+?]?/g, " ").replace(/\\/g, "").split(/[()|^$[\]?*+{}]+/)).filter((w) => w.trim().length > 1 && !/^[A-Za-z0-9-]*[_{,]/.test(w)))];
const SPACES = [" ", " ", "  ", "\t", "\n", "\u00a0", "\u0085", "\ufeff", "\u2028", "\u200b", "", ".", ", ", "-", "_", "😀", "x", "(", "$", "…", ":", "!"];
const PIECES = [...words, "the", "a", "my", "password", "type", "PASTE", "קנה", "install", "setup", "set up", "$5", "5 €", "usd", "permanently", "Shift+Delete", "shift + delete"];
const phrase = () => Array.from({ length: 1 + rand(4) }, () => one(PIECES)).join(one(SPACES));
for (const w of words) for (const s of [w, ` ${w.toUpperCase()} `, `x${w}x`, `${w}${one(SPACES)}now`, `please ${w}.`]) add("goal", s, [goalRefusal(s) ?? null, goalAllowsInstall(s)]);
for (let n = 0; n < 1500; n++) {
  const s = phrase();
  add("goal", s, [goalRefusal(s) ?? null, goalAllowsInstall(s)]);
}
for (const s of [`type ${"x".repeat(38)} password`, `type ${"x".repeat(39)} password`, `type ${"😀".repeat(19)} password`, `type ${"😀".repeat(20)} password`, "type it. password", "הקלד\nסיסמה"]) add("goal", s, [goalRefusal(s) ?? null, goalAllowsInstall(s)]);

// Secrets: made-up shapes only.
const CARD = "4111 1111 1111 1111";
const body = (n: number) => Array.from({ length: n }, () => one([..."aB3"])).join("");
const SECRETS = [CARD, "4111-1111-1111-1111", "4111111111111112", "5500005555555559", "4111 1111 1111 111", `1234 ${CARD}`, `${CARD} 99999`, `99999 ${CARD}`, "2027 4111111111111111", "12-378282246310005", "992027 4111111111111111 12", "7777 4111111111111111", `id 41111111111111111111`, "378282246310005", "IL62 0108 0000 0009 9999 999", "GB82WEST12345698765432", "gb82west12345698765432", "AB12 3456", `sk-${body(16)}`, `sk-${body(15)}`, `sk_live_${body(20)}`, `rk-ant-${body(18)}`, `AIza${body(30)}`, `AIza${body(29)}`, `ghp_${body(30)}`, `ghz_${body(30)}`, `xoxb-${body(10)}`, `eyJ${body(10)}.${body(10)}`, `${body(31)}`, `Ab1${body(29)}`, `Ab1${body(29)} x`, `Ab1${body(29)}é`, "hello world", "", "  ", `x${CARD}y`, `אsk-${body(16)}`, `4111😀1111 1111 1111`, "1111111111111111111111111111111111111111"];
for (const s of SECRETS) for (const t of [s, ` ${s}\u00a0`, `say ${s}.`]) add("secret", t, looksSecret(t));
for (let n = 0; n < 600; n++) {
  const s = Array.from({ length: rand(30) }, () => one(["1", "1", "4", "0", "5", " ", "-", "A", "B", "z", "_", "."])).join("");
  add("secret", s, looksSecret(s));
}

const NAMES = [undefined, "", "Save", "Buy", "Buy now", "Buy…", "buyer", "Pay $5", "Order 5€ now", "5 USD plan", "Price $5", "Subscribe!", "Delete", "Delete permanently", "Empty Recycle Bin", "Format", "Information", "Install", "Installed", "Download…", "Get", "Gettysburg", "Update:", "Password", "Spin", "PIN", "Card number", "קנה", "קנייה", "התקן", "  Buy  ", "\u0085Buy", "\ufeffInstall", ...words];
for (let n = 0; n < 2500; n++) {
  const step = { do: one(["invoke", "invoke", "set_value", "type", "key", "click", "open_app", "done"] as const), ...maybe("action", ["invoke", "toggle", "expand", ""], 4), ...maybe("value", ["hello", CARD, ""]), ...maybe("text", ["hello", `sk-${"a1B2".repeat(5)}`, ""]), ...maybe("keys", ["enter", "shift+delete", "Shift + Del", "shift+delete2", "ctrl+shift\u00a0+del", "delete"]) };
  const name = one(NAMES);
  const target = rand(5) ? { ...(name !== undefined ? { name } : {}), ...(rand(5) ? {} : { password: true }) } : undefined;
  const goal = one(["open the app", "install the editor", "עדכן את התוכנה", "read it"]);
  add("verdict", { step, goal, ...(target ? { target } : {}) }, stepVerdict(step, { goal, ...(target ? { target } : {}) }));
}

const BODIES: unknown[] = [undefined, null, 3, "x", [], {}];
const goals = ["", "   ", "open the editor", "  build the level \u00a0", "buy the pack", "type my password", "g".repeat(2000), "g".repeat(2001), `${"😀".repeat(1001)}`, 5];
const APPS = [undefined, undefined, null, "a", [], ["notepad"], ["notepad.exe", " Notepad.EXE ", "notepad"], ["a.exe.exe"], ["bad/name"], [""], [".exe"], [3], ["x".repeat(60)], ["x".repeat(61)], ["a", "b", "c", "d", "e", "f", "g", "h", "i"], Array(9).fill("a"), ["é"]];
const NUMS = [undefined, undefined, null, 0, 1, 15, 40, 41, 120, 121, 2.5, -1, "5", 1e300];
for (const b of BODIES) add("request", { body: b ?? null, budget: 40 }, parseTaskRequest(b ?? null));
for (let n = 0; n < 1200; n++) {
  const b = JSON.parse(JSON.stringify({ goal: one(goals), apps: one(APPS), maxSteps: one(NUMS), maxMinutes: one(NUMS), model: one([undefined, undefined, "auto", "gemini", "local", "opus", null, 1]) })) as unknown;
  const budget = one([0, 1, 8.9, 40, 120, 500, -3, 0.5, -0.5]);
  add("request", { body: b, budget }, parseTaskRequest(b, budget));
}

const PLAN = ['{"do":"look"}', '```json\n{"do":"invoke","ref":"u3","note":"n"}\n```', 'I will {"do":"click","x":1,"y":2.5} now {"do":"done"}', '{"do":"click","x":"1","y":2}', '{"do":"click","x":1e999,"y":2}', '{"do":"type"}', '{"do":"type","text":""}', '{"do":"set_value","ref":"u1","value":"a}{\\"b"}', '{"do":"key","keys":"' + "k".repeat(100) + '"}', '{"do":"open_app","app":3}', '{"do":"wait","seconds":2,"amount":-0}', '{"do":"nope"}', '{"do":3}', '{"ref":"u1"}', "{", "}{", "no json", '{"do":"ask","question":"q?"', '{"do":"look","do":"done","summary":"s"}', '{"do":"done","x":{"y":{}}}', "{'do':'done'}", '{"do":"done",}', '{"do":"done","note":"a\tb"}', '{"do":"done","n":01}', '{"a":{"do":"done"}}', '{"do":"done","summary":"\\u05d0\\ud83d\\ude00"}', `{"do":"done","summary":"${"s".repeat(700)}"}`, '{"do":"scroll","x":0,"y":0}'];
for (const p of PLAN) add("plan", p, parsePlan(p));

const TREE = [
  'u1 Window "Editor"', '  u2 Button "Save" [invoke]', '  u3 Edit "Password" (password field) [set_value]', '    u4 CheckBox "On" [toggle] disabled', '\u00a0 u5 ListItem [a,select]', 'u6 Text "plain" [value]', ' u7 Button "a b" [invoke] (disabled)', 'u8  Button [expand]', 'u9 Button ""  [invoke]', 'u12 Button "Twelve" [invoke]', 'x1 Button "no" [invoke]', 'u Button [invoke]', 'u10 Button "[disabled]" [invoked]', 'u11\tButton [invoke]', ' Button "odd"', '   lead "x"', 'u13 Button "unclosed [invoke]',
];
const REFS = ["u1", "u2", "u3", "u4", "u5", "u8", "u9", "u12", "u13", "u99", "u1.*", "(u2)", "", "!!", "Button"];
for (let n = 0; n < 700; n++) {
  const tree = Array.from({ length: rand(8) }, () => one(TREE)).join("\n");
  const ref = one(REFS);
  add("tree", [tree, ref], [actionableCount(tree), targetOf(tree, ref) ?? null]);
}

const picture = (width: number, height: number) => ({ width, height, data: Uint8Array.from({ length: width * height * 4 }, () => rand(256)) });
for (const [w, h] of [[1, 1], [32, 18], [33, 19], [64, 36], [100, 7], [97, 41], [200, 1], [40, 100]] as const) {
  const img = picture(w, h);
  add("frame", { width: w, height: h, data: Buffer.from(img.data).toString("hex") }, Buffer.from(frameSignature(img)).toString("hex"));
}
for (let n = 0; n < 200; n++) {
  const a = Uint8Array.from({ length: one([1, 50, 100, 576]) }, () => rand(200));
  const b = Uint8Array.from(rand(8) ? a : [...a, 1]);
  for (let k = rand(10); k > 0; k--) {
    const i = rand(b.length);
    b[i] = b[i]! + one([9, 10, 11, 40]);
  }
  const first = !rand(10);
  add("changed", [first ? null : Buffer.from(a).toString("hex"), Buffer.from(b).toString("hex")], frameChanged(first ? undefined : a, b));
}

for (const uia of [true, false]) for (const actionable of [0, 4, 5, 9]) for (const wantLook of [true, false]) add("sense", { uia, actionable, wantLook }, chooseSense({ uia, actionable, wantLook }));
for (const model of ["auto", "gemini", "local"] as const) for (const gemini of [true, false]) for (const local of [true, false]) for (const down of [true, false]) add("planner", { model, gemini, local, down }, choosePlanner(model, { gemini, local }, down));

// Made-up folders only.
const LOG = ["C:\\Users\\example\\AppData\\x.log", "d:\\USERS\\" + "Some One\\x", "C:\\Users\\\\x", "C:\\Users\\ x", "c:/Users/example/x", "/home/example/.config", "/Users/example", "/HOME/example", "/home//x", "/home/", "a /home/a/b and /Users/b\"c", "line one\r\nline two\n\n", "C:\\Users\\example\"quoted", "\\Users\\example", `${"y".repeat(398)}😀z`, "שלום /home/example/שלום", "/home/C:\\Users\\example"];
for (const l of LOG) add("scrub", l, scrubLog(l));
writeGolden("control-task-rules", cases);
