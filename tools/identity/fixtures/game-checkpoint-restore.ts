/**
 * GE4.1 (docs/RUST_TASKS.md): a recording of what restoring a game checkpoint writes and removes, inside the project
 * and never outside it, as the TypeScript does it today. Made-up files in temporary folders; no engine or project.
 *
 * Writes `game-checkpoint-restore.jsonl`; `packages/core/src/game-checkpoints.scenarios.test.ts` holds it to the
 * TypeScript. (`game-checkpoints.ts` here is the library's own recording.) One line per case, with every file of the
 * project and of the folder beside it after each step. Links are folder links (a junction on Windows), which need no
 * special rights.
 * Regenerate: `node --conditions=source --import tsx tools/identity/fixtures/game-checkpoint-restore.ts`.
 *
 * Host calls (what a port of this part must be given):
 * - Files: read, copy, write-then-rename, remove one file (never a folder), make folders.
 * - `lstat` (is it a link or a junction) and `realpath` (where the nearest folder that exists really is).
 * - SHA-256 of the kept bytes; a random id; the clock (a checkpoint's time, and age when pruning).
 * - Routes: whether Unreal is connected and which project it has open.
 */
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile, lstat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import Fastify from "../../../packages/core/node_modules/fastify/fastify.js";
import { GameCheckpoints, insideProject, type CaptureMeta, type GameCheckpoint } from "../../../packages/core/src/game-checkpoints.js";
import { gamesRoutes } from "../../../packages/core/src/routes/games.js";
import type { KesherServices } from "../../../packages/core/src/services.js";
import { writeGolden } from "../golden.mjs";

type Obj = Record<string, unknown>;

let root = "";
let made = 0;

async function put(file: string, text: string) {
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, text);
}

/** Every file under a folder; a link is listed, not followed. */
async function tree(dir: string, at = ""): Promise<Obj> {
  const out: Obj = {};
  for (const name of (await readdir(join(dir, at))).sort()) {
    const rel = at ? `${at}/${name}` : name;
    const st = await lstat(join(dir, rel));
    if (st.isSymbolicLink()) out[rel] = "(link)";
    else if (st.isDirectory()) Object.assign(out, await tree(dir, rel));
    else out[rel] = await readFile(join(dir, rel), "utf8");
  }
  return out;
}

async function world() {
  const base = join(root, String(++made));
  const project = join(base, "example");
  const outside = join(base, "outside");
  const store = join(base, "store");
  await put(join(project, "Assets", "Player.cs"), "before");
  await put(join(outside, "keep.txt"), "outside");
  const cps = new GameCheckpoints(() => store);
  const meta: CaptureMeta = { engine: "unity", project, name: "example", source: "chat", label: "change the player", group: "turn-1" };
  const state = async () => ({ project: await tree(project), outside: await tree(outside) });
  /** The index as a person or another program could leave it. */
  const edit = async (files: GameCheckpoint["files"]) => {
    const index = JSON.parse(await readFile(join(store, "index.json"), "utf8")) as GameCheckpoint[];
    index[0]!.files = files;
    await writeFile(join(store, "index.json"), JSON.stringify(index));
  };
  const link = async (rel: string) => {
    await rm(join(project, rel), { recursive: true, force: true });
    await symlink(outside, join(project, rel), "junction");
  };
  return { base, project, outside, store, cps, meta, state, edit, link };
}

const files = (cp?: GameCheckpoint) => cp?.files.map((f) => ({ rel: f.rel, size: f.size, kept: !!f.blob, ...(f.skipped ? { skipped: true } : {}) })) ?? null;
const attempt = async (fn: () => Promise<unknown>): Promise<Obj> => {
  try {
    return { out: await fn() };
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    return { refused: code ? code : (e as Error).message };
  }
};
const restore = (cps: GameCheckpoints, id: string) =>
  attempt(async () => {
    const r = await cps.restore(id);
    return { restored: r.restored, skipped: r.skipped, before: files(r.before) };
  });

async function places(): Promise<Obj> {
  const w = await world();
  const asked = ["Assets/Player.cs", "Assets/../Assets/Player.cs", "..", ".", "", "../outside/keep.txt", "Assets/../../outside/keep.txt", "../example-2/x", "..name", "a/..b", join(w.outside, "keep.txt")];
  const out = asked.map((file) => {
    try {
      return { file, rel: insideProject(w.project, file).rel };
    } catch (e) {
      return { file, refused: (e as Error).message };
    }
  });
  return { case: "which places are inside the project", asked: out };
}

async function plain(): Promise<Obj> {
  const w = await world();
  const taken = await w.cps.capture(w.meta, ["Assets/Player.cs", "Assets/New.cs", "../outside/keep.txt", join(w.outside, "keep.txt")]);
  const none = await w.cps.capture({ ...w.meta, group: "turn-2" }, ["../outside/keep.txt"]);
  await put(join(w.project, "Assets", "Player.cs"), "after");
  await put(join(w.project, "Assets", "New.cs"), "made");
  await put(join(w.project, "Assets", "Other.cs"), "not touched by the chat");
  const changed = await w.state();
  const first = await w.cps.restore(taken!.checkpoint.id);
  const back = await w.state();
  const undo = await restore(w.cps, first.before!.id);
  const again = await w.state();
  return {
    case: "a restore puts back and removes only the checkpoint's own files, and can be undone",
    taken: files(taken!.checkpoint),
    onlyOutsideFiles: none ?? null,
    changed,
    restore: { restored: first.restored, skipped: first.skipped, before: files(first.before) },
    after: back,
    undo,
    afterUndo: again,
    unknown: await restore(w.cps, "none"),
  };
}

async function linkedFolder(): Promise<Obj> {
  const w = await world();
  await put(join(w.project, "Assets", "Sub", "keep.txt"), "inside");
  const cp = (await w.cps.capture(w.meta, ["Assets/Sub/keep.txt", "Assets/Sub/made.txt", "Assets/Player.cs"]))!.checkpoint;
  await put(join(w.outside, "made.txt"), "outside too");
  await put(join(w.project, "Assets", "Player.cs"), "after");
  await w.link("Assets/Sub");
  const compare = await attempt(() => w.cps.compare(cp.id, "Assets/Sub/keep.txt"));
  const result = await restore(w.cps, cp.id);
  const through = (await w.cps.capture({ ...w.meta, group: "turn-2" }, ["Assets/Sub/keep.txt"]))!.checkpoint;
  return { case: "a folder became a link out of the project after the checkpoint", compare, restore: result, after: await w.state(), captureThroughTheLink: files(through) };
}

async function linkedFile(): Promise<Obj> {
  const w = await world();
  const cp = (await w.cps.capture(w.meta, ["Assets/Player.cs"]))!.checkpoint;
  await w.link("Assets/Player.cs");
  return { case: "the file's own place became a link", compare: await attempt(() => w.cps.compare(cp.id, "Assets/Player.cs")), restore: await restore(w.cps, cp.id), after: await w.state() };
}

async function folderThere(): Promise<Obj> {
  const w = await world();
  const cp = (await w.cps.capture(w.meta, ["Assets/New"]))!.checkpoint;
  await put(join(w.project, "Assets", "New", "work.txt"), "work");
  return { case: "a folder now stands where no file was: not removed", restore: await restore(w.cps, cp.id), after: await w.state() };
}

async function edited(): Promise<Obj> {
  const cases: Obj[] = [];
  const hex = "0".repeat(64);
  const tries: Array<[string, (w: Awaited<ReturnType<typeof world>>) => GameCheckpoint["files"]]> = [
    ["a path that climbs out, to be removed", () => [{ rel: "../outside/keep.txt", size: 0 }]],
    ["a full path elsewhere, to be removed", (w) => [{ rel: join(w.outside, "keep.txt"), size: 0 }]],
    ["a good file, then a path that climbs out", () => [{ rel: "Assets/Player.cs", size: 6, blob: hex }, { rel: "Assets/Made.cs", size: 0 }, { rel: "../outside/keep.txt", size: 0 }]],
    ["a content id that is a path", () => [{ rel: "Assets/Player.cs", size: 7, blob: "../../../outside/keep.txt" }]],
    ["a content that is gone", () => [{ rel: "Assets/Player.cs", size: 7, blob: hex }]],
    ["a file marked too big", () => [{ rel: "Assets/Player.cs", size: 7, skipped: true }]],
  ];
  for (const [why, change] of tries) {
    const w = await world();
    const cp = (await w.cps.capture(w.meta, ["Assets/Player.cs"]))!.checkpoint;
    await put(join(w.project, "Assets", "Made.cs"), "made");
    await w.edit(change(w));
    cases.push({ why, restore: await restore(w.cps, cp.id), after: await w.state() });
  }
  return { case: "an index that was edited", cases };
}

async function routes(): Promise<Obj> {
  const w = await world();
  await put(join(w.project, "Content", "a.uasset"), "asset");
  const cp = (await w.cps.capture({ ...w.meta, engine: "unreal" }, ["Content/a.uasset", "Assets/Player.cs"]))!.checkpoint;
  await put(join(w.project, "Assets", "Player.cs"), "after");
  const unreal = { connected: false, projectFile: join(w.project, "example.uproject") };
  const config = { gameCheckpoints: { days: 30, maxMB: 4096 }, kesherd: { enabled: false } };
  const app = Fastify();
  await gamesRoutes(app, { gameCheckpoints: w.cps, unreal, unity: {}, godot: {}, config, paths: { root: w.base }, saveConfig: async () => undefined } as unknown as KesherServices);
  const steps: Obj[] = [];
  const send = async (why: string, method: "GET" | "POST" | "PUT", url: string, payload?: Obj) => {
    const res = await app.inject({ method, url: url.replace("ID", cp.id), ...(payload ? { payload } : {}) });
    const reply = res.json() as Obj;
    if (typeof reply.before === "string") reply.before = "ID";
    steps.push({ why, method, url, ...(payload ? { body: payload } : {}), status: res.statusCode, reply, player: await readFile(join(w.project, "Assets", "Player.cs"), "utf8") });
  };
  await send("an unknown checkpoint", "POST", "/api/games/checkpoints/none/restore");
  unreal.connected = true;
  await send("Unreal has this project open", "POST", "/api/games/checkpoints/ID/restore");
  unreal.connected = false;
  await send("a diff of a file it does not hold", "GET", "/api/games/checkpoints/ID/diff?path=..%2Foutside%2Fkeep.txt");
  await send("restored", "POST", "/api/games/checkpoints/ID/restore");
  await send("limits out of range", "PUT", "/api/games/checkpoints/settings", { days: 0, maxMB: 10 });
  await app.close();
  return { case: "the restore routes", steps };
}

/** The diff route's answers: what the file held at the checkpoint against what it holds now. */
async function diffs(): Promise<Obj> {
  const w = await world();
  const changes: Array<[rel: string, before: string | null, now: string | null]> = [
    ["Assets/changed.cs", "a\nb\nc\n", "a\nB\nc\n"],
    ["Assets/added.cs", null, "made\n"],
    ["Assets/removed.cs", "gone\n", null],
    ["Assets/same.cs", "same\n", "same\n"],
    ["Assets/no-last-break.cs", "x\r\ny", "x\r\nz"],
    ["Assets/שלום.cs", "אחד\n", "שתיים\n"],
    ["Assets/data.bin", "x\u0000y", "x\u0000z"],
    ["Assets/big.txt", "small\n", "x".repeat(1024 * 1024 + 1)],
    ["Assets/long.txt", "", "line\n".repeat(50_000)],
  ];
  for (const [rel, before] of changes) if (before !== null) await put(join(w.project, rel), before);
  const cp = (await w.cps.capture(w.meta, changes.map(([rel]) => rel)))!.checkpoint;
  for (const [rel, , now] of changes) {
    if (now === null) await rm(join(w.project, rel));
    else await put(join(w.project, rel), now);
  }
  const app = Fastify();
  await gamesRoutes(app, { gameCheckpoints: w.cps, unreal: {}, unity: {}, godot: {}, config: {}, paths: { root: w.base }, saveConfig: async () => undefined } as unknown as KesherServices);
  const asked: Obj[] = [];
  for (const [rel, before, now] of [...changes, ["Assets/none.cs", null, null] as const]) {
    const res = await app.inject({ method: "GET", url: `/api/games/checkpoints/${cp.id}/diff?path=${encodeURIComponent(rel)}` });
    const reply = res.json() as Obj;
    // The cut-off diff is long: its length and its end say enough.
    if (typeof reply.diff === "string" && reply.diff.length > 2000) reply.diff = { length: reply.diff.length, end: reply.diff.slice(-40) };
    // The long contents are not written out: the Rust test makes them again.
    asked.push({ rel, ...(rel.endsWith("big.txt") || rel.endsWith("long.txt") ? {} : { before, now }), status: res.statusCode, reply });
  }
  await app.close();
  return { case: "the diff route", asked };
}

async function main(): Promise<void> {
  root = await mkdtemp(join(tmpdir(), "checkpoint-scenarios-"));
  const lines = [await places(), await plain(), await linkedFolder(), await linkedFile(), await folderThere(), await edited(), await routes(), await diffs()];
  /** A temporary folder's name never reaches the recording; its parts are joined with "/". */
  const clean = (v: unknown): unknown => {
    if (typeof v === "string") return v.includes(root) ? v.replaceAll(root, "ROOT").replaceAll("\\", "/") : v;
    if (Array.isArray(v)) return v.map(clean);
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, clean(x)]));
    return v;
  };
  writeGolden("game-checkpoint-restore", lines.map((l) => clean(l) as Obj));
  await rm(root, { recursive: true, force: true, maxRetries: 5 });
}
await main();
process.exit(0);
