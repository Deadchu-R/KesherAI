import assert from "node:assert/strict";
import { test } from "node:test";
import { INBOX_DEFAULTS } from "./task-inbox.js";
import { FEED, itemAfter, itemKey, kesherdRows, pathsOutside, readyTasks, SPLIT_ID } from "./work-feeder.js";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";

const NAMES = ["[M] K38: chat queue", "K-G5: the header", "  [S] ABC-D1234 x", "Add a loader", "[L] K1a: x", "K12345: x", "abcd1: x", "K7", "[M]K8: כותרת", "\uFEFF K9: x", "", "[X] K1: y", "K3_: z", "K-12-x"];
const AFTER = ["x. ~3 h, GhostCLI. After: K30, K-G5, K-G7. One at a time.", "After:K1", "after: K1.", "XAfter: K1", "After: the K2 and K3x, aK4\nK5.", "אחרי. After: K-A2 וגם K3", "After: .", ""];
const MD = [
  "",
  "| K1 | Server | shared reader (built) | S | 2 | GhostCLI | - |\r\n| K2 | x (part built) | M |\n| K3 | 0 | c | n |\n| K4 | 2.5 | c | D4 here |\n| K5 | 6 | c | TLS |\n| K6 | 6 | stays in the app |\n| K7 | 6 | stay |\n| K8 | 6 | D55 |",
  "| K9 | short |\n| K9 | the longer row of the same key |\n| K9 | tiny |\n|K-G1| (Built in 0.6) |\n| not a row |\n  | K10 | indented |",
];
const READY = [
  "# Ready\n```\n### RT-99: An example in the head\nx\n```\n## Tasks\n\n### RT-1: Tests for the week view\nSize S · Who ANY · Paths apps/web/**, docs/x.md\nCheck: pnpm -s typecheck\nAdd tests for the week view.\n\n### RT-2: The delete dialog\nSize M · Who CLAUDE\nBuild it.\n\n### RT-3: Old one\nDONE in 0.6.688\n",
  "no tasks here\n### RT-1: nothing\nx",
  "## Tasks\n### RT-7 — בדיקות לדף\r\nSize L · who claude · Paths  src/** , , docs/y.md · Check none\r\nCheck: `pnpm -s test` && `pnpm -s lint`\r\nגוף\r\n### RT-8: tiny\n\n### RT-123456: too long\nbody\n### RT-9: abc\nbody\n## Done\n### RT-10: after another heading\nbody",
  "## Tasks\n### RT-4:: - Two marks in the head\nSizes M\nbody\n### RT-5: A title  \nSize X\nDONEE not done\n### rt-6: lower\nbody",
];
const TEXTS = [
  "change packages/companion/native/src/main.rs and apps/web/src/a.ts, and/or x/y",
  "`tools/identity/run.mjs` (docs/) .github/workflows/ci.yml, a/apps/x.ts @scripts/x.sh native/y/ integrations/z. services/long.toolongext plugins/p/q",
  "קובץ packages/core/src/ וגם packages/core/src/x.ts.",
  "",
];

test("work_feeder_rest identity fixture matches TypeScript", () => {
  const cases: unknown[] = [{ op: "constants", in: null, out: [FEED.everyMs, FEED.spare, FEED.perPass, FEED.dailyCap, FEED.brake, FEED.splitMs, FEED.idleMs, FEED.first, SPLIT_ID] }];
  for (const n of NAMES) cases.push({ op: "itemKey", in: n, out: itemKey(n) ?? null });
  for (const t of AFTER) cases.push({ op: "itemAfter", in: t, out: itemAfter(t) });
  for (const md of MD) {
    const r = kesherdRows(md);
    cases.push({ op: "kesherdRows", in: md, out: [[...r.built].sort(), [...r.blocked].sort(), [...r.row].sort(([a], [b]) => (a < b ? -1 : 1))] });
  }
  for (const md of READY) cases.push({ op: "readyTasks", in: md, out: readyTasks(md) });
  for (const text of TEXTS) for (const allowed of [INBOX_DEFAULTS.allowedPaths, ["apps/**", "docs/**"], []]) cases.push({ op: "pathsOutside", in: [text, allowed], out: pathsOutside(text, allowed) });
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("work_feeder_rest", cases);
  assert.deepEqual(readGolden("work_feeder_rest").map((c) => JSON.stringify(c)), cases.map((c) => JSON.stringify(c)));
});
