/** Golden cases for ask_note.rs (CP7.7): ask-note.ts. Made-up data only; no real key has these shapes' values. */
import * as a from "../../../packages/core/src/ask-note.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const fake = (n: number) => "a1B2c3D4".repeat(8).slice(0, n);
const homes = ["/home/someone", "C:\\Users\\Someone", "/x", ""];
const texts = [
  "", "   ", "Run the build?", "  two\n\nlines\there\u00a0\u3000and\u0085nel  ",
  "key sk-abcdefgh and pk-12345678 rk-short sk-abc def-sk-abcdefghij xsk-abcdefgh",
  `ghp_${fake(12)} gho_abc12345 github_pat_11AAAA hf_abcdefghij xoxb_12345678 xoxz_12345678 aghp_abcdefgh12`,
  "Bearer abcd1234 token=zzzz9999 APIKEY: hunter22 api_key===abcdef password abc secret \"quoted\" Key:'x' monkey=banana key=ab&cd key:  abcde ſecret=abcdef",
  "see https://someone:pa55@example.test/x and http://u@example.test and ftp://a:b@host",
  "mail someone.cohen+x@mail.example.test, a@b, x@y.co. דנה@example.test",
  "open C:\\Windows\\system32\\a.dll then D:/data and \\\\server\\share\\f ~/notes.txt ~\\x",
  "/home/shared/file /Users/x/y /etc/passwd /var /tmp/a (/opt/b) \"/srv/c d\" `/root/e` x=/mnt/f y:/media/g a/home/a src/home/x ./etc/y /usr/bin",
  "in /home/someone/project/src/app.ts and C:\\Users\\Someone\\x and C:/Users/Someone/y",
  `${fake(31)} ${fake(32)} ${fake(40)}== ${fake(33)}=== --${fake(32)} ${"abcdefgh".repeat(5)} ${fake(20)}/${fake(20)} א${fake(36)}`,
  `-${"ab-_".repeat(8)}1 ${"x".repeat(31)}-1`,
  "word ".repeat(40), "א".repeat(119), "א".repeat(120), "א".repeat(121), `${"a ".repeat(58)}b😀😀 tail`, `${"b".repeat(10)} ${"c ".repeat(1200)}`,
];
for (const home of homes) for (const text of texts) cases.push({ fn: "line", home, in: text, out: a.askQuestionLine(text, home) });
for (const lang of ["he", "en", "fr", null]) {
  for (const key of ["run", "notNow", "approve", "deny", "continue", "cancel", "stop"] as const) cases.push({ fn: "label", key, lang, out: a.askLabel(key, lang as never) });
  for (const key of Object.keys(a.ASK_LINES) as Array<keyof typeof a.ASK_LINES>) cases.push({ fn: "say", key, lang, out: a.askLine(key, lang as never) });
}
const actions: a.AskAction[] = [
  { route: "quick-run", requestId: "r1" },
  { route: "quick-cancel", requestId: "r1" },
  { route: "quick-approve", convId: "c1", requestId: "q1", decision: "allow" },
  { route: "quick-approve", convId: "c1", requestId: "q1", decision: "deny" },
  { route: "quick-answer", convId: "c1", questionId: "n1", text: "כן / yes" },
  { route: "quick-stop", taskId: "t1" },
];
for (const action of actions) cases.push({ fn: "path", action, out: a.askButtonPath(action, "CODE") });

// One run of the code book: codes are random, so the steps name them by the order they were issued in.
let now = 1_000_000;
const book = new a.AskCodes(() => now);
const codes: string[] = [];
const step = (s: Record<string, unknown>, out: unknown) => cases.push({ fn: "book", now, ...s, out: out ?? null });
const issue = (group: string, list: number[], ms?: number, meta?: a.AskMeta) => {
  const got = book.issue(group, list.map((i) => actions[i]!), ms, meta);
  codes.push(...got);
  step({ op: "issue", group, list, ms: ms ?? null, meta: meta ?? null }, got.map((c) => c.length));
};
const take = (code: number, route: a.AskRoute, decision?: string) => step({ op: "take", code, route, decision: decision ?? null }, book.take(codes[code] ?? "nothing", route, decision));
const live = (group: string, min: number) => {
  const got = book.live(group, min);
  step({ op: "live", group, min }, got ? { code: codes.indexOf(got.code), ms: got.ms } : null);
};
const close = (group: string) => step({ op: "close", group }, book.close(group));
issue("g", [2, 3], undefined, { title: "Run it", risk: "high", challenge: "c" });
take(0, "quick-run");
take(0, "quick-approve", "deny");
live("g", 0);
live("g", 16 * 60_000);
take(0, "quick-approve", "allow");
take(1, "quick-approve");
take(0, "quick-approve");
live("g", 0);
close("g");
take(99, "quick-run");
issue("h", [0, 1], 60_000);
issue("h", [0, 1, 5], 3_600_000);
take(2, "quick-run");
take(3, "quick-cancel");
live("h", 1);
now += 15 * 60_000;
take(4, "quick-run");
now += 1;
take(4, "quick-run");
take(2, "quick-run");
issue("i", [4], -5);
take(7, "quick-answer");
now += 1;
take(7, "quick-answer");
issue("j", [5], 100);
now += 100;
live("j", 0);
close("j");
close("j");
close("none");

for (const [message, run] of [[true, "yes"], [false, "yes"], [false, "no"], [false, "Another task is running. ".repeat(12)]] as const) {
  const calls: unknown[] = [];
  const answer = a.inboxRunAnswer(
    {
      answerMessage: async (...args) => (calls.push(["message", ...args]), message),
      answerRun: async (...args) => {
        calls.push(["run", ...args]);
        if (run.length > 3) throw new Error(run);
        return run === "yes" ? { id: 1 } : undefined;
      },
    },
    (why) => calls.push(["failed", why]),
  );
  const out = await answer("r9", run !== "no" ? "allow" : "deny", "phone");
  cases.push({ fn: "inbox", message, run, out, calls });
}
writeGolden("ask-note", cases);
