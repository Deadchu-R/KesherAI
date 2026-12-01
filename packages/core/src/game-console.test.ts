import { test } from "node:test";
import assert from "node:assert/strict";
import { consoleLevel, parseConsole } from "./game-console.js";

test("JSON entries keep their level and the filter keeps warn and above", () => {
  const raw = JSON.stringify({ entries: [{ type: "Log", message: "hi" }, { type: "Warning", message: "slow" }, { type: "Exception", message: "boom" }] });
  assert.deepEqual(parseConsole(raw, "info", 10).map((l) => l.level), ["info", "warn", "error"]);
  assert.deepEqual(parseConsole(raw, "warn", 10).map((l) => l.text), ["slow", "boom"]);
  assert.deepEqual(parseConsole(raw, "error", 10).map((l) => l.text), ["boom"]);
});

test("plain text lines are classified from the line, blanks dropped, newest kept", () => {
  const raw = "hello\n\nWARNING: odd\nSCRIPT ERROR: Parse Error: x\nlast";
  const all = parseConsole(raw, "info", 10);
  assert.deepEqual(all.map((l) => l.level), ["info", "warn", "error", "info"]);
  assert.deepEqual(parseConsole(raw, "info", 2).map((l) => l.text), ["SCRIPT ERROR: Parse Error: x", "last"]);
});

test("long lines are cut and a bad count is clamped", () => {
  assert.ok(parseConsole("x".repeat(5000), "info", 1)[0]!.text.length <= 601);
  assert.equal(parseConsole("a\nb", "info", 0).length, 1);
  assert.equal(consoleLevel("nope"), "info");
  assert.equal(consoleLevel("error"), "error");
});
