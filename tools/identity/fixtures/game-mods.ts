/**
 * Golden cases for game_mods.rs (GE4.5): game-mods.ts. Made-up projects only. The program runner of unreal-tools.js is
 * replaced, so no program starts; folders are written as "<root>".
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { writeGolden } from "../golden.mjs";

type Fake = { code: number; out: string; files: Array<[string, string]> };
const g = globalThis as unknown as { started: unknown[]; fake: (args: string[]) => unknown };
registerHooks({
  resolve(spec, context, next) {
    if (spec === "./unreal-tools.js" && context.parentURL?.includes("game-mods")) return { url: "data:text/javascript,export const runProgram = async (file, args, opts) => { globalThis.started.push({ file, args, opts }); return globalThis.fake(args); };", shortCircuit: true };
    return next(spec, context);
  },
});
const { bedrockFiles, modId, modKindOf, modTools, MOD_NOTE, renameGradle, robloxFiles } = await import("../../../packages/core/src/game-mods.js");

const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });
const uuid = /[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}/g;
/** Random ids become "uuid-1", "uuid-2"... in the order they first show. */
const fixed = (texts: Array<[string, string]>) => {
  const seen: string[] = [];
  return texts.map(([path, text]) => [path, text.replace(uuid, (u) => `uuid-${(seen.includes(u) ? seen.indexOf(u) : seen.push(u) - 1) + 1}`)]);
};

const names = ["My Mod", "  ", "123 go!", "__a__b__", "שלום", "İstanbul Gems", "x".repeat(39) + "  y", 'Quo"te\\ $& Mod', "Kelvin K"];
for (const n of names) add("id", n, modId(n));
for (const n of names.slice(0, 4)) {
  add("bedrock", n, fixed(Object.entries(bedrockFiles(n))));
  add("roblox", n, Object.entries(robloxFiles(n)));
}
const props = "org=1\nmod_id = old\r\nmod_name\n=Old\narchives_base_name=a\nmaven_group\t= b\nmod_group_id=c\u2028group=d\n group=e\ngroupie=f\nmod_id=second\n";
for (const n of ["New Name", "a\r\nb", "$$ $& $` $' $1 $", ""]) add("gradle", [props, "new_id", n], renameGradle(props, "new_id", n));
add("gradle", ["nothing=1", "i", "n"], renameGradle("nothing=1", "i", "n"));
add("note", null, MOD_NOTE);

const root = mkdtempSync(join(tmpdir(), "mods-"));
const real = (p: string) => p.split("<root>").join(root);
const hidden = (v: unknown) => JSON.parse(JSON.stringify(v, (_k, x: unknown) => (typeof x === "string" ? x.split(root).join("<root>").split("\\").join("/") : x))) as unknown;
const tree = (dir: string, rel = ""): Array<[string, string]> => (existsSync(join(dir, rel)) ? readdirSync(join(dir, rel), { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1)).flatMap((e) => (e.isDirectory() ? tree(dir, `${rel}${e.name}/`) : [[`${rel}${e.name}`, readFileSync(join(dir, rel, e.name), "utf8")] as [string, string]])) : []);
const put = (files: Array<[string, string]>, base = root) => {
  for (const [path, text] of files) {
    mkdirSync(dirname(join(base, path)), { recursive: true });
    writeFileSync(join(base, path), text);
  }
};

delete process.env.JAVA_HOME;
type Step = { tool: "mod_new" | "mod_build"; input: Record<string, unknown>; before?: Array<[string, string]>; run?: Fake; javaHome?: string; platform?: string };
const fabric: Array<[string, string]> = [["gradle.properties", "mod_id=x\nmod_name=y\nmaven_group=z\n"], ["src/main/resources/fabric.mod.json", '{"schemaVersion":1.0,"id":"x","depends":{"a":"*"},"list":[],"id":"z"}'], ["gradlew", "#"], ["gradlew.bat", "@"]];
const ok = (files: Array<[string, string]> = [], out = "ok"): Fake => ({ code: 0, out, files });
const bad: Fake = { code: 1, out: "e".repeat(7000) + "end", files: [] };
const steps: Step[] = [
  { tool: "mod_new", input: { kind: "bedrock", name: "Gem Pack", folder: "<root>/a" } },
  { tool: "mod_new", input: { kind: "bedrock", name: "Gem Pack", folder: "<root>/a" } },
  { tool: "mod_new", input: { kind: "roblox", folder: "<root>/a/./b/.." } },
  { tool: "mod_new", input: { kind: "forge", name: "n", folder: "<root>/a" } },
  { tool: "mod_new", input: { name: "n2", folder: "<root>/a" } },
  { tool: "mod_new", input: { kind: "fabric", name: "  Ruby Tools  ", folder: "<root>/f" }, run: ok(fabric) },
  { tool: "mod_new", input: { kind: "neoforge", name: "x".repeat(70), folder: "<root>/n" }, run: ok([["src/main/resources/fabric.mod.json", "not json"], ["src/main/templates/META-INF/neoforge.mods.toml", "t"]]) },
  { tool: "mod_new", input: { kind: "fabric", name: "Arr", folder: "<root>/f" }, run: ok([["src/main/resources/fabric.mod.json", "[1,{}]"]]) },
  { tool: "mod_new", input: { kind: "fabric", name: "Seven", folder: "<root>/f" }, run: ok([["src/main/resources/fabric.mod.json", "7"]]) },
  { tool: "mod_new", input: { kind: "fabric", name: "Fail", folder: "<root>/f" }, run: bad },
  { tool: "mod_new", input: { kind: "bedrock", name: "n", folder: "a" } },
  { tool: "mod_new", input: { kind: "roblox", name: "n", folder: "" } },
  { tool: "mod_new", input: { kind: "roblox", name: "n" } },
  { tool: "mod_build", input: { folder: "<root>/nothing" } },
  { tool: "mod_build", input: { folder: "<root>/a/gem_pack" }, run: ok() },
  { tool: "mod_build", input: { folder: "<root>/a/gem_pack/" }, run: bad },
  { tool: "mod_build", input: { folder: "<root>/a/gem_pack" }, run: ok(), platform: "win32" },
  { tool: "mod_build", input: { folder: "<root>/a/my_mod" } },
  { tool: "mod_build", input: { folder: "<root>/a/my_mod" }, before: [["engines/rojo/rojo", "r"]], run: ok() },
  { tool: "mod_build", input: { folder: "<root>/a/my_mod" }, run: bad },
  { tool: "mod_build", input: { folder: "<root>/f/ruby_tools" } },
  { tool: "mod_build", input: { folder: "<root>/f/ruby_tools" }, javaHome: "/example/java", run: ok() },
  { tool: "mod_build", input: { folder: "<root>/f/ruby_tools" }, before: [["engines/jdk/jdk-17/bin/j", ""], ["engines/jdk/JDK-21.0.2/bin/j", ""], ["f/ruby_tools/build/libs/b.jar", ""], ["f/ruby_tools/build/libs/a.jar", ""], ["f/ruby_tools/build/libs/a.txt", ""]], run: ok() },
  { tool: "mod_build", input: { folder: "<root>/f/ruby_tools" }, run: bad },
  { tool: "mod_build", input: { folder: "<root>/f/ruby_tools" }, run: ok(), platform: "win32" },
  { tool: "mod_build", input: { folder: `<root>/n/${"x".repeat(40)}` }, run: ok() },
];
const tools = modTools(join(root, "engines"));
const platform = process.platform;
for (const s of steps) {
  put(s.before ?? []);
  if (s.javaHome) process.env.JAVA_HOME = s.javaHome;
  else delete process.env.JAVA_HOME;
  Object.defineProperty(process, "platform", { value: s.platform ?? "linux" });
  g.started = [];
  let target = "";
  g.fake = (args) => {
    if (args[0] === "clone") put(s.run!.files, args.at(-1)!);
    return { code: s.run!.code, out: s.run!.out };
  };
  const tool = tools.find((t) => t.spec.name === s.tool)!;
  const input = Object.fromEntries(Object.entries(s.input).map(([k, v]) => [k, typeof v === "string" ? real(v) : v]));
  const card = hidden(s.tool === "mod_new" ? await tool.preview!(input, {} as never) : tool.commandOf!(input));
  let out: string;
  let error = false;
  try {
    out = (await tool.run(input, {} as never)).output;
  } catch (e) {
    out = (e as Error).message;
    error = true;
  }
  if (s.tool === "mod_new" && !error) target = out.replace(/^Made /, "").split(" (")[0]!.split(" from the official")[0]!;
  const started = (g.started as Array<{ file: string; args: string[]; opts: { cwd?: string; env?: Record<string, string>; timeoutMs: number } }>).map((r) => ({ file: r.file, args: r.args, cwd: r.opts.cwd ?? null, env: ["KESHER_OUT", "JAVA_HOME"].filter((k) => r.opts.env?.[k]).map((k) => [k, r.opts.env![k]]).filter(([k]) => r.file !== "zip" && (k !== "JAVA_HOME" || r.file.includes("gradlew"))), timeoutMs: r.opts.timeoutMs }));
  add("step", s, hidden({ card, out, error, started, files: target ? fixed(tree(target)) : null, kind: s.tool === "mod_build" ? (modKindOf(input.folder as string) ?? null) : null }));
}
Object.defineProperty(process, "platform", { value: platform });
add("specs", null, tools.map((t) => ({ risk: t.risk, spec: t.spec })));
rmSync(root, { recursive: true, force: true });
writeGolden("game-mods", cases);
