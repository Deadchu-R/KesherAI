// Writes idea-process.json by running the TypeScript `Ideas` with a fake model and speech. The text helpers other ports
// own are recorded call by call. Run from the root (it makes two temporary modules beside ideas.ts and deletes them):
// node --conditions=source --import tsx apps/kesherd/crates/kesher-core/tests/fixtures/idea-process.gen.mjs
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import crypto from "node:crypto";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

let ids = 0;
crypto.randomUUID = () => `id-${++ids}`;
syncBuiltinESMExports();
let clock = 1_900_000_000_000;
Date.now = () => clock;

const src = resolve("packages/core/src");
const proxy = join(src, "__gen_helpers.ts");
const copy = join(src, "__gen_ideas.ts");
const wrap = (name, from) => `export const ${name} = (...a) => { const before = globalThis.ids(); const out = ${from}.${name}(...a); globalThis.helpers.push([${JSON.stringify(name)}, JSON.stringify(a.filter((x) => typeof x !== "function")), JSON.stringify(out ?? null), globalThis.ids() - before]); return out; };`;
writeFileSync(proxy, ['import * as s from "@kesher/shared";', 'import * as l from "./lang-detect.js";', 'export * from "@kesher/shared";',
  ...["splitTranscript", "peekIdeas", "cleanIdeas", "jsonIn", "fallbackDirections", "ideaQuery"].map((n) => wrap(n, "s")),
  ...["trimLoops", "looksLikeGarbage"].map((n) => wrap(n, "l"))].join("\n"));
writeFileSync(copy, readFileSync(join(src, "ideas.ts"), "utf8").replace('from "@kesher/shared"', 'from "./__gen_helpers.js"').replace('from "./lang-detect.js"', 'from "./__gen_helpers.js"'));
globalThis.ids = () => ids;

const root = mkdtempSync(join(tmpdir(), "idea-process-"));
const cases = [];
try {
  const { Ideas } = await import(pathToFileURL(copy).href);
  const run = async (name, o) => {
    const { op = "start", start, session, level, redo, lines, ideaId, answers = [], heard, hits = [], projects = ["Kesher", "בית"], audio = false } = o;
    const dir = join(root, name, "ideas");
    mkdirSync(dir, { recursive: true });
    if (session) writeFileSync(join(dir, `${session.id}.json`), JSON.stringify(session, null, 1));
    const upload = join(root, name, "up.m4a");
    writeFileSync(upload, "xyz");
    ids = 0;
    clock = 1_900_000_000_000;
    globalThis.helpers = [];
    const asks = [], heardAs = [], searches = [], marks = [], writes = [];
    const queue = [...answers];
    const kept = { bytes: 3, t: 1_899_999_000_000, path: "/data/kept.m4a" };
    const deps = {
      ask: async (system, user, _m, onText, strong) => {
        asks.push([system, user, !!onText, !!strong]);
        clock += 1000;
        const a = queue.shift() ?? "";
        if (a.error) throw new Error(a.error);
        if (onText) for (let i = 0; i < a.length; i += Math.ceil(a.length / 3)) onText(a.slice(i, i + Math.ceil(a.length / 3)));
        return a;
      },
      transcribe: async (_file, lang, language) => {
        heardAs.push([lang ?? null, language ?? null]);
        clock += 20_000;
        if (heard.error) throw new Error(heard.error);
        return heard;
      },
      projects: () => projects,
      search: async (q) => {
        searches.push(q);
        return hits;
      },
      ...(audio ? { audio: { find: async () => kept, adopt: async () => kept.path }, audioPolicy: () => ({ mode: "days", days: 7, capBytes: 1000 }) } : {}),
    };
    const ideas = new Ideas(dir, deps);
    const set = ideas.live.set.bind(ideas.live);
    ideas.live.set = (k, v) => (marks.push(JSON.stringify(v)), set(k, v));
    const save = ideas.save.bind(ideas);
    ideas.save = async (s) => {
      const { progress: _p, recording: _r, ...onDisk } = s;
      writes.push(JSON.stringify(onDisk, null, 1));
      await save(s);
    };
    const process_ = ideas.process.bind(ideas);
    let job = null, finished;
    ideas.process = (...a) => {
      job = { file: a[1] === undefined ? null : a[1] === upload ? "/data/up.m4a" : a[1], keepAudio: !!a[4]?.keepAudio };
      return (finished = process_(...a));
    };
    let result = null, error = null, started = null;
    try {
      if (op === "start") {
        started = JSON.stringify(await ideas.start({ ...start, ...(start.file ? { file: upload } : {}) }));
        result = JSON.stringify(await finished);
      } else if (op === "process") {
        result = JSON.stringify(await ideas.process(session.id, redo ? "/data/kept.m4a" : undefined, level, undefined, redo ? { keepAudio: true, redo } : {}));
      } else result = JSON.stringify(await ideas.split(session.id, ideaId, lines));
    } catch (e) {
      error = { status: e.statusCode ?? null, message: e.message };
    }
    cases.push({ name, op, start: start ?? null, session: session ? JSON.stringify(session, null, 1) : null, id: session?.id ?? "id-1", level: level ?? 1, redo: redo ?? null, lines: lines ?? [], ideaId: ideaId ?? null, answers, heard: heard ?? null, hits, projects, audio, result, error, started, job, asks, heardAs, searches, marks, writes, helpers: globalThis.helpers });
  };

  const json = (ideas) => JSON.stringify(ideas);
  const one = (title, more = {}) => ({ title, prompt: `${title} and how to build it well`, kind: "idea", verdict: "good", why: "w", audience: "a", ...more });
  const he = "אני חושב על אפליקציה שמזכירה לי להשקות את העציצים בבית ואולי גם לקנות דשן";
  const three = json([one("Plant reminder"), one("Shopping list", { kind: "task" }), one("Why fertiliser", { kind: "question" })]);
  const talk = "I keep thinking about an application that reminds me to water the plants at home and buy fertiliser too";
  const hits = [{ id: "c1", title: "Old chat", snippet: "plants ".repeat(80), score: 10 }, { id: "c2", title: "Other", snippet: "s", score: 7 }, { id: "c3", title: "Weak", snippet: "s", score: 1 }];

  await run("text", { start: { text: talk }, answers: [three, json([{ i: 0, tried: true, note: " did it " }, { i: "1", tried: false }, { i: 9, tried: true }])], hits });
  await run("text-few-then-creative", { start: { text: talk, incognito: true, seconds: 2.5 }, answers: [json([one("A")]), json([one("A"), one("B")])] });
  await run("hebrew-asked-again", { start: { text: he }, answers: [three, json([one("השקיית עציצים"), one("רשימת קניות לדשן"), one("למה דשן")])] });
  await run("file", { start: { file: true, seconds: 40, lang: "he-IL" }, heard: { text: talk, language: "en" }, answers: [three] });
  await run("file-kept", { start: { file: true, seconds: 10 }, heard: talk, answers: [three], audio: true });
  await run("file-fails", { start: { file: true }, heard: { error: "POST http://x.invalid/v1 returned 503" }, answers: [] });
  await run("file-looped", { start: { file: true }, heard: "Gracias. ".repeat(20), answers: [] });
  await run("model-fails", { start: { text: talk }, answers: [{ error: "quota reached" }] });
  await run("directions", { start: { text: talk }, answers: ["[]", "nothing", json({ summary: "  plants  ", directions: [one("Direction", { quote: "water the plants" })] })] });
  await run("directions-no-summary", { start: { text: talk }, answers: ["[]", "[]", json({ directions: [one("Direction")] })] });
  await run("local-directions", { start: { text: talk }, answers: ["[]", "[]", { error: "down" }] });

  const old = { ...one("Plant reminder"), id: "i1", projects: ["Kesher"], tried: "no", quote: "water the plants", research: { conversationId: "r" }, note: "n.md", task: "t" };
  const session = { id: "s1", t: 7, seconds: 3, status: "sorting", transcript: talk, ideas: [old], depth: 3, summary: "before", deeperError: "x" };
  await run("challenge", { op: "process", session, level: 4, answers: [json([one("plant reminder"), one("Sensor")])] });
  await run("deeper-fails", { op: "process", session, level: 2, answers: [{ error: "fetch failed" }] });
  await run("level-three", { op: "process", session, level: 3, answers: [three, json([one("Fourth")])] });
  const redo = { language: "he", snapshot: session, keep: [old] };
  await run("redo", { op: "process", session: { ...session, status: "transcribing" }, level: 1, redo, heard: talk, answers: [three, "[]"], audio: true });
  await run("redo-fails", { op: "process", session: { ...session, status: "transcribing" }, level: 1, redo, heard: { error: "no engine" }, audio: true });

  const done = { ...session, status: "done" };
  await run("split-lines", { op: "split", session: done, ideaId: "i1", lines: ["  first   part ", "", "second\npart"] });
  await run("split-model", { op: "split", session: done, ideaId: "i1", answers: [json([one("Left"), one("Right")])] });
  await run("split-one", { op: "split", session: done, ideaId: "i1", lines: ["only"], answers: [json([one("Left")])] });
  await run("split-missing", { op: "split", session: done, ideaId: "nope" });
} finally {
  rmSync(proxy, { force: true });
  rmSync(copy, { force: true });
  rmSync(root, { recursive: true, force: true });
}
const out = "apps/kesherd/crates/kesher-core/tests/fixtures/idea-process.json";
if (existsSync(out) && !process.argv.includes("--write")) throw new Error(`${out} exists; pass --write to record again`);
writeFileSync(out, `${JSON.stringify({ cases })}\n`);
