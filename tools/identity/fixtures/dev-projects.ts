/** Golden cases for dev_projects.rs and cpu_limits.rs (SH2.3): disk-dev-projects.ts, cpu-temp-limits.ts, cpu-safety.ts. Made-up data only. */
import { posix, win32 } from "node:path";
import { cpuTempLimits } from "../../../packages/core/src/cpu-temp-limits.js";
import { migrateCpuSafety, type CpuSafetyConfig } from "../../../packages/core/src/cpu-safety.js";
import { checkDevArtifacts, DEV_KINDS, type GitState } from "../../../packages/core/src/disk-dev-projects.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });

const paths = ["", ".", "..", "/", "//", "///", "/a", "//a", "/a/", "a", "a/", "a/b", "/a/b/c", "/a//b//", "C:", "C:\\", "C:\\a", "C:\\a\\", "C:\\a\\b\\c", "c:a\\b", "C:/a/b", "\\", "\\\\", "\\\\server", "\\\\server\\share", "\\\\server\\share\\", "\\\\server\\share\\a", "\\\\server\\share\\a\\b", "\\\\?\\C:\\a\\b", "a\\b", "שלום/עולם/x", "/a/b\\c", "1:\\a"];
for (const p of paths) add("dirname", p, [posix.dirname(p), win32.dirname(p)]);

const folders: Record<string, { names: string[]; git: GitState }> = {
  "/w/game": { names: ["Game.UPROJECT", "Intermediate", "Saved"], git: "clean" },
  "/w/plugin": { names: ["Thing.uplugin"], git: "dirty" },
  "/w/web": { names: ["Package.json", "node_modules"], git: "dirty" },
  "/w/web2": { names: ["package.json"], git: "none" },
  "/w/rs": { names: ["Cargo.toml", "target"], git: "unknown" },
  "/w/unity": { names: ["ProjectSettings", "Assets", "Library"], git: "clean" },
  "/w/unity2": { names: ["ProjectSettings", "Library"], git: "clean" },
  "/w/bare": { names: [".uproject", "package.json.bak"], git: "clean" },
  "C:\\w\\game": { names: ["g.uproject"], git: "clean" },
};
const rec = (ruleId: string, path: string, action = "delete") => ({ id: `${ruleId}:${path}`, ruleId, path, action });
for (const [plat, recs] of [
  ["linux", [
    rec("unreal-intermediate", "/w/game/Intermediate"), rec("unreal-saved-junk", "/w/game/Saved/Logs"), rec("unreal-intermediate", "/w/plugin/Intermediate"),
    rec("node-modules", "/w/web/node_modules"), rec("node-modules", "/w/web2/node_modules"), rec("cargo-target", "/w/rs/target"), rec("unity-library", "/w/unity/Library"),
    rec("unity-library", "/w/unity2/Library"), rec("node-modules", "/w/bare/node_modules"), rec("unreal-intermediate", "/w/bare/Intermediate"), rec("node-modules", "/w/gone/node_modules"),
    rec("node-modules", "/w/web/node_modules", "advice"), rec("temp-files", "/w/web/tmp"), rec("node-modules", "/w/web/x"),
  ]],
  ["win32", [rec("unreal-intermediate", "C:\\w\\game\\Intermediate"), rec("unreal-saved-junk", "C:\\w\\game\\Saved\\Crashes"), rec("cargo-target", "C:\\w\\game\\target")]],
] as const) {
  const asked: string[] = [];
  const probe = {
    list: async (d: string) => (asked.push(`list ${d}`), folders[d]?.names ?? []),
    git: async (d: string) => (asked.push(`git ${d}`), folders[d]?.git ?? "unknown"),
  };
  const r = await checkDevArtifacts(recs as never, probe, { plat } as never);
  add("check", { plat, recs, folders }, { kept: r.recs.map((x) => ({ id: x.id, project: x.project ?? null })), withheld: r.withheld.map((w) => ({ path: w.path, project: w.project })), asked });
}
add("kinds", null, Object.keys(DEV_KINDS));

const names = [
  "", "AMD Ryzen 9 9950X 16-Core Processor", "AMD Ryzen 9 9950X3D", "AMD Ryzen 7 7800X3D 8-Core Processor", "AMD Ryzen 7 7700X", "AMD Ryzen 5 5600X", "AMD Ryzen 5 3600", "AMD Ryzen 7 8700G", "amd ryzen 7 9800x3d",
  "AMD Ryzen 7 7840HS w/ Radeon", "AMD Ryzen 9 7945HX3D", "AMD Ryzen 5 7520U", "AMD Ryzen AI 9 HX 370", "Intel(R) Core(TM) i9-14900K", "13th Gen Intel(R) Core(TM) i7-13700H", "12th Gen Intel(R) Core(TM) i5-1235U",
  "Intel(R) Core(TM) i7-12700", "Intel(R) Core(TM) i7-11700K", "Intel(R) Core(TM) i9-10900K", "Intel(R) Core(TM) Ultra 9 285K", "Intel(R) Core(TM) Ultra 7 155H", "Intel Core Ultra 5 245KF", "Intel(R) Core(TM) i7-1165G7",
  "Apple M3", "xi7-13700", "Ryzen\u00a09\u00a09950X", "Ryzen 7 5800HX", "Ryzen 7 5700C", "Ryzen 7 5700Cx",
];
for (const name of names) add("temp", name, cpuTempLimits(name));
const settings: CpuSafetyConfig[] = [
  { guard: {} as never, cpuPool: {} },
  { guard: { maxCpuPercent: 0, maxCpuTemp: 0 } as never, cpuPool: { pinCcd: false } },
  { guard: { maxCpuPercent: 50, maxCpuTemp: 70 } as never, cpuPool: { pinCcd: true } },
  { guard: { maxCpuTemp: 100 } as never, cpuPool: {} },
  { guard: { maxCpuPercent: 0, resumeCpuTemp: 0 } as never, cpuPool: { pinCcd: false } },
];
for (const c of settings) {
  const input = structuredClone(c);
  add("safety", input, { changed: migrateCpuSafety(c), after: c });
}
writeGolden("dev-projects", cases);
