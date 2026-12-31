// Writes journal-forget.json from the TypeScript. Run from the repository root (packages built):
// node --experimental-transform-types apps/kesherd/crates/kesher-core/tests/fixtures/journal-forget.gen.mjs
import * as mod from "node:module";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, utimesSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

process.env.TZ = "Asia/Kolkata"; // +330, no summer time
mod.registerHooks({
  resolve(spec, ctx, next) {
    if (spec.startsWith(".") && spec.endsWith(".js") && !existsSync(new URL(spec, ctx.parentURL))) return next(spec.replace(/js$/, "ts"), ctx);
    return next(spec, ctx);
  },
});
const { Journal } = await import("../../../../../../packages/core/src/journal.ts");

const NOW = Date.UTC(2026, 11, 31, 10, 0, 0);
Date.now = () => NOW;
const m = (n) => NOW - n * 60_000;
const id = (c) => `${c.repeat(8)}-1111-2222-3333-444444444444`;
const caps = [
  JSON.stringify({ t: m(50), app: "a", title: "old", frame: "100000.jpg" }),
  "not json",
  JSON.stringify({ t: m(10), app: "b", title: "חדש", frame: "100001.jpg" }),
  JSON.stringify({ app: "no time", frame: "100002.jpg" }),
  `{"t":${m(1)}.0,"app":"c","frame":"100003.jpg"}`,
  JSON.stringify({ t: m(0), app: "d", title: "", idle: true }),
].join("\n");
const meeting = (c, rec) => JSON.stringify({ id: id(c), title: c, t0: 1, segments: [], ...(rec ? { recording: { seconds: 1 } } : {}) });

// path -> [content, age in days of the file's time]
const seed = {
  "entities.json": JSON.stringify([{ id: "1", name: "א", days: ["2026-12-31", "2026-12-20"] }, { id: "2", days: ["2026-12-20"] }, { id: "3", days: [] }, { id: "4", days: ["2026-09-01"] }]),
  "2026-12-31/captures.jsonl": `${caps}\n`,
  "2026-12-31/frames/100000.jpg": "x",
  "2026-12-31/frames/100001.jpg": "x",
  "2026-12-31/frames/100002.jpg": "x",
  "2026-12-31/frames/100003.jpg": "x",
  "2026-12-20/captures.jsonl": "",
  "2026-12-20/frames/1.jpg": "x",
  "2026-12-24/frames/1.jpg": "x",
  "2026-12-23/frames/1.jpg": "x",
  "2026-10-02/captures.jsonl": "",
  "2026-10-01/captures.jsonl": "",
  "2026-13-01/frames/1.jpg": "x",
  "2026-09-31/frames/1.jpg": "x",
  "notaday/frames/1.jpg": "x",
  [`2026-12-31/meetings/${id("a")}.json`]: meeting("a", true),
  [`2026-12-31/meetings/${id("b")}.json`]: meeting("b", true),
  [`2026-12-20/meetings/${id("c")}.json`]: meeting("c", false),
  [`recordings/${id("a")}/recording.wav`]: "w",
  [`recordings/${id("b")}/recording.wav`]: "w",
  [`recordings/${id("c")}/recording.wav`]: "w",
};
const ages = { [`recordings/${id("a")}/recording.wav`]: 40, [`recordings/${id("b")}/recording.wav`]: 3, [`recordings/${id("c")}/recording.wav`]: 31 };

const dir = mkdtempSync(join(tmpdir(), "jf-"));
for (const [path, text] of Object.entries(seed)) {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), text);
  const at = new Date(NOW - (ages[path] ?? 0) * 86_400_000);
  utimesSync(join(dir, path), at, at);
}
const list = (folder = "") => {
  const out = {};
  for (const name of readdirSync(join(dir, folder)).sort()) {
    const path = folder ? `${folder}/${name}` : name;
    if (statSync(join(dir, path)).isDirectory()) Object.assign(out, list(path));
    else out[path] = readFileSync(join(dir, path), "utf8");
  }
  return out;
};

const j = new Journal(dir, () => undefined);
j.entities = JSON.parse(seed["entities.json"]); // not load(): it runs its own cleanup
j.settings.keepTextDays = 90;
j.settings.keepFramesDays = 7;
const steps = [
  ["recent", 0.5],
  ["recent", 15],
  ["recent", 15],
  ["day", "../x"],
  ["day", "notaday"],
  ["cleanup"],
  ["day", "2026-12-20"],
  ["day", "2026-01-01"],
  ["recent", 1000],
];
const out = [];
for (const [f, arg] of steps) {
  let result = null;
  if (f === "recent") result = await j.forgetRecent(arg);
  else if (f === "day") await j.forgetDay(arg);
  else await j.cleanup(NOW);
  out.push({ f, arg: arg ?? null, result, files: list() });
}
rmSync(dir, { recursive: true, force: true });
writeFileSync(new URL("./journal-forget.json", import.meta.url), `${JSON.stringify({ now: NOW, seed, ages, steps: out })}\n`);
console.log(out.length, Object.keys(out.at(-1).files).length);
process.exit(0);
