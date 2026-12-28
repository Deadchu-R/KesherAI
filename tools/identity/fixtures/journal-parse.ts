/** Golden cases for journal_parse.rs (SD2.2): journal-parse.ts. Made-up data only. */
import { dayKey, dayStats, meetingTranscript, parseInsights, parseMeeting, skipReason } from "../../../packages/core/src/journal-parse.js";
import type { Capture, Meeting } from "../../../packages/core/src/journal.js";
import { writeGolden } from "../golden.mjs";

// A fixed zone with summer time; each case carries the offsets, so the Rust test needs no zone of its own.
process.env.TZ = "Asia/Jerusalem";

const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });
const offsets = (times: number[]) => times.map((t) => [t, -new Date(t).getTimezoneOffset()]);

const T = Date.parse("2026-03-10T07:00:00.000Z");
for (const t of [T, 0, Date.parse("2026-12-31T22:00:00Z"), Date.parse("2026-12-31T21:59:59.999Z"), Date.parse("2026-03-26T23:30:00Z"), Date.parse("2026-10-24T22:30:00Z"), Date.parse("2028-02-29T12:00:00Z"), T + 0.9]) add("day", { t, offsets: offsets([t]) }, dayKey(t));

const apps = ["1Password", "1password.EXE", "Bitwarden", "keepass", "KeePassXC", "LastPass", "dashlane", "nordpass", "enpass", "keeper", "LockApp", "LogonUI", "consent", "CredentialUIBroker", "keepassx", "my1password", "1password.exe.exe", "notepad", "Game.exe", "אפליקציה", "\u212Aeeper", ".exe", ""];
const titles = ["x", "New InPrivate tab", "incognito", "Private Browsing", "גלישה בסתר - דף", "חלון פרטי", "Sign-in", "PayPal Checkout", "התחברות לחשבון", "private  browsing"];
const exclude = ["", "  ", " NotePad.exe ", "game", "אפליקציה", ".EXE"];
for (const app of apps) add("skip", { app, title: "x", exclude }, skipReason(app, "x", exclude));
for (const title of titles) {
  add("skip", { app: "chrome", title, exclude: [] }, skipReason("chrome", title, []));
  add("skip", { app: "game", title, exclude }, skipReason("game", title, exclude));
}

const cap = (sec: number, app: string, title = "", over: Partial<Capture> = {}): Capture => ({ t: T + sec * 1000, app, title, ...over });
const day: Capture[] = [
  cap(0, "code"), cap(30, "code"), cap(60, "chrome", "Zoom Meeting"), cap(90, "chrome", "Zoom Meeting"), cap(120, "chrome", "docs"), cap(150, "zoom workplace"),
  cap(180, "x", "Discord general voice"), cap(210, "x", "discord\nvoice"), cap(240, "x", "voice discord"), cap(270, "slack", "a huddle"), cap(300, "", "Google Meet"), cap(330, "", ""),
  cap(360, "code", "", { idle: true }), cap(390, "mail"), cap(391, "mail"), cap(4000, "Teams", "Stand-up | Microsoft Teams"), cap(4030, "Teams", "Stand-up | Microsoft Teams"), cap(4060, "Teams", "Stand-up | Microsoft Teams"),
  cap(4090, "Teams", "Stand-up | Microsoft Teams"), cap(4120, "Teams", "Stand-up | Microsoft Teams"), cap(4500, "Skype", ""), cap(4530, "Skype", ""), cap(4560, "Skype", ""), cap(4590, "Skype", ""), cap(9000, "webex", "meet.google"), cap(8990, "code"),
];
const long = Array.from({ length: 400 }, (_, i) => cap(i * 37, ["a", "b", "c"][Math.floor(i / 7) % 3]!, "", i % 53 === 0 ? { idle: true } : {}));
const night = Array.from({ length: 30 }, (_, i) => cap(14 * 3600 + i * 600, "n"));
for (const [caps, interval] of [[[], 30], [[cap(0, "solo")], 30], [[cap(0, "solo")], 600], [day, 30], [day, 3600], [long, 30], [long, 7], [night, 600], [[cap(0, "i", "", { idle: true })], 30]] as const) {
  add("stats", { caps, interval, offsets: offsets(caps.map((c) => c.t)) }, dayStats([...caps], interval));
}

const answers = [
  "", "no json", "{", "}", "} {", "5}", "{}", "text {\"a\":1} more", "```json\n{\"observations\":[]}\n```", "{bad}", "{\"a\":1}{\"b\":2}",
  JSON.stringify({ observations: [{ text: "a", from: "9", extra: [1] }, { text: 1 }, null, "x", { kind: "k" }], actions: [{ text: "", who: "me" }, {}], entities: [{ name: "Al" }, { name: " a " }, { name: "😀" }, { name: 5 }, { name: "אב", kind: "p" }] }),
  '{"observations":{"text":"a"},"actions":"a","entities":null}',
  '{"observations":[{"text":"a","10":1,"2":2,"text":"b","n":1.50e1}]}',
  JSON.stringify({ summary: "S".repeat(3100), decisions: [...Array.from({ length: 40 }, (_, i) => `d${i}`), 5], actions: [{ text: "do", who: "" }, { text: "go", who: "Dana", more: 1 }, { text: 3 }, null, { who: "x" }, { text: "n", who: 4 }] }),
  '{"summary":5,"decisions":"x","actions":{}}',
  `  ${"plain answer ".repeat(300)}  `,
];
for (const text of answers) {
  add("insights", text, parseInsights(text));
  add("meeting", text, parseMeeting(text));
}

const seg = (sec: number, text: string, over: object = {}) => ({ t: T + sec * 1000, text, ...over });
const segments = [seg(0, "שלום", { who: "me", speaker: 2 }), seg(59.9, "a\nb", { who: "others" }), seg(60, "c", { who: "others", speaker: 1 }), seg(3600, "d", { speaker: 3 }), seg(50000, "e", { speaker: 0, who: "others" }), seg(60000, "f", { speaker: 0 }), seg(17 * 24 * 3600, "g")] as Meeting["segments"];
for (const list of [[], segments]) add("transcript", { segments: list, offsets: offsets(list.map((s) => s.t)) }, meetingTranscript({ segments: list }));

writeGolden("journal-parse", cases);
