// Writes journal-capture.json from the TypeScript. Run from the repository root (packages built):
// node --experimental-transform-types apps/kesherd/crates/kesher-core/tests/fixtures/journal-capture.gen.mjs
import * as mod from "node:module";
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.TZ = "Asia/Kolkata"; // +330, no summer time
mod.registerHooks({
  resolve(spec, ctx, next) {
    if (spec.startsWith(".") && spec.endsWith(".js") && !existsSync(new URL(spec, ctx.parentURL))) return next(spec.replace(/js$/, "ts"), ctx);
    return next(spec, ctx);
  },
});
const { Journal } = await import("../../../../../../packages/core/src/journal.ts");

const dir = mkdtempSync(join(tmpdir(), "jc-"));
let now = 0;
let delay = null;
let grab;
let summarized = null;
Date.now = () => now;
globalThis.setTimeout = (_f, ms) => ((delay = ms), { unref() {} });
const j = new Journal(dir, () => undefined, async (frame) => {
  if (typeof grab === "string") throw new Error(grab);
  writeFileSync(frame, "x");
  return structuredClone(grab);
});
j.summarize = async (day) => void (summarized = day);

const base = { enabled: true, intervalSec: 30, excludeApps: ["secretapp"] };
const T = Date.UTC(2026, 11, 31, 18, 29, 50); // local 23:59:50
const shot = (extra) => ({ t: now, app: "code.exe", title: "main.rs", ...extra });
const steps = [
  [0, base, () => shot({ frame: "", hash: "a", text: "hello" })],
  [0, base, () => shot({ frame: "", hash: "a" })],
  [0, base, () => shot({ frame: "", hash: "b", text: "y".repeat(6100) })],
  [1000, base, () => "no screen"],
  [1000, base, () => shot({ title: "x - InPrivate", frame: "", hash: "c", text: "t" })],
  [1000, base, () => ({ t: now, app: "secretapp.exe", title: "s", frame: "", hash: "d" })],
  [1000, base, () => ({ t: now, app: "", title: "", idle: true })],
  [1000, base, () => ({ t: now, app: "a", title: "", skipped: "rule" })],
  [20_000, base, () => shot({ frame: "", hash: "e" })],
  [1000, { ...base, pausedUntil: T + 10_000_000 }, () => shot({})],
  [1000, { ...base, pausedUntil: 5 }, () => shot({})],
  [1000, { ...base, enabled: false }, () => shot({})],
  [16 * 60_000, { ...base, enabled: false }, () => shot({})],
  [1000, { ...base, intervalSec: 5 }, () => shot({ frame: "", hash: "" })],
  [0, base, () => shot({ frame: "", hash: "" })],
];
const out = [];
let t = T;
for (const [advance, settings, make] of steps) {
  now = t += advance;
  j.settings = settings;
  grab = make();
  delay = null;
  summarized = null;
  await j.tick();
  const files = {};
  for (const day of readdirSync(dir).sort()) {
    const log = join(dir, day, "captures.jsonl");
    files[day] = { frames: readdirSync(join(dir, day, "frames")).sort(), log: existsSync(log) ? readFileSync(log, "utf8") : "" };
  }
  const s = j.state;
  const state = { running: s.running, lastCapture: s.lastCapture, error: s.error, ocr: !!s.ocr, last: s.last };
  out.push({ now, settings, grab, state, summarized, delay, files });
}
rmSync(dir, { recursive: true, force: true });
writeFileSync(new URL("./journal-capture.json", import.meta.url), `${JSON.stringify(out)}\n`);
console.log(out.length);
process.exit(0);
