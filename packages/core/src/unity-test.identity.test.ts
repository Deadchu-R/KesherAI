import assert from "node:assert/strict";
import fs from "node:fs";
import files from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { test, type TestContext } from "node:test";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { newLines, parseConsole, runUnityTest } from "./unity-test.js";

const row = (message: string, level = "Log") => ({ message, level });
const lines = (...rows: ReturnType<typeof row>[]) => JSON.stringify({ data: { items: rows } });
const reply = (stdout = "", code = 0, stderr = "") => ({ code, stdout, stderr });
const reject = (error: string) => ({ error });

type Scenario = {
  project: string | null;
  seconds?: number;
  abortAt?: number;
  fs?: { exists?: boolean; picture?: string; mkdirError?: string; removeError?: string };
  replies: (ReturnType<typeof reply> | ReturnType<typeof reject>)[];
};

const dir = "capture-dir";
const pathText = (path: unknown) => String(path).replaceAll("\\", "/");

async function runCase(context: TestContext, input: Scenario) {
  const calls: unknown[][] = [];
  const signal = new AbortController();
  let elapsed = 0;
  if (input.abortAt === 0) signal.abort();
  const timer = globalThis.setTimeout;
  const date = context.mock.method(Date, "now", () => 10_000 + elapsed);
  const sleep = context.mock.method(globalThis, "setTimeout", (callback: () => void, ms = 0) => {
    calls.push(["sleep", ms]);
    elapsed += ms;
    if (input.abortAt !== undefined && elapsed >= input.abortAt) signal.abort();
    return timer(callback, 0);
  });
  const mkdir = context.mock.method(files, "mkdir", async (path: unknown, opts: unknown) => {
    calls.push(["mkdir", pathText(path), opts]);
    if (input.fs?.mkdirError) throw new Error(input.fs.mkdirError);
  });
  const remove = context.mock.method(files, "rm", async (path: unknown, opts: unknown) => {
    calls.push(["remove", pathText(path), opts]);
    if (input.fs?.removeError) throw new Error(input.fs.removeError);
  });
  const exists = context.mock.method(fs, "existsSync", (path: unknown) => {
    calls.push(["exists", pathText(path)]);
    return input.fs?.exists ?? true;
  });
  const read = context.mock.method(files, "readFile", async (path: unknown) => {
    calls.push(["read", pathText(path)]);
    if (input.fs?.picture === undefined) throw new Error("Missing picture");
    return Buffer.from(input.fs.picture);
  });
  syncBuiltinESMExports();
  const replies = input.replies.values();
  const unity: Parameters<typeof runUnityTest>[0] = {
    activeProject: input.project ?? "",
    cliRaw: async (args, timeout) => {
      calls.push(["cli", args.map((arg) => arg.startsWith(dir) ? pathText(arg) : arg), timeout]);
      const next = replies.next();
      assert.ok(!next.done, "unexpected Unity command");
      if ("error" in next.value) throw new Error(next.value.error);
      return next.value;
    },
  };
  try {
    const result = await runUnityTest(unity, { dir, seconds: input.seconds, signal: signal.signal })
      .catch((error: unknown) => ({ error: error instanceof Error ? error.message : String(error) }));
    assert.equal(replies.next().done, true, "unused Unity replies");
    return { result, calls };
  } finally {
    for (const fake of [date, sleep, mkdir, remove, exists, read]) fake.mock.restore();
    syncBuiltinESMExports();
  }
}

test("Unity test identity", async (context) => {
  const before = lines(row("old 1"), row("old 2", "Warning"));
  const after = lines(row("old 1"), row("old 2", "Warning"), row("Hello"), row("NullReferenceException", "Exception"));
  const inputs = [
    before, after, "", "not json", "null", "42", "[]", JSON.stringify({ data: { items: 42 }, items: [row("ignored")] }),
    JSON.stringify({ data: { items: null }, items: [{ type: "WARN", condition: "\uFEFF  שלום\t עולם\u00a0" }] }),
    JSON.stringify([null, 23, "ignore", { message: false, level: "WARN ASSERT" },
      { text: [17, null, ["א", true]], logType: "exception" },
      { condition: { value: 1 }, type: false }, { message: "", text: "ignored" },
      { message: "a\u0085b\u2028c", level: "LOG" }, row("א\uFEFFב"), row("א".repeat(398) + "🌱א")]),
  ];
  const cases: { op: string; in: unknown; out: unknown }[] = inputs.map((stdout) => ({
    op: "parseConsole", in: stdout, out: parseConsole(stdout),
  }));

  const old = parseConsole(before);
  const current = parseConsole(after);
  const extra = { kind: "log", category: "different", text: "שלום" };
  const pairs = [
    { before: old, after: current },
    { before: [], after: [] },
    { before: old, after: [] },
    { before: [], after: Array.from({ length: 121 }, (_, n) => ({ ...extra, text: String(n) })) },
    { before: [extra], after: current },
    { before: [extra], after: [current[0]!, { ...extra, category: "" }, ...current, extra] },
    { before: old, after: [old[1]!, extra, ...old, ...old, extra] },
  ];
  for (const input of pairs) {
    cases.push({ op: "newLines", in: input, out: newLines(input.before, input.after) });
  }

  const successReplies = [reply(lines(row("old"))), reply(), reply(), reply(), reply(), reply(lines(row("old"), row("Started")))];
  const startReplies = [reply(), reply(), reply()];
  const runs: Scenario[] = [
    { project: "/p", seconds: 1, replies: successReplies, fs: { picture: "png" } },
    { project: "/p", seconds: 1, replies: [reply("[]"), reply(), reply("", 1, "Compile errors"), reply("[]")] },
    { project: "/p", replies: [reject("Logs unavailable"), reject("Auto-tick unavailable"),
      reply("discarded\n  ישן\r\nחדש\nשגיאה  ", 2),
      reply(lines(...Array.from({ length: 22 }, (_, i) => row(`שגיאה ${i}`, "Error"))))] },
    { project: "", replies: [] },
    { project: null, replies: [] },
    { project: "/p", replies: [reply(), reply(), reject("Start rejected")] },
    { project: "/p", abortAt: 0, replies: [...startReplies, reply(), reply(), reject("Stop rejected"), reply("bad")],
      fs: { exists: false, picture: "" } },
    { project: "/p", seconds: 1.5, abortAt: 1_500,
      replies: [...startReplies, reply("", 3), reply("", 4), reply(), reply("", 1)] },
    { project: "/p", abortAt: 0, replies: [...startReplies, reject("Shot rejected"), reply()] },
    { project: "/p", abortAt: 0, replies: [...startReplies, reply(), reject("Fallback rejected"), reply()], fs: { exists: false } },
    { project: "/p", abortAt: 0, replies: [...startReplies, reply()], fs: { mkdirError: "Cannot make folder" } },
    { project: "/p", abortAt: 0, replies: [...startReplies, reply()], fs: { removeError: "Cannot remove picture" } },
    { project: "/p", seconds: -2, replies: successReplies },
    { project: "/p", seconds: 99, replies: successReplies },
    { project: "/p", replies: successReplies },
    { project: "/p", replies: [reply(), reply(), reply("א".repeat(401), 1), reject("Errors unavailable")] },
  ];
  for (const input of runs) {
    cases.push({ op: "runUnityTest", in: input, out: await runCase(context, input) });
  }
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("unity_test", cases);
  assert.equal(JSON.stringify(readGolden("unity_test")), JSON.stringify(cases));
});
