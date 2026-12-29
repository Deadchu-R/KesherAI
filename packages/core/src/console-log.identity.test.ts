import { test } from "node:test";
import assert from "node:assert/strict";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { consoleLevel, parseConsole } from "./game-console.js";

test("game console matches the golden cases", () => {
  const unity = JSON.stringify({ entries: [{ type: "Log", message: "hi" }, { type: "Warning", message: "slow" }, { type: "Exception", message: "boom" }] });
  const godot = "hello\n\nWARNING: odd\nSCRIPT ERROR: Parse Error: x\nlast";
  const parseInputs: Parameters<typeof parseConsole>[] = [
    [unity, "info", 10],
    [unity, "warn", 10],
    [unity, "error", 10],
    [godot, "info", 10],
    [godot, "info", 2],
    ["LogTemp: Warning: low memory\r\nLogTemp: Error: failed\r\nLogTemp: done\r\n", "warn", 10],
    ["x".repeat(5000), "info", 1],
    ["א".repeat(598) + "😀סוף", "info", 1],
    ["א".repeat(597) + "😀סוף", "info", 1],
    ["a\nb", "info", 0],
    ["a\nb\nc", "info", 1.5],
    [Array.from({ length: 501 }, (_, i) => String(i)).join("\n"), "info", 900],
    ["", "info", 10],
    [" \t\r\n\uFEFF", "info", 10],
    ["  שלום warning_ warning2 warnings\n שגיאה: error! \n warning: אזהרה ", "info", 10],
    [JSON.stringify(["", "  WARNING: שלום  ", null, 42, false, [], { message: null, text: 0, level: false }, { condition: [null, "test", {}], severity: "assert" }, { text: "error", type: "Log" }, { text: "suppressed", message: "" }]), "info", 10],
    [JSON.stringify({ entries: false, logs: [{ text: "log", level: "warn fatal" }], lines: ["ignored"] }), "info", 10],
    [JSON.stringify({ lines: ["line"] }), "info", 10],
    [JSON.stringify({ messages: ["message"] }), "info", 10],
    [JSON.stringify({ entries: [], logs: ["ignored"] }), "info", 10],
    ['[{"message":"first","message":-0},{"message":1e400},{"message":1e-6},{"message":1e21}]', "info", 10],
    ["erroré\nſcript\nerror_code\nwarnİng\nexception\nwarning followed by failed", "info", 10],
    ['{"entries": false}', "info", 10],
    ['{"entries":', "info", 10],
  ];
  const cases = [
    ...parseInputs.map((input) => ({ function: "parseConsole", input, output: parseConsole(...input) })),
    ...["nope", "error", "warn", "info", "Warning", "אזהרה", null, 42, false, [], {}].map((input) => ({ function: "consoleLevel", input, output: consoleLevel(input) })),
  ];

  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("console_log", cases);
  assert.deepEqual(readGolden("console_log").map((row) => JSON.stringify(row)), cases.map((row) => JSON.stringify(row)));
});
