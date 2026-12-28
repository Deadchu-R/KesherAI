/**
 * GE2.1 (docs/RUST_TASKS.md): a recording of the Unity link, the moves queued for Unity and the asset files written
 * into a project, as the TypeScript does them today. A real socket on 127.0.0.1 with a fake editor, and made-up
 * projects in temporary folders; no engine.
 *
 * Writes `unity-link.jsonl`; `packages/core/src/unity-link.scenarios.test.ts` holds it to the TypeScript. One line per
 * part: `link` (who may connect, states, commands and answers, waiting until ready), `moves` (`pending-moves.json`) and
 * `assets` (files and their `.meta`). The temporary folder reads as `ROOT`, the link's secret is only checked. The
 * scripts and the scene reading are in `unity-live.ts` and `unity-scene.ts`.
 * Regenerate: `node --conditions=source --import tsx tools/identity/fixtures/unity-link.ts`.
 *
 * Host calls (what a port of this part must be given):
 * - A listener on 127.0.0.1, the peer's address, lines in and out, closing; time limits (hello, a command).
 * - Random bytes (the token), a constant-time comparison.
 * - Files: the project's `Temp/kesher_ready.json`, `KesherAI/pending-moves.json` (written aside, then renamed), the
 *   assets with their `.meta`; links are not followed for assets.
 * - The checkpoint before a write (not part of this recording).
 */
import { once } from "node:events";
import { connect, type Socket } from "node:net";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { queueUnityMoves } from "../../../packages/core/src/routes/unity-scene.js";
import { writeUnityAsset } from "../../../packages/core/src/unity-asset-write.js";
import { isLoopback, MAX_LINE, readReadyFile, tokenMatches, UnityLink } from "../../../packages/core/src/unity-link.js";
import { writeGolden } from "../golden.mjs";

type Obj = Record<string, unknown>;

const root = await mkdtemp(join(tmpdir(), "unity-link-"));
const attempt = async (fn: () => unknown): Promise<unknown> => {
  try {
    return { ok: (await fn()) ?? null };
  } catch (e) {
    return { refused: (e as Error).message };
  }
};
const wait = (ms = 80) => new Promise((r) => setTimeout(r, ms));
const clean = (v: unknown) => JSON.parse(JSON.stringify(v, (_k, x: unknown) => (typeof x === "string" && x.includes(root) ? x.replaceAll(root, "ROOT").replaceAll("\\", "/") : x))) as unknown;

// --- the link -------------------------------------------------------------------------------------------------------

const project = join(root, "Example");
await mkdir(join(project, "Temp"), { recursive: true });
const unity = new UnityLink();
const port = await unity.start();

/** A fake editor: what it was sent, and whether it was closed. */
async function editor() {
  const socket: Socket = connect(port, "127.0.0.1");
  const got: unknown[] = [];
  let buffer = "";
  let closed = false;
  socket.on("data", (d) => {
    buffer += String(d);
    for (let at; (at = buffer.indexOf("\n")) >= 0; buffer = buffer.slice(at + 1)) got.push(JSON.parse(buffer.slice(0, at)));
  });
  socket.on("close", () => (closed = true));
  socket.on("error", () => undefined);
  await once(socket, "connect");
  const say = async (v: unknown) => {
    socket.write(typeof v === "string" ? v : `${JSON.stringify(v)}\n`);
    await wait();
  };
  return { socket, say, got: () => got.splice(0), closed: () => closed };
}
const hello = (over: Obj = {}) => ({ type: "hello", token: unity.token, project, version: "0.2.9", ...over });
const now = () => unity.status(project);

const link: Obj = { t: "link", token: /^[0-9a-f]{48}$/.test(unity.token) ? "(24 random bytes, hex)" : "(another shape)", sameOnSecondStart: (await unity.start()) === port };
link.loopback = ["127.0.0.1", "127.8.8.8", "::1", "::ffff:127.0.0.1", "192.0.2.1", "::ffff:192.0.2.1", ""].map((a) => [a, isLoopback(a || undefined)]);
link.tokens = [tokenMatches("abc", "abc"), tokenMatches("abc", "abd"), tokenMatches("abc", "ab"), tokenMatches("abc", 3)];
const refused: Obj = {};
for (const [name, line] of [
  ["wrongToken", hello({ token: "0".repeat(48) })],
  ["noProject", hello({ project: "" })],
  ["stateFirst", { type: "state", state: "ready" }],
  ["notJson", "nonsense\n"],
  ["tooLong", "x".repeat(MAX_LINE + 1)],
] as const) {
  const e = await editor();
  await e.say(line);
  for (let n = 0; n < 300 && !e.closed(); n++) await wait(10);
  refused[name] = { closed: e.closed(), connected: unity.connected(project) };
}
{
  const e = await editor();
  await wait(4000);
  const stillOpen = !e.closed();
  for (let n = 0; n < 500 && !e.closed(); n++) await wait(10);
  refused.silentForFiveSeconds = { openAfterFour: stillOpen, closed: e.closed() };
}
link.refused = refused;
link.notConnected = await attempt(() => unity.send(project, "eval"));
const first = await editor();
await first.say("\r\n");
await first.say(hello());
link.connected = { closed: first.closed(), status: now(), busy: unity.busyCount() };
await first.say({ type: "state", state: "compiling" });
link.compiling = { status: now(), busy: unity.busyCount() };
await first.say({ type: "state", state: "compiling", errors: Array.from({ length: 51 }, (_, i) => ({ message: `made-up ${i}` })) });
link.errorsKept = now().errors.length;
await first.say({ type: "state", state: "unknown" });
const ready = attempt(() => unity.waitReady(project, { timeoutMs: 3000 }));
await first.say({ type: "state", state: "ready", errors: [] });
link.waited = await ready;
link.alreadyReady = await attempt(() => unity.waitReady(project));
link.waitForTheNextOne = await attempt(() => unity.waitReady(project, { after: 1, timeoutMs: 100 }));

const command = async (answer: (id: number) => unknown[], timeoutMs = 2000) => {
  const result = attempt(() => unity.send(project, "eval", { code: "1", id: 99, type: "other" }, timeoutMs));
  await wait();
  const sent = first.got();
  for (const a of answer((sent[0] as { id: number }).id)) await first.say(a);
  return { sent, result: await result };
};
link.answer = await command((id) => [{ type: "result", id: id + 100, ok: true }, { type: "result", id, ok: true, result: { n: 1 } }]);
link.refusal = await command((id) => [{ type: "result", id, ok: false, error: "made-up" }]);
link.refusalWithoutWords = await command((id) => [{ type: "result", id, ok: false }]);
link.noAnswer = await command(() => [], 200);
link.closedBeforeAnswer = await command(() => {
  first.socket.destroy();
  return [];
});
await wait();
link.afterClose = { status: now(), connected: unity.connected(project) };

const second = await editor();
await second.say(hello());
const third = await editor();
await third.say(hello());
link.newerReplaces = { olderClosed: second.closed(), newerClosed: third.closed(), connected: unity.connected(project) };
third.socket.destroy();
await wait();

// With no socket the editor's own file answers.
const readyFile = join(project, "Temp", "kesher_ready.json");
const file: Obj = {};
for (const [name, text] of [["ready", JSON.stringify({ state: "ready", errors: [{ message: "made-up" }], at: 50 })], ["compiling", '{"state":"compiling"}'], ["otherState", '{"state":"busy"}'], ["notJson", "{"]] as const) {
  await writeFile(readyFile, text);
  file[name] = (await readReadyFile(project)) ?? null;
}
await writeFile(readyFile, JSON.stringify({ state: "ready", at: 50 }));
const other = new UnityLink();
file.fromFile = await attempt(() => other.waitReady(project, { timeoutMs: 3000, since: 10 }));
file.tooOld = await attempt(() => other.waitReady(project, { timeoutMs: 1500, since: 100 }));
link.readyFile = file;
await unity.stop();

// --- queued moves ---------------------------------------------------------------------------------------------------

const moves: Obj = { t: "moves" };
const game = join(root, "Game");
await mkdir(join(game, "Assets", "Scenes"), { recursive: true });
await mkdir(join(game, "ProjectSettings"), { recursive: true });
await writeFile(join(game, "ProjectSettings", "ProjectVersion.txt"), "m_EditorVersion: 6000.0.0f1\n");
for (const s of ["A", "B"]) await writeFile(join(game, "Assets", "Scenes", `${s}.unity`), "%YAML 1.1\n");
const place = (x: number) => ({ position: [x, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] });
const move = (id: unknown, from: number, to: number, name = "Cube") => ({ id, name, from: place(from), to: place(to) });
const pending = () => readFile(join(game, "KesherAI", "pending-moves.json"), "utf8").catch(() => null);
const queue = async (name: string, scene: unknown, list: unknown, dir: unknown = game) => {
  const result = await attempt(() => queueUnityMoves(dir, scene, list));
  const text = await pending();
  // The first one as the exact bytes; later ones as what they hold.
  moves[name] = { result, file: name === "first" || text === null ? text : (JSON.parse(text) as unknown) };
};
await queue("first", "Assets/Scenes/A.unity", [move("100", 0, 1), move("200:-3", 0, 2, "n".repeat(300))]);
await queue("sameObjectAgain", "Assets/Scenes/A.unity", [move("100", 1, 5)]);
await queue("otherScene", "Assets/Scenes/B.unity", [move(100, 0, 1)]);
await queue("badOnesDropped", "Assets/Scenes/A.unity", [move("x", 0, 1), { id: "300" }, { id: "300", from: place(0), to: { ...place(1), scale: [1, 1] } }, { id: "300", from: place(0), to: { ...place(1), position: [1, null, 0] } }, null]);
await queue("notAList", "Assets/Scenes/A.unity", "x");
await queue("noSuchScene", "Assets/Scenes/C.unity", [move("1", 0, 1)]);
await queue("outside", "Assets/../../x.unity", [move("1", 0, 1)]);
await queue("notAScene", "Assets/Scenes/A.txt", [move("1", 0, 1)]);
await queue("notAProject", "Assets/Scenes/A.unity", [], root);
moves.folder = (await readdir(join(game, "KesherAI"))).sort();

// --- asset files ----------------------------------------------------------------------------------------------------

const assets: Obj = { t: "assets" };
const tree = async () => {
  const out: Obj = {};
  const walk = async (d: string) => {
    for (const n of (await readdir(d, { withFileTypes: true })).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const p = join(d, n.name);
      if (n.isDirectory()) await walk(p);
      else if (!p.endsWith(".unity") && (await stat(p)).isFile()) out[relative(game, p).replaceAll("\\", "/")] = await readFile(p, "utf8");
    }
  };
  await walk(join(game, "Assets"));
  return out;
};
for (const [name, path, data] of [
  ["picture", "Assets/Art/Deep/wall.png", "made-up"],
  ["script", "Assets\\Scripts\\A.cs", "class A {}"],
  ["other", " Assets/notes.txt ", "x"],
  ["again", "Assets/notes.txt", "other"],
  ["outside", "../x.txt", "x"],
  ["absolute", "/x.txt", "x"],
  ["drive", "C:/x.txt", "x"],
  ["notUnderAssets", "Packages/x.txt", "x"],
  ["folder", "Assets/Art/", "x"],
  ["meta", "Assets/a.png.meta", "x"],
  ["badCharacter", "Assets/a?.txt", "x"],
  ["throughAFile", "Assets/notes.txt/x.txt", "x"],
] as const)
  assets[name] = await attempt(() => writeUnityAsset(game, path, Buffer.from(data)));
assets.tooBig = await attempt(() => writeUnityAsset(game, "Assets/big.bin", Buffer.alloc(16 * 1024 * 1024 + 1)));
await mkdir(join(root, "elsewhere"));
// A junction needs no special right on Windows.
await symlink(join(root, "elsewhere"), join(game, "Assets", "Link"), "junction");
assets.throughALink = await attempt(() => writeUnityAsset(game, "Assets/Link/x.txt", Buffer.from("x")));
assets.linkedFolderStaysEmpty = await readdir(join(root, "elsewhere"));
await rm(join(game, "Assets", "Link"), { recursive: true, force: true });
assets.tree = await tree();

writeGolden("unity-link", [link, moves, assets].map(clean));
await rm(root, { recursive: true, force: true, maxRetries: 5 });
process.exit(0);
