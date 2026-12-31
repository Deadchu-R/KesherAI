import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { FIXTURES, readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import * as bg from "./background-commands.js";

test("background command texts match the Rust port fixture", async () => {
  const cases: unknown[] = [];
  const add = (op: string, input: unknown, output: unknown) => cases.push({ op, input, output });
  const limits = {
    OUTPUT_CAP: bg.OUTPUT_CAP,
    RUNNING_PER_CHAT: bg.RUNNING_PER_CHAT,
    RUNNING_TOTAL: bg.RUNNING_TOTAL,
    FINISHED_KEPT: bg.FINISHED_KEPT,
    WAKE_TAIL_LINES: bg.WAKE_TAIL_LINES,
    MEMORY_POLL_MS: bg.MEMORY_POLL_MS,
    LOW_MEMORY_SHARE: bg.LOW_MEMORY_SHARE,
    LOW_MEMORY_FLOOR: bg.LOW_MEMORY_FLOOR,
    LOW_MEMORY_NOTE: bg.LOW_MEMORY_NOTE,
    MAX_TAIL_LINES: bg.MAX_TAIL_LINES,
  };
  add("limits", null, limits);

  const gb = 1024 ** 3;
  for (const [free, total] of [[gb, 16 * gb], [2 * gb, 16 * gb], [3 * gb, 64 * gb], [4 * gb, 64 * gb], [1.5 * gb, 0], [0, "שגוי"]]) {
    add("isLowMemory", { free, total }, bg.isLowMemory(free as number, total as number));
  }
  for (const ms of [134_000, 45_000, 3_900_000, 59_500, 3_599_500, -500, "", "שגוי"]) {
    add("duration", { ms }, bg.duration(ms as number));
  }

  const lines = Array.from({ length: 50 }, (_, i) => `line ${i}`).join("\n") + "\n";
  const longLine = "א".repeat(501);
  const tails = [
    { text: "a\nb\nc\n", n: 2 },
    { text: "ok 1\nERROR x\nok 2\nerror y\n", n: 5, grep: "error" },
    { text: Array.from({ length: 500 }, (_, i) => `l${i}`).join("\n"), n: 9999 },
    { text: "", n: 0 },
    { text: "a\r\nb\rc\n\n", n: 4.9, grep: " \t " },
    { text: "שלום [\nביי\rשָׁלוֹם [\n", n: 2, grep: "[" },
    { text: "a.b\naxb\n", n: 5, grep: "a.b" },
    { text: "ראשון\nשני", n: -0.1 },
    { text: lines, n: "wrong" },
    { text: longLine, n: 1 },
    { text: "א".repeat(498) + "😀!", n: 1 },
  ];
  for (const { text, n, grep } of tails) add("tailLines", { text, n, grep }, bg.tailLines(text, n as number, grep));

  const tmp = fileURLToPath(new URL("../../../.kesher-tmp/", import.meta.url));
  await mkdir(tmp, { recursive: true });
  const dir = await mkdtemp(join(tmp, "background-texts-"));
  try {
    const now = 1_134_000;
    const sent: string[] = [];
    const manager = new bg.BackgroundCommands({ dir, send: async (_chat, text) => void sent.push(text), now: () => now, kill: () => undefined });
    // Seed the records and call the completion paths directly, without starting processes or a memory watcher.
    const seeded = manager as unknown as {
      list_: bg.BackgroundCommand[];
      finished(command: bg.BackgroundCommand, live: { queue: Promise<void> }, code: number | null): Promise<void>;
      stopForMemory(command: bg.BackgroundCommand, free: number): Promise<void>;
    };
    const records = [
      { id: "one", convId: "chat", command: "npm run build", state: "running", startedAt: 1_000_000 },
      { id: "two", convId: "chat", command: "בדיקה ".repeat(40), state: "exited", startedAt: 1_001_000, exit: null },
      { id: "three", convId: "chat", command: "paused", state: "stopped", startedAt: 1_001_000 },
      { id: "four", convId: "chat", command: "old job", state: "ended", startedAt: 999_000 },
      { id: "other", convId: "other", command: "other job", state: "running", startedAt: now },
    ] satisfies Array<Omit<bg.BackgroundCommand, "cwd" | "file">>;
    const logs = { one: "compiling\nwarning: a\nERROR boom\n", two: lines };
    seeded.list_ = records.map((record) => ({ ...record, cwd: dir, file: join(dir, `${record.id}.log`) }));
    for (const [id, text] of Object.entries(logs)) await writeFile(join(dir, `${id}.log`), text);
    const ctx = { signal: new AbortController().signal, recordChange: () => undefined };
    for (const chat of ["chat", "empty", ""]) {
      const list = manager.tools(chat).find((tool) => tool.spec.name === "commands")!;
      add("list", { records, chat, now }, await list.run({}, ctx));
    }
    const output = manager.tools("chat").find((tool) => tool.spec.name === "command_output")!;
    for (const args of [
      { id: "one", grep: "error" }, { id: "one", grep: "[" }, { id: "three" }, { id: "four" },
      { id: ["two"], tail_lines: "2", grep: ["line 1"] }, { id: "two", tail_lines: "0x2" },
      { id: "two", tail_lines: true }, { id: "two", tail_lines: {} }, { id: "two", tail_lines: null },
      { id: "other" }, { id: "nope" }, { id: { wrong: true } }, {},
    ]) {
      const result = await output.run(args, ctx).catch((error: Error) => ({ error: error.message }));
      add("output", { records, chat: "chat", now, args, logs }, result);
    }

    for (const [id, command, exit, text] of [["wake", "npm test", 2, lines], ["empty", "עברית ".repeat(40), null, ""]] as const) {
      const record = { id, convId: "chat", command, state: "running", startedAt: 1_000_000 } as const;
      const live = { ...record, cwd: dir, file: join(dir, `${id}.log`) };
      if (text) await writeFile(live.file, text);
      await seeded.finished(live, { queue: Promise.resolve() }, exit);
      add("wake", { record, exit, now, text }, sent.at(-1));
    }
    const record = { id: "memory", convId: "chat", command: "בדיקת זיכרון".repeat(20), state: "running", startedAt: now } as const;
    const free = 100.5 * 1024 ** 2;
    await seeded.stopForMemory({ ...record, cwd: dir, file: join(dir, "memory.log") }, free);
    add("lowMemoryWake", { record, free }, sent.at(-1));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }

  const name = "background_texts";
  if (process.env.KESHER_GOLDEN_WRITE === "1" && !existsSync(join(FIXTURES, `${name}.jsonl`))) writeGolden(name, cases);
  assert.deepEqual(readGolden(name).map((row) => JSON.stringify(row)), cases.map((row) => JSON.stringify(row)));
});
