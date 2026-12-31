import assert from "node:assert/strict";
import { test } from "node:test";
import type { AgentTool } from "@kesher/agent";
import type { EngineAgentDef, EngineAgentEvent, VerifyCheck } from "@kesher/shared";
// @ts-expect-error plain JavaScript helper without types
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { artifactsOf, errorLines, failureNote, recordingTools, runVerified, verifyChanges, type EngineChange } from "./engine-agent.js";

/** A fake read tool: `out` is its answer, `err` makes it throw, `required` is its schema's list. */
interface FakeTool { name: string; required?: string[] | null; out?: string; err?: string; images?: string[] }

const toTool = (f: FakeTool): AgentTool =>
  ({
    risk: "safe",
    spec: { name: f.name, description: "", inputSchema: f.required === null ? { type: "object" } : { type: "object", required: f.required ?? [] } },
    run: async () => {
      if (f.err !== undefined) throw new Error(f.err);
      return { output: f.out ?? "", ...(f.images ? { images: f.images } : {}) };
    },
  }) as unknown as AgentTool;

interface Def { verify: string[]; readback: string[]; compile: string[]; screenshot: string[] }
interface Cases { fn: string; in: unknown; out: unknown }

const change = (tool: string, ok: boolean, output: string): EngineChange => ({ tool, input: {}, ok, output });
const FULL: Def = { verify: ["readback", "compile", "screenshot"], readback: ["unity_read_scene", "unity_hierarchy"], compile: ["unity_console"], screenshot: ["unity_screenshot"] };

async function build(): Promise<Cases[]> {
  const cases: Cases[] = [];
  for (const output of [
    "Created Assets/Materials/Red.mat and Assets/Materials/Red.mat again, then /Game/FX/Fire.uasset; res://scenes/a.tscn).",
    "Wrote Assets/a.mat, \"Assets/b.mat\", 'res://c.tres' `Assets/d`",
    Array.from({ length: 10 }, (_, i) => `Assets/m${i}.mat`).join(" "),
    "Done.\nsecond line",
    "",
    "\nonly second",
    "x".repeat(200),
    "שלום Assets/חומר/אדום.mat; סוף",
    "Assets/x y.mat",
  ]) cases.push({ fn: "artifactsOf", in: { output }, out: artifactsOf(change("t", true, output)) });
  for (const text of [
    "ok\nerror CS0103: name missing\n  Exception: boom  \n0 errors\nno error here\nCompilation failed in X\nthird error\nfourth error",
    "Build succeeded. 0 errors, 0 warnings",
    "ERROR: Foo\nterror\nerrors only\nfailed to compile shader\ncompile failed",
    "שגיאה error בקובץ\n",
    "",
    "NullReferenceException\nMyException x",
  ]) cases.push({ fn: "errorLines", in: { text }, out: errorLines(text) });
  for (const name of ["unity_list_toolsets", "call_tool", "unity_call_tool", "mcp_call_tool_x", "list_toolsets", "xcall_tool", "zzz_nothing"]) {
    const t = toTool({ name });
    const wrapped = recordingTools([t], "materials" as never, [], () => {})[0] !== t;
    cases.push({ fn: "recordingTools", in: { name }, out: wrapped });
  }
  const checkSets: VerifyCheck[][] = [
    [],
    [{ step: "readback", ok: true, detail: "fine" }],
    [{ step: "readback", ok: false, detail: "No change was made: no engine tool call succeeded." }, { step: "compile", ok: false, detail: "unity_console: error" }, { step: "screenshot", ok: false, skipped: true, detail: "skipped" }],
    [{ step: "compile", ok: true, skipped: true, detail: "x" }],
    [{ step: "readback", ok: false, detail: "שלום" }],
  ];
  for (const checks of checkSets) cases.push({ fn: "failureNote", in: { checks }, out: failureNote(checks) });

  const verifyCases: { def: Def; log: Array<[string, boolean, string]>; tools: FakeTool[]; screenshot: boolean; baseline?: string[] }[] = [
    { def: FULL, log: [["unity_set", true, "ok"]], tools: [{ name: "unity_read_scene", out: "Scene:  Main\n  objects: 3" }, { name: "unity_console", out: "0 errors" }, { name: "unity_screenshot", out: "p", images: ["img1", "img2"] }], screenshot: true },
    { def: FULL, log: [], tools: [], screenshot: false },
    { def: FULL, log: [["unity_set", false, "bad\nmore"], ["unity_set2", false, "worse"], ["unity_set3", true, "ok"]], tools: [], screenshot: true },
    { def: FULL, log: [["unity_set", true, "ok"]], tools: [{ name: "unity_read_scene", required: ["id"] }, { name: "unity_hierarchy", required: null, out: "tree" }, { name: "unity_console", out: "error A\nerror B\nwarning" }], screenshot: false, baseline: ["error A\n"] },
    { def: FULL, log: [["unity_set", true, "ok"]], tools: [{ name: "unity_read_scene", err: "engine closed" }, { name: "unity_console", err: "no link" }, { name: "unity_screenshot", err: "denied" }], screenshot: true },
    { def: FULL, log: [["unity_set", true, "ok"]], tools: [{ name: "unity_hierarchy", out: "(read-back failed by me)" }, { name: "unity_console", out: "Exception in x" }, { name: "unity_screenshot", out: "no view", images: [] }], screenshot: true, baseline: ["Exception in x", "  Exception   in x "] },
    { def: { verify: ["compile"], readback: [], compile: ["a", "b"], screenshot: [] }, log: [], tools: [{ name: "b", out: "error one\nerror  one\nerror two\nerror three\nerror four" }], screenshot: false, baseline: ["error one"] },
    { def: { verify: ["readback"], readback: ["unity_read_scene"], compile: [], screenshot: [] }, log: [["u", true, "ok"], ["v", true, "ok"]], tools: [{ name: "unity_read_scene", out: "שלום ".repeat(100) }], screenshot: false },
    { def: { verify: [], readback: [], compile: [], screenshot: [] }, log: [], tools: [], screenshot: true },
    { def: { verify: ["screenshot"], readback: [], compile: [], screenshot: ["s"] }, log: [], tools: [{ name: "s", out: "x".repeat(300) }], screenshot: true },
  ];
  for (const v of verifyCases) {
    const log = v.log.map(([t, ok, o]) => change(t, ok, o));
    const r = await verifyChanges(v.def as unknown as EngineAgentDef, log, v.tools.map(toTool), {} as never, v.screenshot, v.baseline ?? []);
    cases.push({ fn: "verifyChanges", in: { def: v.def, log: v.log.map(([tool, ok, output]) => ({ tool, ok, output })), tools: v.tools, screenshot: v.screenshot, baseline: v.baseline ?? [] }, out: r });
  }

  const bad: VerifyCheck[] = [{ step: "readback", ok: false, detail: "No change was made: no engine tool call succeeded." }];
  const good: VerifyCheck[] = [{ step: "readback", ok: true, detail: "1 change(s) reported by the tools" }];
  const runCases: { verifies: VerifyCheck[][]; canRetry?: boolean | null }[] = [
    { verifies: [good] },
    { verifies: [bad, good] },
    { verifies: [bad, bad] },
    { verifies: [bad], canRetry: false },
    { verifies: [[]], canRetry: null },
    { verifies: [bad, good], canRetry: true },
  ];
  for (const c of runCases) {
    const events: EngineAgentEvent[] = [];
    const failures: string[] = [];
    let n = 0;
    const r = await runVerified({
      run: async () => "first report",
      retry: async (f) => {
        failures.push(f);
        return "second report";
      },
      verify: async () => c.verifies[Math.min(n++, c.verifies.length - 1)]!,
      emit: (e) => events.push(e),
      ...(c.canRetry === null || c.canRetry === undefined ? {} : { canRetry: () => c.canRetry as boolean }),
    });
    cases.push({ fn: "runVerified", in: c, out: { result: r, events, failures } });
  }
  return cases;
}

test("engine-agent: the Rust port gets the same results (identity fixture)", async () => {
  const cases = await build();
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("engine_agent", cases);
  const golden = readGolden("engine_agent") as unknown[];
  assert.equal(golden.length, cases.length);
  cases.forEach((c, i) => assert.equal(JSON.stringify(golden[i]), JSON.stringify(c)));
});
