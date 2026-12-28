/** Golden cases for media_small.rs (MD3.2): image-progress.ts and lipsync.ts. Made-up data only. */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ImageProgress, imageJobKey } from "../../../packages/core/src/image-progress.js";
import { installScript, LipSync, parseLipCheck } from "../../../packages/core/src/lipsync.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });

const k = "abcdefgh";
for (const raw of [null, "", "1234567", k, "a".repeat(64), "a".repeat(65), "has space1", "a-b_c-d_9", "אבגדהוזח", `${k}\n`, [k, "x"], ["x", k], [], 12345678, { a: 1 }]) add("key", raw, imageJobKey(raw));

type Op = ["set", string, Record<string, unknown>, number] | ["get", string, number] | ["done", string];
const many: Op[] = Array.from({ length: 66 }, (_, i): Op => ["set", `request-${i}`, { step: i }, 1000 + i]);
const runs: Op[][] = [
  [["get", k, 0], ["set", "short", { step: 1 }, 0], ["get", "short", 0], ["set", k, { step: 1, steps: 4, preview: "a" }, 0], ["set", k, { phase: "x", step: 2 }, 5], ["get", k, 600_005], ["get", k, 600_006], ["set", k, { step: 3 }, 700_000], ["done", k], ["get", k, 700_000], ["done", "nothing-here"]],
  [...many, ["get", "request-0", 2000], ["get", "request-1", 2000], ["get", "request-2", 2000], ["get", "request-65", 2000]],
  [...many.slice(0, 64), ["set", "request-0", { step: 99 }, 1100], ["set", "one-more-key", { device: "Laptop" }, 1101], ["get", "request-0", 1101], ["get", "request-1", 1101]],
  [["set", "request-a", { step: 1 }, 0], ["set", "request-b", { step: 2 }, 300_000], ["set", "request-c", { step: 3 }, 600_001], ["get", "request-a", 600_001], ["get", "request-b", 900_000], ["get", "request-b", 900_001]],
];
for (const ops of runs) {
  let now = 0;
  const p = new ImageProgress(() => now);
  const out = ops.map((op) => {
    if (op[0] === "done") return (p.done(op[1]), null);
    if (op[0] === "set") return ((now = op[3]), p.set(op[1], op[2] as never), null);
    now = op[2];
    return p.get(op[1]) ?? null;
  });
  add("progress", ops, out);
}

const lines = [
  "", "ready", '{"lipcheck":{"moving":true,"vsClip":12.5,"between":3,"frames":40}}', 'log: {"lipcheck": {"moving":true}}', 'log: {"lipcheck":{"moving":"yes","vsClip":"9","frames":1e999}}  \r',
  '{"lipcheck":null}', '{"lipcheck":false}', '{"lipcheck":0}', '{"lipcheck":""}', '{"lipcheck":5}', '{"lipcheck":[]}', '{"lipcheck":{}}', '{"lipcheck":{"moving":true}} trailing', '{"lipcheck":{"moving":true}', '{"lipcheck":{"frames":1},"lipcheck":{"frames":2,"frames":3}}', '{"other":1} {"lipcheck":{"between":-0.5}}',
];
for (const line of lines) add("check", line, parseLipCheck(line, 77));
for (const dir of ["/data/engines/lipsync", "/made up/o'brien's/lipsync", "/חדש/lipsync"]) add("script", dir, installScript(dir));

// The status and the saved settings, through the class, on a made-up folder.
const platform = process.platform;
const root = mkdtempSync(join(tmpdir(), "lip-"));
const settingsOf = (dir: string) => readFileSync(join(dir, "settings.json"), "utf8");
const saved: unknown[] = [{}, { enabled: true, cable: "CABLE In", mic: "Mic 1", extra: 1 }, { enabled: 0, cable: "", mic: null }, { enabled: "no", mic: 5 }];
const changes: unknown[] = [{}, { enabled: true }, { enabled: false, mic: "", cable: "" }, { mic: "x".repeat(130), cable: "שלום".repeat(40) }, { cable: "B", enabled: "true", mic: 3 }, { mic: "M" }];
let n = 0;
for (const settings of saved)
  for (const change of changes) {
    const dir = join(root, String(n++));
    mkdirSync(dir);
    writeFileSync(join(dir, "settings.json"), JSON.stringify(settings));
    await new LipSync(dir, () => undefined, "", async () => 0).set(change as never);
    add("settings", { settings, change }, JSON.parse(settingsOf(dir)));
  }
for (const windows of [true, false])
  for (const gpu of [0, 7.9, 8, 24, null])
    for (const script of [true, false]) {
      const dir = join(root, String(n++));
      const installed = gpu === 24;
      const settings = saved[n % saved.length];
      mkdirSync(join(dir, "MuseTalk", ".venv", "Scripts"), { recursive: true });
      writeFileSync(join(dir, "settings.json"), JSON.stringify(settings));
      if (installed) writeFileSync(join(dir, "ready"), "ok");
      if (installed || gpu === 8) writeFileSync(join(dir, "MuseTalk", ".venv", "Scripts", "python.exe"), "");
      Object.defineProperty(process, "platform", { value: windows ? "win32" : "linux" });
      const lip = new LipSync(dir, () => (script ? "kesher_lipsync.py" : undefined), "", async () => (gpu === null ? Promise.reject(new Error("no card")) : gpu));
      add("status", { windows, gpu: gpu ?? 0, script, installed, settings }, await lip.status());
      Object.defineProperty(process, "platform", { value: platform });
    }
rmSync(root, { recursive: true, force: true });
writeGolden("media-small", cases);
