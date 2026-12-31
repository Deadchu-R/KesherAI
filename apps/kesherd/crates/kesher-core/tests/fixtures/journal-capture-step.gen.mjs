/* global process, structuredClone */
// Writes journal-capture-step.json from the TypeScript (the lines of `captureOnce` themselves). Run from the root:
// node apps/kesherd/crates/kesher-core/tests/fixtures/journal-capture-step.gen.mjs
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import * as mod from "node:module";

// Cut out of the sources: importing them would pull in most of the app.
const source = (file) => readFileSync(`packages/core/src/${file}`, "utf8");
const part = (file, re) => source(file).match(re)[0].replace(/^export /, "");
const rules = [
  part("computer.ts", /^const SENSITIVE =[\s\S]*?;$/m),
  part("computer.ts", /^export function isSensitiveWindow[\s\S]*?^}/m),
  part("journal-parse.ts", /^const ALWAYS_EXCLUDED.*$/m),
  part("journal-parse.ts", /^const PRIVATE_WINDOW.*$/m),
  part("journal-parse.ts", /^export function skipReason[\s\S]*?^}/m),
].join("\n");
const skipReason = new Function(`${mod.stripTypeScriptTypes(rules)}; return skipReason;`)();

const src = readFileSync("packages/core/src/journal.ts", "utf8");
const from = src.indexOf("    // A second check in Node");
const to = src.indexOf("    await appendFile(join(folder, \"captures.jsonl\")", from);
const names = src.match(/ {4}let name = `\$\{stamp\}\.jpg`;\n.*\n/)[0];
if (from < 0 || to < 0) throw new Error("captureOnce changed");
const AsyncFunction = (async () => {}).constructor;
const body = mod.stripTypeScriptTypes(`async function f() {\n${src.slice(from, to)}return line;\n}`).replace(/^async function f\(\) \{|\}$/g, "");
const run = new AsyncFunction("cap", "name", "skipReason", "rm", "framePath", body);
const naming = new Function("stamp", "taken", `${names}return name;`);

const cases = [];
const add = async (cap, last, exclude = ["Secret.exe", " bank "]) => {
  const self = { settings: { excludeApps: exclude }, lastHash: last, state: { ocr: false } };
  let removed = false;
  const line = await run.call(self, structuredClone(cap), "101010.jpg", skipReason, async () => { removed = true; }, "frame");
  cases.push({ cap, last, exclude, out: { line, removeFrame: removed, lastHash: self.lastHash, last: self.state.last, readText: self.state.ocr } });
};
const base = { t: 5, app: "code.exe", title: "main.ts", frame: "grab.jpg", hash: "h1" };
await add(base, "");
await add(base, "h1");
await add({ ...base, hash: "" }, "");
await add({ t: 5, app: "code", title: "x", frame: "g.jpg" }, "h0");
await add({ t: 5, app: "code", title: "x", text: "" }, "h0");
await add({ ...base, text: "א".repeat(5998) + "🎈🎈", idle: true }, "");
await add({ ...base, idle: false, text: "seen" }, "h0");
await add({ ...base, skipped: "locked", text: "gone", idle: true }, "h0");
await add({ ...base, app: "secret" }, "h0");
await add({ ...base, app: "Bank.EXE" }, "h0");
await add({ ...base, app: "KeePass.exe" }, "h0");
await add({ ...base, title: "New InPrivate window" }, "h0");

const frames = [[], ["101010.jpg"], ["101010.jpg", "101010-2.jpg", "101010-4.jpg"]].map((taken) => ({ taken, name: naming("101010", new Set(taken)) }));
const out = "apps/kesherd/crates/kesher-core/tests/fixtures/journal-capture-step.json";
if (existsSync(out) && !process.argv.includes("--write")) throw new Error(`${out} exists; pass --write to record again`);
writeFileSync(out, `${JSON.stringify({ cases, frames })}\n`);
