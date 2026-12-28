/** Golden cases for chat_stats.rs (CP7.2): chat-stats.ts. Made-up data only. */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { analyzeChatTool, chatStats, parseChat } from "../../../packages/core/src/chat-stats.js";
import { writeGolden } from "../golden.mjs";
import { useZone } from "../zones.mjs";

const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });
const parsed = (raw: string) => parseChat(raw).map((m) => ({ ...(m.at ? { at: m.at.getTime() } : {}), from: m.from, text: m.text }));

const long = "word ".repeat(30);
const names = ["Dana", "Yossi כהן", "0501234567", "501234567", "7", "month", "😀".repeat(30), "a".repeat(60), "a".repeat(61), "😀".repeat(31)];
const texts = [
  "",
  "hello",
  "\ufeff[31/12/2023, 21:41:02] Dana: Happy new year 😀🎉?\n[31/12/2023, 21:45:00] Yossi: you too 🎉\n  a second line\n\n[01/01/2024, 01:10:00] Dana: ok\n[02/01/2024, 09:00:00] Yossi: morning? ❤️ ©",
  "\u200e[1.2.24, 9:05] Dana: a\n12/31/23, 9:41 PM - Yossi: b\n1/13/24, 12:00 a.m. - Dana: c\n1/14/24, 12:00 P M – Yossi: d",
  "2024-03-05, 23:59 - Dana: iso style\n2024-03-06, 00:00 - Yossi: next\n99/99/99, 10:00 - Dana: no date\n31/02/24, 25:70 - Dana: rolls over",
  "3/29/24, 02:30 - Dana: skipped hour\n10/27/24, 01:30 - Yossi: twice",
  "12/31/23, 21:00 - Messages and calls are end-to-end encrypted: no\n12/31/23, 21:01 - Dana: <Media omitted>\n12/31/23, 21:02 - Dana: I left it here\n12/31/23, 21:03 - Dana: I LEFT " + long + "\n12/31/23, 21:04 - Admin: changed the subject to x\n12/31/23, 21:05 - Dana: stays",
  "Dana: hi\nYossi: hey there?\nand more\n: not a name\nx".repeat(3),
  "Dana: hi\r\nYossi: hey\r\nDana: line\u2028separator\nDana: trailing\r",
  names.map((n, i) => `1/1/24, 10:0${i} - ${n}: m ${"😀".repeat(i)}`).join("\n"),
  names.map((n) => `${n.slice(0, 40)}: plain`).join("\n"),
  Array.from({ length: 40 }, (_, i) => `${(i % 28) + 1}/${(i % 12) + 1}/2${2 + (i % 3)}, ${i % 24}:${String(i % 60).padStart(2, "0")} - ${["Dana", "Yossi", "Noa"][i % 3]}: ${"really? ".repeat(i % 5)}${["😀", "🎉", "🔥", "👍", "❤", "🙂", "😂"][i % 7]}${["😀", "🎉", "🔥"][i % 3]}`).join("\n"),
  JSON.stringify({ messages: [{ type: "message", date: "2024-01-05T23:10:00", from: "Dana", text: "hi" }, { type: "service", from: "x", text: "y" }, { type: "message", date: "2024-01-05T23:12:00Z", from: "Yossi", text: ["see ", { type: "link", text: "example.com" }, { type: "x" }, 5] }, { type: "message", from: "Dana" }, { type: "message", from: "", text: "no name" }, { type: "message", from: 12, text: 4 }] }),
  '  {"messages": null}',
  '{"messages": 4}\nDana: fallback\nYossi: yes',
  '{"messages": [null]}\nDana: fallback',
  '{"messages": [{"type":"message","from":"a","text":[null]}]}',
  "{not json\nDana: hi\nYossi: yo",
  "{}",
  JSON.stringify({ messages: [{ type: "message", date: "not a date", from: "Dana", text: "hi" }, { type: "message", date: "2024-01-05T23:12:00", from: "Yossi", text: "yo" }, { type: "message", date: 1e20, from: "Dana", text: "far" }, { type: "message", date: "2024-13-45T10:00:00", from: "Yossi", text: "last" }] }),
];
for (const zone of ["UTC", "Asia/Jerusalem", "America/New_York"]) {
  cases.push({ fn: "zone", in: zone, out: useZone(zone) });
  for (const raw of texts) {
    add("parse", raw, parsed(raw));
    add("stats", raw, chatStats(parseChat(raw)));
    add("tool", { text: raw }, (await analyzeChatTool.run({ text: raw }, {} as never)).output);
  }
}
const many = Array.from({ length: 200 }, (_, i) => `1/1/24, 10:00 - person number ${i}: hi`).join("\n");
add("tool", { text: many }, (await analyzeChatTool.run({ text: many }, {} as never)).output);
add("spec", null, { risk: analyzeChatTool.risk, spec: analyzeChatTool.spec });
const dir = mkdtempSync(join(tmpdir(), "stats-"));
const chat = "Dana: hi\nYossi: hello";
writeFileSync(join(dir, "chat.txt"), chat);
for (const path of ["chat.txt", "[Attached: chat.txt]", "attached:  chat.txt ", "[ATTACHED: chat.txt]"]) {
  add("read", { path, file: "chat.txt", content: chat }, (await analyzeChatTool.run({ path }, { workspace: dir } as never)).output);
}
rmSync(dir, { recursive: true, force: true });
writeGolden("chat-stats", cases);
