/** Golden fixtures of project finding and web builds, for tests/games_projects.rs (K146). */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { findGameProjects, findScripts, listUnityScripts } from "../../../packages/core/src/game-projects.js";
import { WebBuilds, godotWebExportArgs, godotWebPreset, parseRange, playerPage, typeOf, unityWebBuildArgs, UNREAL_WEB_NOTE } from "../../../packages/core/src/web-builds.js";
import { WebBuildServer, gameRoute } from "../../../packages/core/src/web-build-server.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const home = realpathSync(mkdtempSync(join(tmpdir(), "projects-")));
delete process.env.APPDATA;
const files: Record<string, string> = {
  "Projects/Shooter/Assets/Scripts/Player.cs": "p",
  "Projects/Shooter/Assets/Pack/Deep/A.cs": "a",
  "Projects/Shooter/Assets/_Project/player_input.cs": "i",
  "Projects/Shooter/Assets/Gizmos/no.cs": "n",
  "Projects/Shooter/Library/no.cs": "n",
  "Projects/Shooter/ProjectSettings/ProjectVersion.txt": "m_EditorVersion: 6000.1.2f1\n",
  "repos/group/Platformer/project.godot": 'config/features=PackedStringArray("4.6", "Forward Plus")\n',
  "Elsewhere/Listed/Assets/x.txt": "",
  "Elsewhere/Listed/ProjectSettings/x.txt": "",
  "Elsewhere/Godot2/project.godot": "",
  "Documents/Unreal Projects/Clone/Inner/Inner.uproject": '{"EngineAssociation":"5.8"}',
  "Unreal Projects/Arena/Arena.uproject": "{}",
  "notes/readme.md": "r",
};
for (const [rel, body] of Object.entries(files)) {
  mkdirSync(dirname(join(home, rel)), { recursive: true });
  writeFileSync(join(home, rel), body);
}
const extra: Record<string, string> = {
  ".config/UnityHub/projects-v1.json": JSON.stringify({ data: { a: { path: join(home, "Elsewhere/Listed"), title: "Listed game", version: "2022.3.1f1" }, b: { path: join(home, "gone") } } }),
  ".local/share/godot/projects.cfg": `[${join(home, "Elsewhere/Godot2")}]\nfavorite=false\n`,
};
for (const [rel, body] of Object.entries(extra)) {
  mkdirSync(dirname(join(home, rel)), { recursive: true });
  writeFileSync(join(home, rel), body);
}
// Fixed times, so "newest first" is the same everywhere.
const times = ["Projects/Shooter", "repos/group/Platformer", "Elsewhere/Listed", "Elsewhere/Godot2", "Documents/Unreal Projects/Clone/Inner", "Unreal Projects/Arena"];
times.forEach((d, i) => utimesSync(join(home, d), 1_700_000_000 + i * 100, 1_700_000_000 + i * 100));
cases.push({ fn: "files", files: Object.entries(files), times });
const rel = (p: string) => relative(home, p).replace(/\\/g, "/");
cases.push({ fn: "projects", out: (await findGameProjects({ home })).map((p) => [p.kind, p.name, rel(p.path), p.engine ?? null]) });
const shooter = join(home, "Projects/Shooter");
for (const q of ["player", "Scripts/", "A.CS", "zzz"]) cases.push({ fn: "find", q, out: (await findScripts([shooter, join(home, "notes/readme.md")], q)).map((s) => [rel(s.path), s.rel, rel(s.root)]) });
cases.push({ fn: "unity", out: await listUnityScripts(shooter) });

for (const f of ["a.html", "A.WASM.br", "x.data.gz", "x.unityweb", "b.br", "n", "s.svg"]) cases.push({ fn: "type", file: f, out: [typeOf(f).type, typeOf(f).encoding ?? null] });
for (const h of ["bytes=0-99", "bytes=500-", "bytes=-100", "bytes=-0", "bytes=900-5000", "bytes=1000-", "bytes=9-3", "bytes=-", "bytes=0-1,2-3", "x", " bytes=1-2 ", "bytes=-5000"]) {
  const r = parseRange(h, 1000);
  cases.push({ fn: "range", header: h, out: r === undefined ? null : r === "invalid" ? r : [r.start, r.end] });
}
for (const h of ["192.168.1.5:5173", "localhost", "[::1]:80", "[fd7a::1]", "100.1.2.3", "pc.tail1.ts.net", "PC.tail1.ts.net:443", "abc.trycloudflare.com", "a b", "", "x:123456", "x:"]) cases.push({ fn: "route", host: h, out: gameRoute(h) ?? null });
for (const t of ['[preset.0]\nname="Win"\nplatform="Windows"\n[preset.1]\nname="Web game"\nplatform="Web"\n', '[preset.0]\nplatform="Web"\n', ""]) cases.push({ fn: "preset", text: t, out: godotWebPreset(t) ?? null });
cases.push({ fn: "args", unity: unityWebBuildArgs("/p", "/p/out"), godot: godotWebExportArgs("/p", "/p/out"), note: [UNREAL_WEB_NOTE.he, UNREAL_WEB_NOTE.en] });
for (const lang of ["he", "en"] as const) cases.push({ fn: "page", lang, out: playerPage("abc", lang) });

const build: Record<string, string> = { "out/index.html": "<html>GODOT_THREADS_ENABLED = true</html>", "out/a.wasm.br": "12345", "out/game.pck": "0123456789", "out/sub/index.html": "sub" };
for (const [rel, body] of Object.entries(build)) {
  mkdirSync(dirname(join(home, rel)), { recursive: true });
  writeFileSync(join(home, rel), body);
}
const builds = new WebBuilds();
const b = await builds.register(home, "out");
const errors: unknown[] = [];
for (const folder of ["", "none", "..", "notes"]) errors.push([folder, await builds.register(home, folder).then(() => "ok", (e: Error) => e.message)]);
cases.push({ fn: "register", files: Object.entries(build), threads: b.threads, errors });
const server = new WebBuildServer(builds);
const requests: Array<[string, string, string | undefined]> = [
  ["HEAD", "/ID", undefined], ["GET", "/ID/__player?lang=en", undefined], ["GET", "/ID/__player", undefined], ["HEAD", "/ID/", undefined], ["HEAD", "/ID/sub", undefined],
  ["HEAD", "/ID/a.wasm.br", "bytes=0-1"], ["HEAD", "/ID/game.pck", "bytes=2-4"], ["HEAD", "/ID/game.pck", "bytes=20-"], ["HEAD", "/ID/game%2Epck", undefined],
  ["HEAD", "/ID/sub/../game.pck", undefined], ["HEAD", "/ID/..%2f..%2fx", undefined], ["HEAD", "/ID/%zz", undefined], ["GET", "/ID/none", undefined],
  ["GET", "/nothing", undefined], ["POST", "/ID/", undefined], ["GET", "/ffffffffffffffffffffffffffffffff/", undefined],
];
for (const [method, url, range] of requests) {
  let status = 0;
  let headers: Record<string, string> = {};
  let body = "";
  const res = { writeHead: (s: number, h: Record<string, string>) => ((status = s), (headers = h)), end: (t?: string) => void (body = t ?? "") };
  await server.handle({ method, url: url.replace("ID", b.id), headers: range ? { range } : {} } as never, res as never);
  const mask = (s: string) => s.split(b.id).join("ID");
  cases.push({ fn: "answer", method, url, range: range ?? null, status, headers: Object.fromEntries(Object.entries(headers).map(([k, v]) => [k, mask(v)])), body: mask(body) });
}
rmSync(home, { recursive: true, force: true });
writeGolden("games-projects", cases);
console.log(cases.length);
