import { test } from "node:test";
import assert from "node:assert/strict";
import { busyPrograms, gameFoldersForBusy, isSteamTool, ProgramsCache, PROGRAMS_FRESH_MS, PROGRAMS_VIEW_MS } from "./inbox-busy.js";
import { steamGame } from "./pc-games.js";

test("plain Store apps are not games for the busy check", () => {
  const out = gameFoldersForBusy([
    { name: "Windows.CrossDevice.StartExperiencesApp", source: "store", folder: "C:\\Program Files\\WindowsApps\\x" },
    { name: "Halo", source: "xbox", folder: "E:\\XboxGames\\Halo" },
    { name: "Hades", source: "steam", folder: "D:\\Steam\\common\\Hades" },
    { name: "NoFolder", source: "epic" },
  ]);
  assert.deepEqual(out.map((g) => g.name), ["Halo", "Hades"]);
});

test("Steam tools such as Wallpaper Engine are not games for the busy check", () => {
  const acf = (id: string, name: string, dir: string) => `"AppState"\n{\n\t"appid"\t\t"${id}"\n\t"name"\t\t"${name}"\n\t"installdir"\t\t"${dir}"\n}\n`;
  const we = steamGame(acf("431960", "Wallpaper Engine", "wallpaper_engine"), "D:\\Steam");
  assert.equal(we?.steamAppId, "431960");
  const out = gameFoldersForBusy([
    we!,
    steamGame(acf("250820", "SteamVR", "SteamVR"), "D:\\Steam")!,
    steamGame(acf("999999", "Some Game Dedicated Server", "srv"), "D:\\Steam")!,
    steamGame(acf("1145360", "Hades", "Hades"), "D:\\Steam")!,
    { name: "Wallpaper Engine", source: "epic", folder: "E:\\Epic\\X" },
  ]);
  assert.deepEqual(out.map((g) => g.name), ["Hades", "Wallpaper Engine"]);
});

test("isSteamTool: by app id first, then by name; games stay games", () => {
  assert.equal(isSteamTool({ name: "Renamed", source: "steam", steamAppId: "431960" }), true);
  assert.equal(isSteamTool({ name: "Proton 9.0", source: "steam" }), true);
  assert.equal(isSteamTool({ name: "Engine Evolution", source: "steam", steamAppId: "1" }), false);
  assert.equal(isSteamTool({ name: "Half-Life: Alyx", source: "steam", steamAppId: "546560" }), false);
});

test("ProgramsCache: a page view reuses a list up to 2 minutes old, a decision reads after 30 s, overlapping reads share one run", async () => {
  let t = 1_000;
  let reads = 0;
  const cache = new ProgramsCache(async () => {
    reads++;
    return [{ name: `game${reads}` }];
  }, () => t);
  const [a, b] = await Promise.all([cache.get(PROGRAMS_FRESH_MS), cache.get(PROGRAMS_VIEW_MS)]);
  assert.equal(reads, 1);
  assert.deepEqual(a, b);
  t += 60_000;
  assert.equal((await cache.get(PROGRAMS_VIEW_MS))[0]!.name, "game1");
  assert.equal(reads, 1);
  assert.equal((await cache.get(PROGRAMS_FRESH_MS))[0]!.name, "game2");
  assert.equal(reads, 2);
  // A failed read gives an empty list and is tried again next time.
  const failing = new ProgramsCache(async () => { throw new Error("no powershell"); }, () => t);
  assert.deepEqual(await failing.get(PROGRAMS_FRESH_MS), []);
});

test("a program from a game library folder counts even when the stores' list misses it; store helpers do not", () => {
  const programs = [
    { name: "GTA5", path: "D:\\Games\\Rockstar Games\\Grand Theft Auto V\\GTA5.exe" },
    { name: "Launcher", path: "C:\\Program Files\\Rockstar Games\\Launcher\\Launcher.exe" },
    { name: "SocialClubHelper", path: "C:\\Program Files\\Rockstar Games\\Social Club\\SocialClubHelper.exe" },
    { name: "NewGame", path: "E:\\SteamLibrary\\steamapps\\common\\New Game\\NewGame.exe" },
    { name: "notepad", path: "C:\\Windows\\notepad.exe" },
  ];
  assert.deepEqual(busyPrograms(programs, []).games.sort(), ["GTA5", "NewGame"]);
});

test("Wallpaper Engine started from a Steam library folder is not a game (it paused the inbox all night, 11.12)", () => {
  const programs = [
    { name: "wallpaper64", path: "D:\\Steam\\steamapps\\common\\wallpaper_engine\\wallpaper64.exe" },
    { name: "wallpaper32.exe", path: "D:\\Steam\\steamapps\\common\\wallpaper_engine\\wallpaper32.exe" },
    { name: "NewGame", path: "E:\\SteamLibrary\\steamapps\\common\\New Game\\NewGame.exe" },
  ];
  assert.deepEqual(busyPrograms(programs, []).games, ["NewGame"]);
});

test("ProgramsCache: a page view gets the old list at once while a slow read runs; a decision waits for it", async () => {
  let t = 1_000;
  let reads = 0;
  let release: () => void = () => undefined;
  const cache = new ProgramsCache(async () => {
    const n = ++reads;
    if (n > 1) await new Promise<void>((r) => (release = r));
    return [{ name: `p${n}` } as never];
  }, () => t);
  await cache.get(PROGRAMS_VIEW_MS, true);
  t += PROGRAMS_VIEW_MS + 1;
  assert.deepEqual(await cache.get(PROGRAMS_VIEW_MS, true), [{ name: "p1" }]);
  const decision = cache.get(PROGRAMS_FRESH_MS);
  release();
  assert.deepEqual(await decision, [{ name: "p2" }]);
  assert.equal(reads, 2);
});
