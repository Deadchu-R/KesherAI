import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { consoleLevel, parseConsole } from "./game-console.js";

/**
 * Golden fixture of `parseConsole` and `consoleLevel` for the Rust port (apps/kesherd/crates/kesher-games/tests/console_log.rs).
 * The test compares what the TypeScript makes now with the fixture file; `KESHER_WRITE_GOLDEN=1` rewrites the file.
 */
const FILE = join(dirname(fileURLToPath(import.meta.url)), "../../../apps/kesherd/crates/kesher-core/tests/fixtures/console_log.jsonl");

const cases: unknown[] = [];
const parse = (raw: string, level: string, count: number) => cases.push({ fn: "parse", in: { raw, level, count }, out: parseConsole(raw, level as "info", count) });
const level = (v: unknown) => cases.push({ fn: "level", in: { v }, out: consoleLevel(v) });

const plain = ["Starting", "", "  WARNING: low memory  ", "res://a.gd:1 - Parse Error: bad", "Unreal: Error: x\r", "not an errorless line", "the_error_", "Fatal.", "SCRIPT ERROR: y", "ok warning!", "   "].join("\n");
for (const l of ["info", "warn", "error"]) parse(plain, l, 50);
parse(plain, "info", 2);
parse(plain, "info", 0);
parse(plain, "info", -3);
parse(plain, "info", 2.5);
parse(plain, "info", 9999);
parse("", "info", 5);
parse("  \n \r\n", "info", 5);
parse("42", "info", 5);
parse('"just a string"', "info", 5);
parse("null", "info", 5);
parse("﻿  bom line ﻿", "info", 5);
const arr = [
  "plain string", "  ", "an Error string", { message: "m1", level: "Error" }, { text: " t1 ", type: "warning" }, { condition: "c1", severity: "Log" },
  { message: null, text: "falls through", level: null, type: "Assert" }, { message: "", text: "no" }, { level: "error" }, { message: 5, level: 3 }, { message: ["a", null, 2], level: "x" },
  { message: { a: 1 }, level: "Fatal" }, { message: true, level: "" }, 7, null, ["x"], { message: "e", level: "FAILED" }, { message: "w", level: "Warn" }, { message: 1e21 }, { message: 0.5 },
];
parse(JSON.stringify(arr), "info", 100);
parse(JSON.stringify(arr), "warn", 100);
parse(JSON.stringify(arr), "error", 4);
for (const key of ["entries", "logs", "lines", "messages"]) parse(JSON.stringify({ [key]: ["a", { message: "b", level: "error" }] }), "info", 10);
parse(JSON.stringify({ other: ["a"] }), "info", 10);
parse(JSON.stringify({ entries: "no", logs: ["from logs"] }), "info", 10);
parse('{"entries":["first"],"entries":["last"]}', "info", 10);
parse('[{"message":"a","message":"b"}]', "info", 10);
parse("x".repeat(601), "info", 1);
parse("y".repeat(600), "info", 1);
parse(JSON.stringify([{ message: "😀".repeat(299), level: "warn" }, `${"z".repeat(700)} error`]), "info", 5);
parse("é".repeat(300) + " Ünïcode error", "info", 5);
parse("[not json\nsecond", "info", 5);
for (const v of ["error", "warn", "info", "Error", "", null, undefined, 3, ["error"]]) level(v);

test("the console fixture matches the TypeScript", () => {
  const text = cases.map((c) => `${JSON.stringify(c)}\n`).join("");
  if (process.env.KESHER_WRITE_GOLDEN || !existsSync(FILE)) writeFileSync(FILE, text);
  assert.equal(readFileSync(FILE, "utf8"), text);
});
