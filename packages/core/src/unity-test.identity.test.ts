import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { newLines, parseConsole, runUnityTest } from "./unity-test.js";
import type { CliRun } from "./unity-cli.js";
// @ts-expect-error a plain .mjs file
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";

/** What the fake Unity answers; a string is the stdout of a run that worked, "throw" a CLI that could not run. */
type Answer = string | "throw" | { code: number; stdout?: string; stderr?: string };
interface Script {
  project: string | null;
  seconds?: number;
  abort?: boolean;
  stale?: boolean;
  infoBefore?: Answer;
  infoAfter?: Answer;
  error?: Answer;
  tick?: Answer;
  start?: Answer;
  stop?: Answer;
  /** The first screenshot: whether it writes the file, and its exit code. */
  shot1?: { code: number; write: boolean } | "throw";
  shot2?: { code: number; write: boolean } | "throw";
}

const line = (level: string, message: string) => ({ level, message });
const items = (...rows: unknown[]) => JSON.stringify({ data: { items: rows } });

const SCRIPTS: Script[] = [
  { project: null },
  { project: "/p/game", seconds: 1, infoBefore: items(line("Log", "old")), infoAfter: items(line("Log", "old"), line("Warning", "w  1"), line("Error", "boom\nat x")), shot1: { code: 0, write: true } },
  { project: "/p/game", seconds: 1, infoBefore: "[]", infoAfter: "[]", shot1: { code: 1, write: false }, shot2: { code: 0, write: true } },
  { project: "/p/game", seconds: 1, shot1: { code: 0, write: false }, shot2: { code: 0, write: false } },
  { project: "/p/game", seconds: 1, stale: true, shot1: { code: 1, write: false }, shot2: { code: 1, write: false } },
  { project: "/p/game", seconds: 1, abort: true, infoAfter: items(line("Log", "x")), shot1: { code: 0, write: true } },
  { project: "/p/game", seconds: 0.2, abort: true, shot1: { code: 0, write: true } },
  { project: "/p/game", seconds: 999, start: { code: 1, stderr: "a\nb\nc\nd\n" }, error: items(line("Error", "CS1002 ; expected")) },
  { project: "/p/game", seconds: 999, start: { code: 2, stdout: "only out " + "x".repeat(500) }, error: JSON.stringify(Array.from({ length: 25 }, (_, i) => line("Error", `e${i}`))) },
  { project: "/p/game", seconds: 999, start: { code: 3 }, error: "throw" },
  { project: "/p/game", seconds: 999, start: "throw" },
  { project: "/p/game", seconds: 1, tick: "throw", stop: "throw", infoBefore: "throw", infoAfter: { code: 1, stdout: "[]" }, shot1: { code: 0, write: true } },
  { project: "/p/game", seconds: 1, shot1: "throw" },
  { project: "/p/game", seconds: 1, shot1: { code: 1, write: false }, shot2: "throw" },
  { project: "/p/ünity", seconds: 1, infoBefore: items(line("Log", "a"), line("Log", "b")), infoAfter: items(line("Log", "a"), line("Log", "b"), line("Log", "c")), shot1: { code: 0, write: true } },
];

const b64 = (b: Buffer) => b.toString("base64");

async function play(s: Script): Promise<unknown> {
  const dir = mkdtempSync(join(tmpdir(), "kesher-unity-test-"));
  const file = join(dir, "unity-test-run.png");
  if (s.stale) writeFileSync(file, "STALE");
  const calls: Array<{ args: string[]; ms: number }> = [];
  let infoCalls = 0;
  const answer = (a: Answer | undefined, fallback = ""): CliRun => {
    if (a === "throw") throw new Error("boom");
    if (a === undefined) return { code: 0, stdout: fallback, stderr: "" };
    if (typeof a === "string") return { code: 0, stdout: a, stderr: "" };
    return { code: a.code, stdout: a.stdout ?? "", stderr: a.stderr ?? "" };
  };
  const shot = (a: { code: number; write: boolean } | "throw" | undefined): CliRun => {
    if (a === "throw") throw new Error("boom");
    if (a?.write) writeFileSync(file, "PNG");
    return { code: a?.code ?? 0, stdout: "", stderr: "" };
  };
  const unity = {
    activeProject: s.project ?? undefined,
    async cliRaw(args: string[], ms: number): Promise<CliRun> {
      calls.push({ args: args.map((a) => (a === file ? "<file>" : a)), ms });
      if (args[0] === "logs") {
        if (args[args.indexOf("--level") + 1] === "error") return answer(s.error, "[]");
        return answer(infoCalls++ === 0 ? s.infoBefore : s.infoAfter, "[]");
      }
      const name = `${args[1]} ${args[2]}`;
      if (name === "editor set_auto_tick") return answer(s.tick);
      if (name === "editor.playmode start") return answer(s.start);
      if (name === "editor.playmode stop") return answer(s.stop);
      return args.includes("--view") ? shot(s.shot1) : shot(s.shot2);
    },
  };
  const ctl = new AbortController();
  if (s.abort) ctl.abort();
  try {
    const r = await runUnityTest(unity, { seconds: s.seconds, dir, signal: ctl.signal });
    const out: Record<string, unknown> = { played: r.played };
    if (r.reason !== undefined) out.reason = r.reason;
    out.compile = r.compile;
    out.log = r.log;
    if (r.picture) out.picture = b64(r.picture);
    out.seconds = r.seconds;
    return { calls, out };
  } catch (e) {
    return { calls, out: { error: (e as Error).message } };
  } finally {
    rmSync(dir, { recursive: true, force: true });
    assert.equal(existsSync(dir), false);
  }
}

const PARSE: string[] = [
  "",
  "not json",
  "null",
  "7",
  "\"text\"",
  "{}",
  "[]",
  "[1, null, \"x\", [], {}]",
  items(),
  items(line("Log", "hello")),
  JSON.stringify({ items: [{ type: "Warning", text: "careful" }] }),
  JSON.stringify({ data: { items: null }, items: [{ logType: "Exception", condition: "bad" }] }),
  JSON.stringify({ data: { items: "nope" } }),
  JSON.stringify({ data: "x", items: [{ message: "m" }] }),
  JSON.stringify([{ level: "ASSERT", message: "a" }, { level: "warning", message: "  spaced \t out\n\n here  " }, { level: "log", message: "" }, { message: "   " }, {}]),
  JSON.stringify([{ level: 3, message: 4.50 }, { level: true, text: 1e21 }, { level: null, type: "error", message: ["a", null, ["b", 1]] }, { level: ["Error"], message: { a: 1 } }]),
  JSON.stringify([{ message: "x".repeat(450) }, { message: "שלום   עולם" }, { message: " nbsp " }, { message: "a b﻿c" }]),
  JSON.stringify([{ message: "first", text: "second" }, { message: null, text: "second" }, { text: null, condition: "third" }]),
  "{\"data\":{\"items\":[{\"message\":\"a\",\"message\":\"b\"}]}}",
];

const mk = (kind: "log" | "warning" | "error", text: string) => ({ kind, category: "", text });
const NEW: Array<[ReturnType<typeof mk>[], ReturnType<typeof mk>[]]> = [
  [[], []],
  [[], [mk("log", "a")]],
  [[mk("log", "a")], []],
  [[mk("log", "a")], [mk("log", "a"), mk("log", "b")]],
  [[mk("log", "a")], [mk("warning", "a"), mk("log", "b")]],
  [[mk("log", "a"), mk("log", "b")], [mk("log", "b"), mk("log", "c")]],
  [[mk("log", "a"), mk("log", "b")], [mk("log", "a"), mk("log", "b"), mk("log", "a"), mk("log", "b"), mk("log", "c")]],
  [[mk("log", "x")], [mk("log", "y"), mk("log", "z")]],
  [[mk("log", "a\nlog|b")], [mk("log", "a"), mk("log", "b"), mk("log", "q")]],
  [[mk("log", "a")], Array.from({ length: 130 }, (_, i) => mk("log", `n${i}`))],
  [[mk("error", "e")], [mk("error", "e"), ...Array.from({ length: 130 }, (_, i) => mk("log", `n${i}`))]],
  [[{ kind: "log", category: "c1", text: "a" }], [{ kind: "log", category: "c2", text: "a" }, mk("log", "b")]],
];

async function cases(): Promise<unknown[]> {
  const out: unknown[] = [];
  for (const stdout of PARSE) out.push({ fn: "parseConsole", in: { stdout }, out: parseConsole(stdout) });
  for (const [before, after] of NEW) out.push({ fn: "newLines", in: { before, after }, out: newLines(before, after) });
  for (const s of SCRIPTS) out.push({ fn: "runUnityTest", in: s, out: await play(s) });
  return out;
}

test("the Unity test cases are the ones the Rust port reads", async () => {
  const made = await cases();
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("unity_test", made);
  const read = readGolden("unity_test") as unknown[];
  assert.equal(read.length, made.length);
  made.forEach((c, i) => assert.equal(JSON.stringify(read[i]), JSON.stringify(c), `case ${i}`));
});
