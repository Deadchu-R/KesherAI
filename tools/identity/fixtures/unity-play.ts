/** Golden cases for unity_play.rs (GE2.2): unity-play.ts. Made-up data only. */
import { join } from "node:path";
import { parsePlayFile, unityInPlay } from "../../../packages/core/src/unity-play.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });

const on = '{"event":"play","on":true}';
const off = '{"event":"play","on":false}';
for (const text of [on, off, "", "{", "null", "7", "[]", '"play"', '{"event":"play","on":"true"}', '{"event":"stop","on":true}', '{"on":true}', '{"event":"play","on":false,"on":true}', '{"event":"x","event":"play","on":true,"more":1}', ` \n${on}\r\n`, `\ufeff${on}`, `${on},`, "{event:'play'}"]) add("parse", text, parsePlayFile(text));

type P = { name: string; text: string | null; lock: boolean };
type Run = { projects: P[]; processes: { projects: string[]; unnamed: boolean } | null };
const p = (name: string, text: string | null, lock: boolean): P => ({ name, text, lock });
const runs: Run[] = [
  { projects: [], processes: null },
  { projects: [p("a", null, true), p("b", off, true)], processes: null },
  { projects: [p("a", on, false)], processes: null },
  { projects: [p("a", on, true)], processes: null },
  { projects: [p("a", on, true)], processes: { projects: [], unnamed: false } },
  { projects: [p("a", on, true)], processes: { projects: [], unnamed: true } },
  { projects: [p("a", on, true)], processes: { projects: ["/example/b"], unnamed: false } },
  { projects: [p("a", on, true), p("b", on, true)], processes: { projects: ["/example/b"], unnamed: false } },
  { projects: [p("a", on, true)], processes: { projects: ["/example/a/"], unnamed: false } },
  { projects: [p("a", "", true), p("b", on, false), p("c", on, true)], processes: null },
];
for (const r of runs) {
  const asked: string[] = [];
  const find = (project: string) => r.projects.find((x) => `/example/${x.name}` === project)!;
  const out = await unityInPlay(r.projects.map((x) => `/example/${x.name}`), {
    read: async (f) => {
      const x = r.projects.find((y) => join(`/example/${y.name}`, "Temp", "KesherPlay.json") === f)!;
      asked.push(`read ${x.name}`);
      return x.text ?? undefined;
    },
    lockfile: (project) => (asked.push(`lock ${find(project).name}`), find(project).lock),
    processes: async () => (asked.push("processes"), r.processes ?? undefined),
  });
  add("play", r, { asked, out });
}
writeGolden("unity-play", cases);
