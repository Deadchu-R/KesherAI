import assert from "node:assert/strict";
import { test } from "node:test";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import type { UnityCli } from "./unity-cli.js";
import { COLLAPSE_GROUP, compileErrors, MAX_COMPILE_FIXES, OPEN_GROUP, turnTitle, UNITY_EDIT_TOOLS, unityTurns } from "./unity-turns.js";

type Action =
  | readonly ["begin", string, string]
  | readonly ["edit" | "parallel" | "end", string]
  | readonly ["project", string | null]
  | readonly ["fail", string, string];

type Scenario = {
  actions: readonly Action[];
  replies: readonly (string | number | null)[];
};

async function runTurns({ actions, replies }: Scenario) {
  const transcript: unknown[] = [];
  let project: string | null = "Game";
  let next = 0;
  const cli = {
    get activeProject() { return project; },
    async cliRawReady(args: string[], timeout: number) {
      transcript.push([args, timeout]);
      const reply = replies[next++];
      if (reply === null || reply === undefined) throw new Error("Editor unavailable");
      return typeof reply === "string"
        ? { code: 0, stdout: reply, stderr: "" }
        : { code: reply, stdout: "99", stderr: "" };
    },
  } as unknown as UnityCli;
  const turns = unityTurns(cli);
  transcript.push(turns === unityTurns(cli));
  for (const [action, id, value] of actions) {
    if (action === "project") {
      project = id;
      continue;
    }
    const handle = turns.handle(id);
    switch (action) {
      case "begin": turns.begin(id, value); break;
      case "edit": await handle.beforeEdit(); break;
      case "parallel": await Promise.all([handle.beforeEdit(), turns.handle(id).beforeEdit()]); break;
      case "end": transcript.push(await turns.end(id)); break;
      case "fail": {
        const counts = handle.compileFailures();
        const count = (counts.get(value) ?? 0) + 1;
        counts.set(value, count);
        transcript.push(count);
        break;
      }
    }
  }
  assert.equal(next, replies.length);
  return transcript;
}

test("Unity turns match the Rust golden cases", async () => {
  const titles = [
    "", "  fix\nthe   jump ", "x".repeat(200),
    "Add a door to the level and make it open when the player is near",
    "\uFEFF  לתקן\u2028את\u00A0הדלת  ", "א".repeat(48), "😀".repeat(25),
    `${"x".repeat(20)} ${"ש".repeat(40)}`,
    `${"x".repeat(21)} ${"ש".repeat(40)}`,
  ];
  const diagnostics: [string, string][] = [
    [JSON.stringify({
      success: false,
      errors: [{ code: "COMPILE_FAILED", message: "Compilation failed" }],
      data: {
        errors: [
          { file: "Assets\\Door.cs", line: 12, column: 5, code: "CS1002", message: "; expected" },
          { file: "Assets/Door.cs", line: 12, code: "CS1002", message: "; expected" },
        ],
        warnings: [{ file: "Assets/A.cs", line: 1, message: "unused" }],
      },
    }), ""],
    ["", "Assets/Scripts/Player.cs(7,3): error CS0103: The name 'speed' does not exist\n"],
    [JSON.stringify({ errors: Array.from({ length: 14 }, (_, i) => ({ file: "Assets/A.cs", line: i + 1, message: `bad ${i}` })) }), ""],
    ["", ""],
    ["null\r\n[]\n{\"errors\":[false,null,2,{},[]]}\n", ""],
    [`log\r\n${JSON.stringify({ diagnostics: [
      { filePath: "Assets\\דלת.cs", lineNumber: "0x10", id: "CS1002", text: "  שגיאה\n  בדלת CS1002  " },
      { path: "Assets/A.cs", line: "bad", message: ["שגיאה", null, 4], severity: "info" },
      { file: 42, path: "ignored", code: 10, message: { message: "nested" } },
      { file: "Assets/A.cs", line: 0, message: false },
      { sourceFile: "Assets/A.cs", line: true, message: "😀".repeat(160) },
      { type: "WaRnInG", message: "skip" },
    ] })}\r\n{"errors":[{"message":"later"}]}`, "A.cs(1,2): error CS1: ignored"],
    ["  Assets\\My Scene.cs(001,4): error CS12:   צריך לתקן\r\nAssets/A.cs(5,4): warning CS1: ignore", "B.cs(2,1): error CS13: fix this"],
    [JSON.stringify({ data: { data: { data: { data: { diagnostics: [{ message: "רמה 4" }], data: { errors: [{ message: "hidden" }] } } } } } }), ""],
  ];
  const scenarios: Scenario[] = [
    {
      actions: [
        ["edit", "chat"], ["end", "missing"],
        ["begin", "chat", "Add a door to the level and make it open when the player is near"],
        ["begin", "chat", "ignored"], ["parallel", "chat"], ["edit", "chat"],
        ["end", "chat"], ["end", "chat"],
        ["begin", "chat", "just talk"], ["end", "chat"],
        ["begin", "chat", "move it"], ["edit", "chat"], ["end", "chat"],
      ],
      replies: ["  \"43\"\r\n", "\"collapsed\"", "44", "\"skipped\""],
    },
    {
      actions: [
        ["begin", "chat", "make a cube"], ["project", null], ["edit", "chat"],
        ["project", "Game"], ["edit", "chat"], ["end", "chat"],
        ["begin", "chat", "לתקן"], ["edit", "chat"], ["edit", "chat"], ["edit", "chat"],
        ["project", "Other"], ["edit", "chat"], ["project", null], ["end", "chat"],
      ],
      replies: [12, null, "-2", "0x2A", "0", "collapsed"],
    },
    {
      actions: [
        ["begin", "chat", "make a door script"],
        ["fail", "chat", "Assets/Door.cs"], ["begin", "chat", "resume"],
        ["fail", "chat", "Assets/Door.cs"], ["fail", "chat", "Assets/Door.cs"],
        ["fail", "chat", "Assets/Gate.cs"], ["fail", "other", "Assets/Door.cs"],
        ["end", "chat"], ["begin", "chat", "try once more"], ["fail", "chat", "Assets/Door.cs"],
        ["fail", "other", "Assets/Door.cs"],
      ],
      replies: [],
    },
  ];
  const cases = [
    ...titles.map((input) => ({ op: "title", in: input, out: turnTitle(input) })),
    ...["", "KesherAI: דלת", "\"\\\u2028", Array.from({ length: 33 }, (_, i) => String.fromCharCode(i)).join("") + "\u007F\u0085\u009F"]
      .map((input) => ({ op: "open", in: input, out: OPEN_GROUP(input) })),
    ...[0, 43, 1e21].map((input) => ({ op: "collapse", in: input, out: COLLAPSE_GROUP(input) })),
    ...diagnostics.map((input) => ({ op: "errors", in: input, out: compileErrors(...input) })),
    { op: "constants", in: null, out: [[...UNITY_EDIT_TOOLS], MAX_COMPILE_FIXES] },
    ...await Promise.all(scenarios.map(async (input) => ({ op: "turns", in: input, out: await runTurns(input) }))),
  ];
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("unity_turns", cases);
  assert.deepEqual(readGolden("unity_turns").map((entry: unknown) => JSON.stringify(entry)), cases.map((entry) => JSON.stringify(entry)));
});
