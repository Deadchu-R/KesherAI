/** Golden fixtures of Unity's command line, for tests/games_unity_cli.rs (K137): a fake `unity`, the argv and the reading of answers. */
import { closestTemplate, editorVersions, isReloading, readResult, UnityCli, type CliRun } from "../../../packages/core/src/unity-cli.js";
import { editorOpen, parseUnityProcesses } from "../../../packages/core/src/unity-running.js";
import { logIsFor, unityCompileErrors } from "../../../packages/core/src/unity-compile.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const run = (code: number, stdout = "", stderr = ""): CliRun => ({ code, stdout, stderr });

for (const stdout of ['{"a":1}', '"{\\"b\\":2}"', '"text"', "[1]", '{"type":"result","success":true,"data":{"result":"{\\"x\\":1}"}}', '{"type":"result","success":false,"errors":[{"message":"no"}]}', 'log line\n{"type":"progress"}\n{"type":"result","result":{"value":5}}\nbye', '{"type":"result","data":"plain"}', '{"type":"result","data":null,"result":[1,2]}', 'x\n{"data":{"value":null,"k":1}}', "nothing here", '{"type":"result","success":false}', ""]) {
  try {
    cases.push({ fn: "read", stdout, out: readResult(stdout) });
  } catch (e) {
    cases.push({ fn: "read", stdout, error: (e as Error).message });
  }
}
const cli = new UnityCli({ projects: [] }, async () => undefined, async () => run(0));
for (const r of [run(1, "", "ENOENT"), run(1, '{"errors":[{"code":"REMOTE_COMMAND_FAILED","message":"x"}]}'), run(1, '{"errors":[{"message":"kesher_list unknown"}]}'), run(1, '{"errors":[{"message":"Plain"}]}'), run(1, "a\nb\nc\nd\n"), run(3, "out", "err1\r\nerr2"), run(9), run(17), run(102), run(1, "EDITOR_NOT_READY"), run(1, "the Editor is Compiling; it is reloading its assemblies"), run(1, "Domain Reload"), run(1, "is loading"), run(0, "is compiling")]) cases.push({ fn: "failure", run: r, out: cli.explain(r), reloading: isReloading(r) });
for (const stdout of ['{"data":[{"version":"2022.3.10f1"},{"version":"6000.0.2b1","errors":["2019.1.1f1"]},"2022.3.9f1","6000.0.2f1"]}', "Editors: 2021.3.1f1, 6000.1.0a12 and 2021.3.1f1.", "{}"]) cases.push({ fn: "versions", stdout, out: editorVersions(stdout) });
for (const stdout of ['{"data":{"offered":["com.unity.template.3d","com.unity.template.urp-blank",{"id":"com.unity.template.universal-2d"},"bad"]}}', '{"errors":[{"data":{"offered":["com.unity.template.2d","com.unity.template.3d-cross"]}}]}', "not found; try com.unity.template.universal, com.unity.template.urp.2d.", "{}"]) for (const kind of ["2d", "3d"] as const) cases.push({ fn: "template", stdout, two: kind === "2d", out: closestTemplate(stdout, kind) ?? null });
for (const lines of [['"C:/U/Unity.exe" -projectPath "C:/My Game" -x', "Unity -projectpath=/home/a/g", "Unity -batchmode"], ["Unity -projectPath /p"], []]) {
  const procs = parseUnityProcesses(lines);
  cases.push({ fn: "processes", lines, out: procs, open: ["C:\\My Game", "/p", "/q"].map((p) => editorOpen(p, true, procs)) });
}
const log = "Packages/com.kesherai.bridge/Editor/A.cs(41,17): error CS0246: The type x  \r\nC:\\me\\Library\\PackageCache\\com.kesherai.bridge@0.2.13\\Editor\\B.cs(1,2): error CS1: y\nPackages/com.kesherai.bridge/Editor/A.cs(41,17): error CS0246: The type x\nAssets/C.cs(1,1): error CS2: z\nPackages/com.kesherai.bridge/Editor/D.cs(1,1): warning CS2: z";
cases.push({ fn: "errors", log, out: unityCompileErrors(log) });
for (const [head, project] of [["-projectPath C:\\Games\\A\\", "c:/games/a"], ["nothing", "/p"]]) cases.push({ fn: "logFor", head, project, out: logIsFor(head!, project!) });

async function session(name: string, answers: CliRun[], act: (c: UnityCli) => Promise<unknown>) {
  const argv: unknown[] = [];
  const left = [...answers];
  const c = new UnityCli({ projects: ["/games/A"] }, async () => undefined, async (args, timeout) => {
    argv.push([args, timeout]);
    return left.shift() ?? run(0, "{}");
  });
  c.sleep = async () => undefined;
  let out: unknown;
  let error: string | undefined;
  try {
    out = await act(c);
  } catch (e) {
    error = (e as Error).message;
  }
  cases.push({ fn: "session", name, answers, argv, ...(error !== undefined ? { error } : { out: out ?? null }) });
}
const yes = run(0, '{"success":true}');
await session("warm", [yes, run(0, '{"ok":1}')], (c) => c.request("graph", { path: "a b", empty: "", n: 3 }, 30_500));
await session("cold", [run(1), run(0, '{"type":"result","success":true,"data":{"result":"[1]"}}')], (c) => c.request("compile", { ops: [{ a: 1 }] }, 1000));
await session("said", [yes, run(0, '{"error":"bad path"}')], (c) => c.request("list"));
await session("fails", [yes, run(2, "", "boom")], (c) => c.request("list"));
await session("reload", [run(17), run(0, '{"success": false}'), yes, run(0, "done")], (c) => c.cliReady(["recompile"], 5000));
await session("busy", [run(102), ...Array(7).fill(run(1)), run(102, "still")], (c) => c.cliReady(["x"], 5000));
await session("missing", [run(-1, "", "ENOENT")], (c) => c.cliReady(["x"], 5000));
await session("changed", [run(0, '{"changedAt":1234}')], (c) => c.changedAt());
await session("open", [run(0)], (c) => c.openProject("/games/A"));
await session("update", [run(0)], (c) => c.selfUpdate());
writeGolden("games-unity-cli", cases);
console.log(cases.length);
