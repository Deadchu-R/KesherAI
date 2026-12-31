// Writes journal-meetings.json from the TypeScript. Run from the repository root (packages built):
// node --experimental-transform-types apps/kesherd/crates/kesher-core/tests/fixtures/journal-meetings.gen.mjs
import * as mod from "node:module";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

mod.registerHooks({
  resolve(spec, ctx, next) {
    if (spec.startsWith(".") && spec.endsWith(".js") && !existsSync(new URL(spec, ctx.parentURL))) return next(spec.replace(/js$/, "ts"), ctx);
    return next(spec, ctx);
  },
});
const { Journal } = await import("../../../../../../packages/core/src/journal.ts");

const dir = mkdtempSync(join(tmpdir(), "jm-"));
const NOW = 1_767_139_200_000;
Date.now = () => NOW;
const j = new Journal(dir, () => undefined);
const day = "2026-12-31";
const a = "aaaaaaaa-1111-2222-3333-444444444444";
const b = "bbbbbbbb-1111-2222-3333-444444444444";
const seed = [
  [a, JSON.stringify({ id: a, title: "שיחה 🎈", t0: 200, segments: [], extra: { n: [], o: {}, f: 1.5 } })],
  [b, `{"id":"${b}","title":"b","t0":100.0,"segments":[{"t":5,"text":"x","who":"others","parts":[1]}],"recording":{"seconds":2}}`],
  ["cccccccc-1111-2222-3333-444444444444", "not json"],
];
mkdirSync(join(dir, day, "meetings"), { recursive: true });
for (const [id, text] of seed) writeFileSync(join(dir, day, "meetings", `${id}.json`), text);

const steps = [
  ["add", day, a, 30, "  second \n", "me", [{ start: 0, end: 1, text: "s" }]],
  ["add", day, a, 10, "first", "others", []],
  ["add", day, a, null, "no time", null, null],
  ["add", day, a, 20, " \u0085 ", "", null],
  ["add", day, a, 20, "   ", null, null],
  ["add", day, a, 40, "x".repeat(7998) + "🎈🎈", null, null],
  ["add", day, "dddddddd-1111-2222-3333-444444444444", 1, "x", null, null],
  ["add", "../x", a, 1, "x", null, null],
  ["add", day, "../../evil", 1, "x", null, null],
  ["add", day, a.toUpperCase(), 1, "x", null, null],
  ["rec", day, a, { seconds: 3, bytes: 9 }],
  ["rec", day, b, { seconds: 4 }],
  ["rec", day, b, null],
  ["rec", day, a + "0", null],
  ["replace", day, a, [{ t: 25, text: "n", who: "others", speaker: 2, parts: [1] }, { t: 1, text: "m", who: "others" }]],
  ["replace", day, b, []],
  ["read", day, a],
  ["read", day, "cccccccc-1111-2222-3333-444444444444"],
  ["read", "2026-1-1", a],
  ["list", day],
  ["list", "2026-12-30"],
  ["list", "x"],
  ["delete", day, b],
  ["delete", day, b],
  ["delete", day, "nope"],
];
const calls = {
  add: async (d, id, t, text, who, parts) => j.addSegment(d, id, t ?? NaN, text, who ?? undefined, parts ?? undefined),
  rec: async (d, id, rec) => j.setRecording(d, id, rec ?? undefined),
  replace: async (d, id, others) => j.replaceOthers(d, id, structuredClone(others)),
  read: (d, id) => j.meeting(d, id),
  list: (d) => j.meetings(d),
  delete: (d, id) => j.deleteMeeting(d, id),
};
const out = [];
for (const [f, ...args] of steps) {
  let result = null;
  let error = null;
  try {
    result = (await calls[f](...structuredClone(args))) ?? null;
  } catch (e) {
    error = e.message;
  }
  const files = {};
  for (const name of readdirSync(join(dir, day, "meetings")).sort()) files[name] = readFileSync(join(dir, day, "meetings", name), "utf8");
  out.push({ f, args, result, error, files });
}
rmSync(dir, { recursive: true, force: true });
writeFileSync(new URL("./journal-meetings.json", import.meta.url), `${JSON.stringify({ now: NOW, seed, steps: out })}\n`);
console.log(out.length);
process.exit(0);
