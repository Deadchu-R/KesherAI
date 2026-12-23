/** Golden fixtures of unreal-tools.ts's status, compile, Python, package and plugin tools for
 * tests/games_unreal_build.rs (K143). Made up: the engine's programs are shell scripts that print what a case gives and
 * note their arguments. Run it on Linux (the scripts are started directly). */
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { unrealTools } from "../../../packages/core/src/unreal-tools.js";
import { addEngineFolders, findEngines } from "../../../packages/core/src/unreal-install.js";
import { writeGolden } from "../golden.mjs";

const root = realpathSync(mkdtempSync(join(tmpdir(), "unreal-")));
const files: Record<string, string> = {
  "engines/UE_5.4/Engine/Binaries/Android/x": "x",
  "Game/Game.uproject": JSON.stringify({ EngineAssociation: "5.4", Plugins: [{ Name: "Mine", Enabled: true }] }),
  "Game/Plugins/Mine/Mine.uplugin": JSON.stringify({ VersionName: "1.0", EngineVersion: "5.3.0", FriendlyName: "My plugin" }),
  "Game/Plugins/Mine/Source/a.cpp": "x",
  "engines/UE_5.4/Engine/Plugins/Marketplace/Bought/Bought.uplugin": JSON.stringify({ VersionName: "2" }),
  "sdk/platform-tools/x": "x",
  "sdk/ndk/25.0/x": "x",
  "sdk/ndk/27.1/x": "x",
  "jdk/bin/x": "x",
};
for (const [rel, body] of Object.entries(files)) {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), body);
}
const script = `#!/bin/sh\nprintf '%s\\n' "$@" > "${root}/argv"\nif [ -n "$FAKE_MAKE" ]; then mkdir -p "$(dirname "$FAKE_MAKE")"; printf x > "$FAKE_MAKE"; fi\ncat "${root}/out"\nexit $(cat "${root}/code")\n`;
for (const rel of ["Engine/Build/BatchFiles/Build.bat", "Engine/Build/BatchFiles/RunUAT.bat", "Engine/Binaries/Linux/UnrealEditor-Cmd"]) {
  const file = join(root, "engines/UE_5.4", rel);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, script);
  chmodSync(file, 0o755);
}
for (const name of ["ANDROID_SDK_ROOT", "NDKROOT", "NDK_ROOT", "ANDROID_NDK_HOME", "ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA"]) delete process.env[name];
Object.assign(process.env, { ANDROID_HOME: join(root, "sdk"), JAVA_HOME: join(root, "jdk"), HOME: join(root, "home") });
addEngineFolders([join(root, "engines")]);
// Engines are looked for on Windows only, and kept for a minute: look once as Windows, run the rest as Linux.
Object.defineProperty(process, "platform", { value: "win32" });
if ((await findEngines()).length !== 1) throw new Error("the fake engine was not found (or a real one was)");
Object.defineProperty(process, "platform", { value: "linux" });

const cases: unknown[] = [];
const plain = (s: string) => s.split(root).join("ROOT");
const state: { project?: string } = {};
const tools = unrealTools(state, join(root, "logs"));
async function run(tool: string, input: Record<string, unknown>, o: { project?: boolean; out?: string; code?: number; make?: string } = {}) {
  state.project = o.project === false ? undefined : join(root, "Game/Game.uproject");
  writeFileSync(join(root, "out"), o.out ?? "");
  writeFileSync(join(root, "code"), String(o.code ?? 0));
  rmSync(join(root, "argv"), { force: true });
  if (o.make) process.env.FAKE_MAKE = join(root, o.make);
  else delete process.env.FAKE_MAKE;
  let out: unknown;
  try {
    const r = await tools.find((t) => t.spec.name === tool)!.run(input, { workspace: root } as never);
    out = { output: plain(r.output), isError: !!r.isError };
  } catch (err) {
    out = { error: plain((err as Error).message) };
  }
  const argv = existsSync(join(root, "argv")) ? plain(readFileSync(join(root, "argv"), "utf8")) : null;
  cases.push({ fn: tool, in: { input, project: o.project !== false, out: o.out ?? "", code: o.code ?? 0, ...(o.make ? { make: o.make } : {}) }, out: { ...(out as object), argv } });
}

await run("unreal_status", {});
await run("unreal_status", {}, { project: false });
await run("unreal_compile", {}, { project: false });
await run("unreal_compile", {}, { out: "a.cpp(1): warning C4000: w\nok\n" });
const error = "C:\\p\\Source\\Game\\Player.cpp(12,3): error C2065: 'x': undeclared identifier\n";
for (const out of [error + error, "SDK validation failed\n", "Live Coding is active\n", "The MSVC compiler could not be found\n", "one\ntwo\nthree\n", "Player.h(3): error: bad\n"]) await run("unreal_compile", {}, { out, code: 6 });
await run("unreal_python", { code: "print(1)" }, { out: "LogInit: booting\nRunning Python script\n[2026.01.02][ 12]LogPython: 1\nLogPython: registering <class 'x'>\n[2026.01.02][ 12]LogPython: 1\n" });
await run("unreal_python", { code: "import unreal\nboom()" }, { out: "Running Python script\nTraceback (most recent call last):\nLogPython: Error: boom\n" });
await run("unreal_python", { code: "x" }, { out: "nothing to say\n", code: 2 });
await run("unreal_package", { target: "windows" }, { out: "done\n", make: "Game/Builds/Windows/Game.exe" });
await run("unreal_package", { target: "android" }, { out: "done\n", make: "Game/Builds/Android/Game.apk" });
rmSync(join(root, "Game/Builds"), { recursive: true, force: true });
await run("unreal_package", {}, { out: "a\nLogX: Error: cook failed\nb\n", code: 1 });
await run("unreal_package", {}, { out: "all fine but nothing made\n" });
await run("unreal_package", { target: "android" }, { out: "SDK license file not found\n", code: 1 });
await run("unreal_plugins", {});
await run("unreal_plugins", { engine: "4" }, { project: false });
await run("unreal_port_plugin", { plugin: "nope", engine: "5.4" });
await run("unreal_port_plugin", { plugin: "bought", engine: "5.4" });
await run("unreal_port_plugin", { plugin: "Mine", engine: "5.4" }, { project: false });
await run("unreal_port_plugin", { plugin: "Mine", engine: "5.9" });
await run("unreal_port_plugin", { plugin: "Mine", engine: "5.4" }, { out: "a.cpp(3): error C1: no\n", code: 1 });
await run("unreal_port_plugin", { plugin: "mine", engine: "5.4", install_to: "engine" }, { out: "built\n", make: "home/.kesher/unreal/_ported/Mine-5.4/Binaries/x" });
rmSync(root, { recursive: true, force: true });
writeGolden("games-unreal-build", [{ fn: "files", in: files, out: null }, ...cases]);
