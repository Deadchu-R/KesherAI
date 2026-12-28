/** Golden cases for watch_card.rs (DH5.2): watch-card.ts. Made-up data only. */
import type { PhoneMessage } from "../../../packages/core/src/phone-push.js";
import { cardReplacesBridge, isWatchAnswerPath, WATCH_PATHS, watchCardOf } from "../../../packages/core/src/watch-card.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });
add("paths", null, Object.entries(WATCH_PATHS));

const code = "Ab0_-".repeat(6) + "zz";
const paths = [
  `api/quick-approve/${code}?d=allow`, `/api/quick-approve/${code}?d=deny`, `api/quick-approve/${code}?d=maybe`, `api/quick-approve/${code}`, `//api/quick-run/${code}`,
  `api/quick-run/${code}`, `/api/quick-cancel/${code}`, `api/quick-answer/${code}`, `api/quick-install/${code}`, `api/quick-stop/${code}`, `api/quick-stop/${code}x`, `api/quick-stop/${code.slice(1)}`,
  `api/quick-run/${code}\n`, `api/quick-run/${code}?x=1`, `api/quick-other/${code}`, `API/quick-run/${code}`, `https://example.com/api/quick-run/${code}`, `api/quick-run/${code.slice(1)}א`, "",
];
for (const p of paths) add("answerPath", p, isWatchAnswerPath(p));

const allow = { label: "Approve", path: `api/quick-approve/${code}?d=allow` };
const deny = { label: "Deny", path: `api/quick-approve/${code}?d=deny` };
const stop = { label: "Stop task", path: `api/quick-stop/${code}` };
const base: PhoneMessage = { t: "show", id: "c1", ch: "waiting", title: "Run the tests?", actions: [allow, deny] };
const NOW = 1_700_000_000_000;
const messages: PhoneMessage[] = [
  base,
  { ...base, t: "clear" },
  { ...base, t: "status" },
  { ...base, actions: [] },
  { t: "show", id: "c2", ch: "waiting" },
  { ...base, ch: "done" },
  { ...base, ch: undefined },
  { ...base, ch: "done", actions: [stop] },
  { ...base, ch: "code", actions: [stop, allow] },
  { ...base, risk: "high" },
  { ...base, risk: "high", actions: [{ ...allow, watch: false }, deny] },
  { ...base, actions: [{ ...allow, watch: false }, deny] },
  { ...base, risk: "high", actions: [allow] },
  { ...base, actions: [{ label: "Bad", path: "api/settings" }] },
  { ...base, actions: [{ label: "Bad", path: "api/settings" }, deny] },
  { ...base, actions: [allow, stop, deny, { ...deny, label: "fourth" }] },
  { ...base, actions: [allow, allow, allow, { ...allow, watch: false }] },
  { ...base, actions: [{ label: "א".repeat(30), path: `api/quick-answer/${code}` }, { label: "No thanks, not now, never", path: `api/quick-cancel/${code}` }] },
  { ...base, title: undefined, q: "" },
  { ...base, title: "", q: "Short?" },
  { ...base, title: "t".repeat(90), q: "q".repeat(80) },
  { ...base, title: "😀".repeat(40), q: "😀".repeat(81) },
  { ...base, q: "שאלה ארוכה ".repeat(20), ttl: 120_000 },
  { ...base, ttl: 0 },
  ...["#/c/abc", "#/inbox?x=1&y=%20:z", "#/", `#/${"a".repeat(200)}`, `#/${"a".repeat(201)}`, "#/a b", "/c/abc", "https://example.com", "#/א", ""].map((path) => ({ ...base, path })),
];
for (const m of messages) add("card", { m, now: NOW }, watchCardOf(m, NOW));

for (const has of [true, false]) {
  for (const at of [-1, 0, 1, NOW - 86_400_001, NOW - 86_400_000, NOW - 1, NOW, NOW + 1]) {
    for (const notif of [undefined, true, false]) add("bridge", { has, at, now: NOW, ...(notif === undefined ? {} : { notif }) }, cardReplacesBridge(has, at, NOW, notif));
  }
}
writeGolden("watch-card", cases);
