/** Golden fixtures of Unity's tools that ask the open Editor, with a fake CLI, for tests/games_unity_live.rs (K139). */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { UnityCli, type CliRun } from "../../../packages/core/src/unity-cli.js";
import { unityCapture, unityTools } from "../../../packages/core/src/unity-tools.js";
import { writeGolden } from "../golden.mjs";

const ok = (stdout: string): CliRun => ({ code: 0, stdout, stderr: "" });
const bad = (code: number, stdout: string, stderr = ""): CliRun => ({ code, stdout, stderr });
const explain = (r: CliRun) => UnityCli.prototype.explain.call(undefined, r);
const cases: unknown[] = [];
async function run(tool: string, input: Record<string, unknown>, replies: CliRun[], project: string | undefined = "/p") {
  const calls: Array<[string[], number]> = [];
  const left = [...replies];
  const raw = async (args: string[], ms: number) => (calls.push([args, ms]), left.shift() ?? ok(""));
  const must = async (args: string[], ms: number) => {
    const r = await raw(args, ms);
    if (r.code !== 0) throw new Error(explain(r));
    return r.stdout;
  };
  const unity = { activeProject: project, packagesOf: UnityCli.prototype.packagesOf, cliRaw: raw, cliRawReady: raw, cli: must, cliReady: must, explain };
  const found = unityTools(unity as never, "/tmp/none", async () => "").find((t) => t.spec.name === tool)!;
  let said: string;
  try {
    said = (await found.run(input, {} as never)).output;
  } catch (e) {
    said = (e as Error).message;
  }
  cases.push({ tool, input, project: project ?? null, replies, calls, said });
}
await run("unity_recompile", {}, [ok("all good")]);
await run("unity_recompile", {}, [ok('{"warnings":1}')]);
await run("unity_recompile", {}, [bad(7, "")]);
await run("unity_recompile", {}, [bad(1, "", "Could not connect to editor")]);
await run("unity_recompile", {}, [bad(1, JSON.stringify({ errors: [{ code: "COMPILE_FAILED", message: "The compile failed" }], data: { diagnostics: [{ file: "Assets\\A.cs", line: 3, code: "CS0103", message: "no  such\n name" }, { severity: "warning", message: "w" }, { path: "B.cs", lineNumber: "4", id: "CS1", text: "CS1 twice" }] } }))]);
await run("unity_recompile", {}, [bad(1, "noise\n" + Array.from({ length: 13 }, (_, i) => `Assets/A${i}.cs(${i + 1},2): error CS0103: bad thing ${i}`).join("\n"))]);
await run("unity_recompile", {}, [bad(1, "something else", "boom")]);
await run("unity_console", {}, [ok("  [1] log  ")]);
await run("unity_console", { level: "warn", count: 999 }, [ok("")]);
await run("unity_console", { level: "x", count: "0.4" }, [ok("x".repeat(9000))]);
await run("unity_console", {}, [bad(1, "", "nope")]);
await run("unity_console", {}, [], "");
await run("unity_find_commands", { query: "play: mode!" }, [ok("[1]")]);
await run("unity_find_commands", { query: "משחק" }, [bad(1, ""), ok("[2]")]);
await run("unity_find_commands", { query: "!!" }, []);
await run("unity_command", { command: "editor.playmode start" }, [ok("")]);
await run("unity_command", { command: " console write ", args: { message: "Hi", n: 2.5, list: [1, "a"] }, timeoutSeconds: 9999 }, [ok("done")]);
await run("unity_command", { command: "a b c d e" }, []);
await run("unity_command", { command: "x", args: { "-bad": 1 } }, []);
await run("unity_command", { command: "x", timeoutSeconds: 1 }, [bad(1, "", "failed")]);
await run("unity_script_eval", { code: "return 1;" }, [ok("1")]);
await run("unity_script_eval", { code: "  " }, []);
await run("unity_performance", {}, [ok('{"result":"Play Mode: on"}')]);
await run("unity_performance", {}, [ok('{"success":false,"diagnostics":["bad"]}')]);
await run("unity_performance", {}, [ok('{"result":{"a":1}}')]);
await run("unity_performance", {}, [ok('"plain"')]);
await run("unity_performance", {}, [bad(1, "", "no editor")]);
await run("unity_status", {}, [ok('{"success":true}')]);
await run("unity_status", {}, [bad(1, "", "nope")]);
await run("unity_status", {}, [ok("open")], "");
for (const manifest of ['{"dependencies":{"com.unity.pipeline":"1.0"}}', '{"dependencies":{}}', "broken"]) {
  const dir = mkdtempSync(join(tmpdir(), "unity-status-"));
  mkdirSync(join(dir, "Packages"));
  writeFileSync(join(dir, "Packages/manifest.json"), manifest);
  await run("unity_status", {}, [ok("open")], dir);
  const last = JSON.parse(JSON.stringify(cases.pop()).replaceAll(dir, "PROJECT"));
  cases.push({ ...last, manifest });
  rmSync(dir, { recursive: true, force: true });
}
// The screenshot: `writes` names the call that leaves the picture ("" for none).
for (const [view, replies, writes] of [["game", [ok("")], 1], ["game", [bad(1, ""), ok("")], 2], ["game", [ok(""), ok("")], 2], ["game", [bad(1, ""), bad(1, "", "no editor")], 0], ["scene", [ok("")], 1], ["scene", [bad(1, ""), ok("")], 2]] as Array<["game" | "scene", CliRun[], number]>) {
  const dir = mkdtempSync(join(tmpdir(), "unity-shot-"));
  mkdirSync(join(dir, "Temp"));
  const file = join(dir, "shot.png");
  const calls: Array<[string[], number]> = [];
  const left = [...replies];
  const raw = async (args: string[], ms: number) => {
    calls.push([args, ms]);
    if (calls.length === writes) writeFileSync(args.includes("--save_path") ? join(dir, args.at(-1)!) : file, "PNG");
    return left.shift() ?? ok("");
  };
  const unity = { cliRawReady: raw, cli: async (args: string[], ms: number) => {
    const r = await raw(args, ms);
    if (r.code !== 0) throw new Error(explain(r));
    return r.stdout;
  } };
  let said: string;
  try {
    said = (await unityCapture(unity as never, dir, view, file)).toString();
  } catch (e) {
    said = (e as Error).message;
  }
  const stamp = /Temp\/kesher-scene-\d+\.png/g;
  cases.push(JSON.parse(JSON.stringify({ tool: "capture", input: { view, writes }, project: "PROJECT", replies, calls, said }).replaceAll(dir, "PROJECT").replace(stamp, "Temp/kesher-scene-1.png")));
  rmSync(dir, { recursive: true, force: true });
}
writeGolden("games-unity-live", cases);
console.log(cases.length);
