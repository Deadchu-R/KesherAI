/** Golden fixtures of the project index's search, the Unity project menu and the web build server, for
 * tests/games_index.rs (K146). */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { definitionsOf, hitsText, searchGameProject, unrealAssetText } from "../../../packages/core/src/game-index.js";
import { build, doorSpec } from "../../../packages/core/src/uasset-fake.test.js";
import { unityProjectMenu } from "../../../packages/core/src/game-projects.js";
import { WebBuildServer } from "../../../packages/core/src/web-build-server.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const root = realpathSync(mkdtempSync(join(tmpdir(), "index-")));
const files: Record<string, string> = {
  "Assets/Scripts/Player.cs": "public class PlayerController {\n  void Jump() {}\n  void Update() {}\n}\n",
  "Assets/Scripts/player_input.cs": "public struct PlayerInput {\n  public void Read() {}\n}\n",
  "Assets/Scripts/Enemy.cs": "public class Enemy {\n  void Jump() {}\n}\n",
  "Assets/Scripts/tools.py": "def jump():\n  pass\n",
  "Assets/Scenes/Main.unity": "x",
  "Assets/Scenes/level_two.unity": "x",
  "Assets/Prefabs/Player.prefab": "x",
  "Assets/Prefabs/EnemyBig.prefab": "x",
  "Assets/Art/player.mat": "x",
  "Assets/Art/Player.png": "x",
  "Assets/Art/jump.wav": "x",
  "Assets/web/index.html": "<html>game</html>",
  "Assets/web/data.pck": "0123456789",
  "Assets/web/game.wasm.br": "packed",
};
for (const [rel, body] of Object.entries(files)) {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), body);
}
// Unreal packages: their class, parent and references come from the header.
const door = Buffer.from(build(doorSpec(-8, 522, 1012)));
const binary: Record<string, Buffer> = { "Content/BP/BP_Door.uasset": door, "Content/Props/SM_Door.uasset": door, "Content/Maps/broken.umap": Buffer.from("not a package") };
for (const [rel, body] of Object.entries(binary)) {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), body);
}
for (const rel of ["Content/BP/BP_Door.uasset", "Content/Props/SM_Door.uasset", "Content/Maps/broken.umap", "Assets/Art/player.mat", "Content/none.uasset"]) cases.push({ fn: "assetText", in: { rel }, out: await unrealAssetText(root, rel) });
for (const query of ["door", "blueprint", "BP_Door actor", "player", "Player jump", "jump", "enemy", "script", "class", "scene", "סצנה", "פריפאב player", "material", "main", "p", "", "zzz", "assets scripts", "update function"])
  for (const kind of [undefined, "code", "prefab"] as const) {
    const r = await searchGameProject(root, query, { ...(kind ? { kind } : {}), limit: query === "player" ? 4 : 60 });
    cases.push({ fn: "search", in: { query, kind: kind ?? null, limit: query === "player" ? 4 : 60 }, out: { text: hitsText(r), counts: [r.counts.code, r.counts.script, r.counts.scene, r.counts.prefab, r.counts.asset], files: r.files, assets: r.assets } });
  }
for (const name of ["Jump", "Enemy::Jump()", "PlayerInput", "", "nothing"]) cases.push({ fn: "definitions", in: { name }, out: (await definitionsOf(root, name)).map((d) => `${d.path}:${d.line} ${d.symbol}`) });

const unity = (name: string, path: string, engine?: string) => ({ kind: "unity" as const, name, path, ...(engine ? { engine } : {}) });
const menus = [
  { found: [unity("beta", "/w/a/beta", "6000.1"), unity("Alpha", "/w/a/Alpha"), unity("Alpha", "/x/y/z/Alpha"), { kind: "godot" as const, name: "g", path: "/w/g" }, unity("beta", "/w/a/beta")], added: ["/x/y/z/Alpha", "/gone/Zed", "/w/_tmp"], active: "/w/a/beta" },
  { found: [], added: [], active: null },
];
for (const m of menus) cases.push({ fn: "menu", in: m, out: unityProjectMenu(m.found, m.added, m.active ?? undefined) });

const server = new WebBuildServer();
const b = await server.builds.register(join(root, "Assets"), "web");
const port = await server.listen("127.0.0.1", 39117);
const get = (method: string, path: string, range?: string) =>
  new Promise<unknown>((done, fail) => {
    const req = request({ host: "127.0.0.1", port, method, path: path.replace("ID", b.id), headers: range ? { range } : {} }, (res) => {
      let body = "";
      res.on("data", (c) => (body += c));
      res.on("end", () => {
        const kept = ["content-type", "content-range", "content-encoding", "accept-ranges", "location", "allow", "cross-origin-opener-policy", "x-content-type-options"];
        const headers = Object.fromEntries(kept.flatMap((k) => (res.headers[k] ? [[k, String(res.headers[k]).replaceAll(b.id, "ID")]] : [])));
        done({ status: res.statusCode, headers, body });
      });
    });
    req.on("error", fail);
    req.end();
  });
for (const [method, path, range] of [["GET", "/ID/"], ["GET", "/ID/index.html"], ["GET", "/ID"], ["GET", "/ID/data.pck"], ["GET", "/ID/data.pck", "bytes=2-5"], ["GET", "/ID/data.pck", "bytes=20-"], ["HEAD", "/ID/data.pck"], ["GET", "/ID/game.wasm.br", "bytes=0-1"], ["GET", "/ID/missing"], ["GET", "/ID/%2e%2e/Scripts/Player.cs"], ["POST", "/ID/"], ["GET", "/api/health"], ["GET", "/"]] as Array<[string, string, string?]>)
  cases.push({ fn: "serve", in: { method, path, range: range ?? null }, out: await get(method, path, range) });
await server.close();
rmSync(root, { recursive: true, force: true });
writeGolden("game-index", [{ fn: "files", in: files, out: Object.fromEntries(Object.entries(binary).map(([rel, body]) => [rel, body.toString("hex")])) }, ...cases]);
