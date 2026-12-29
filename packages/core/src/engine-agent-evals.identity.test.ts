import assert from "node:assert/strict";
import { test } from "node:test";
// @ts-expect-error: a plain .mjs helper without types
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { evalSummary, evalsMain, fakeEngine, parseEvalJobs, type EvalJob, type EvalResult } from "./engine-agent-evals.js";
import { autoEngineDue, autoModelDue, bundledUpgradeDue, findBundledEngine, type AutoEngineState, type AutoModelState } from "./engine-auto.js";

const slashes = (p: string) => p.replace(/\\/g, "/");
const orUndefined = <T>(v: T | null | undefined) => v ?? undefined;

const job = (over: Record<string, unknown> = {}) => ({ id: "j1", agent: "materials", engine: "unity", job: "make it shiny", expect: { calls: ["unity_create_pbr_material"] }, ...over });
const line = (o: unknown) => JSON.stringify(o);

function parseCase(text: string) {
  try {
    return { jobs: parseEvalJobs(text) };
  } catch (e) {
    const m = (e as Error).message;
    return { error: m.startsWith("Line ") ? m : "throws" };
  }
}

async function build() {
  const cases: { fn: string; in: unknown; out: unknown }[] = [];
  for (const text of [
    "",
    `${line(job())}\n`,
    `// a comment\n\n  ${line(job({ id: "תקלה", job: "חומר בוהק" }))}  \r\n${line(job({ id: "j2", agent: "vfx", engine: "godot", constraints: ["a"], console: ["0 errors", "error x"] }))}`,
    `${line(job())}\n${line(job({ agent: "audio" }))}`,
    `\n\n${line(job({ engine: "cryengine" }))}`,
    line(job({ id: 5 })),
    line(job({ job: undefined })),
    line({ ...job(), expect: null }),
    line({ ...job(), expect: [] }),
    line({ ...job(), expect: "x" }),
    line(job({ engine: "web3d", agent: "level" })),
    "not json",
    "null",
    "5",
  ])
    cases.push({ fn: "parse", in: text, out: parseCase(text) });

  const engines: [string, string[] | undefined, string[]][] = [
    ["unity", undefined, ["unity_status", "unity_console", "unity_console", "unity_vfx", "unity_vfx", "make_pbr_texture", "nope"]],
    ["unreal", ["0 errors", "error x", "0 errors"], ["unreal_status", "unreal_status", "unreal_status", "unreal_status", "unreal_vfx", "unreal_blockout"]],
    ["godot", [], ["godot_log", "godot_edit", "godot_tree", "godot_scene", "godot_scene"]],
    ["web3d", ["שגיאה"], ["run_command", "run_command", "write_file", "search", "edit_file"]],
  ];
  for (const [engine, script, calls] of engines) {
    const j = job({ engine, ...(script ? { console: script } : {}) }) as unknown as EvalJob;
    const { tools, calls: made } = fakeEngine(j);
    const outputs: (string | null)[] = [];
    for (const name of calls) {
      const t = tools.find((x) => x.spec.name === name);
      outputs.push(t ? ((await t.run({}, { signal: AbortSignal.timeout(1000), recordChange: () => undefined })) as { output: string }).output : null);
    }
    cases.push({ fn: "fake", in: { engine, console: script ?? null, calls }, out: { tools: tools.map((t) => ({ name: t.spec.name, risk: t.risk })), outputs, calls: made } });
  }

  const result = (pass: boolean, retried: boolean): EvalResult => ({ id: "x", pass, reasons: [], retried, calls: [], ms: 1 });
  for (const rs of [[], [[true, false]], [[true, true], [false, false], [false, true]]] as [boolean, boolean][][])
    cases.push({ fn: "summary", in: rs, out: evalSummary(rs.map(([p, r]) => result(p, r))) });

  const quiet = console.error;
  for (const argv of [[], ["--model"], ["--model", ""], ["--agent", "vfx"]]) {
    const said: string[] = [];
    console.error = (m: string) => void said.push(m);
    const code = await evalsMain(argv);
    console.error = quiet;
    cases.push({ fn: "main", in: argv, out: { code, stderr: said } });
  }

  const ok = "/opt/app/resources/llama-cpu";
  const bundled = (resources: string | null, platform: string, files: Record<string, string | null>) => {
    const r = findBundledEngine(orUndefined(resources), platform, (p) => slashes(p) in files, (p) => orUndefined(files[slashes(p)]));
    cases.push({ fn: "bundled", in: { resources, platform, files }, out: r ? { binaryPath: slashes(r.binaryPath), version: r.version } : null });
  };
  bundled(null, "linux", {});
  bundled("", "linux", {});
  bundled("/opt/app/resources", "linux", {});
  bundled("/opt/app/resources", "linux", { [`${ok}/llama-server`]: "", [`${ok}/VERSION`]: "b12110\n" });
  bundled("/opt/app/resources/", "win32", { [`${ok}/llama-server.exe`]: "", [`${ok}/VERSION`]: "  b1  " });
  bundled("/opt/app/resources", "win32", { [`${ok}/llama-server`]: "", [`${ok}/VERSION`]: "b12110" });
  bundled("/opt/app/resources", "darwin", { [`${ok}/llama-server`]: "" });
  bundled("/opt/app/resources", "linux", { [`${ok}/llama-server`]: "", [`${ok}/VERSION`]: null });
  for (const v of ["b12345678", "b", "B123", "12110", "b12x", "b1234567", "b١٢٣", "build b1"])
    bundled("/opt/app/resources", "linux", { [`${ok}/llama-server`]: "", [`${ok}/VERSION`]: v });

  for (const build of [null, "Bundled, CPU", "bundled, cpu", "b1234", ""])
    for (const gpu of [true, false]) cases.push({ fn: "upgrade", in: { build, gpu }, out: bundledUpgradeDue(orUndefined(build), gpu) });

  for (const installed of [true, false])
    for (const autoInstall of [null, true, false])
      for (const busy of [true, false])
        for (const failedBefore of [true, false]) {
          const s = { installed, autoInstall, busy, failedBefore };
          cases.push({ fn: "engine", in: s, out: autoEngineDue({ ...s, autoInstall: orUndefined(autoInstall) } as AutoEngineState) });
        }

  const base = { consentGb: 10, hasChatModel: false, engineInstalled: true, busy: false, failedBefore: false, modelGb: 4, freeGb: 20, gameRunning: null as boolean | null };
  const variants: Record<string, unknown>[] = [
    {}, { consentGb: null }, { consentGb: 0 }, { consentGb: -3 }, { consentGb: 4 }, { consentGb: 3.9 }, { hasChatModel: true }, { engineInstalled: false }, { busy: true }, { failedBefore: true },
    { gameRunning: true }, { gameRunning: false }, { freeGb: null }, { freeGb: 9 }, { freeGb: 8.9 }, { freeGb: 0 }, { modelGb: 0, freeGb: 5 }, { modelGb: 11, consentGb: 20, freeGb: 16 },
  ];
  for (const v of variants) {
    const s = { ...base, ...v };
    cases.push({ fn: "model", in: s, out: autoModelDue({ ...s, consentGb: orUndefined(s.consentGb), freeGb: orUndefined(s.freeGb), gameRunning: orUndefined(s.gameRunning) } as AutoModelState) });
  }
  return cases;
}

test("engine agent evals and engine auto: the cases the Rust port must match", async () => {
  const cases = await build();
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("engine_agent_evals", cases);
  const golden = readGolden("engine_agent_evals") as unknown[];
  assert.equal(golden.length, cases.length);
  cases.forEach((c, i) => assert.equal(JSON.stringify(golden[i]), JSON.stringify(c)));
});
