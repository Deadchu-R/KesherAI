import { test } from "node:test";
import assert from "node:assert/strict";
import { GameBlockedError, GameSignal, gameBlockedMessage, isGameBlocked, libraryGame, releaseMinutes, RELEASE_MINUTES_DEFAULT, waitForNoGame } from "./game-signal.js";

test("release minutes: default 3, whole minutes from 1 to 30", () => {
  assert.equal(RELEASE_MINUTES_DEFAULT, 3);
  assert.deepEqual([undefined, "x", 0, -2, 2.4, 45].map(releaseMinutes), [3, 3, 3, 3, 2, 30]);
});

test("the signal: one state for every reader, listeners hear only on/off and blocking changes", () => {
  let now = 1000;
  const s = new GameSignal(() => now);
  const heard: string[] = [];
  s.onChange((v) => heard.push(`${v.active}/${v.blocksLocal}`));
  s.set(true, ["GTA5"], true);
  now = 5000;
  s.set(true, ["GTA5", "PlayGTAV"], true);
  assert.deepEqual(s.view(), { active: true, apps: ["GTA5", "PlayGTAV"], since: 1000, blocksLocal: true }, "the start time stays");
  s.set(true, ["GTA5"], false);
  s.set(false, ["GTA5"], true);
  assert.deepEqual(s.view(), { active: false, apps: [], blocksLocal: false });
  assert.deepEqual(heard, ["true/true", "true/false", "false/false"]);
});

test("the refusal: short, names the game, says cloud goes on, in Hebrew too; told apart from a failure", () => {
  const e = new GameBlockedError(["GTA5"]);
  assert.equal(isGameBlocked(e), true);
  assert.equal(isGameBlocked(new Error("boom")), false);
  assert.match(e.message, /^A game is running \(GTA5\): local models are paused/);
  assert.match(gameBlockedMessage([]).he, /^משחק פועל: .*בענן/);
});

test("library folders: Rockstar, Steam, Epic, GOG and the rest count; their launchers and helpers do not", () => {
  assert.equal(libraryGame("D:\\Games\\Rockstar Games\\Grand Theft Auto V\\GTA5.exe"), "GTA5");
  assert.equal(libraryGame("C:\\Program Files\\Rockstar Games\\Grand Theft Auto VI\\GTA6.exe"), "GTA6");
  assert.equal(libraryGame("E:\\Games\\GTA6\\GTA6.exe"), "GTA6", "any folder named Games");
  assert.equal(libraryGame("C:\\Program Files\\Rockstar Games\\Launcher\\Launcher.exe"), undefined);
  assert.equal(libraryGame("C:\\Program Files\\Epic Games\\Fortnite\\FortniteClient-Win64-Shipping.exe"), "FortniteClient-Win64-Shipping");
  assert.equal(libraryGame("/home/u/.steam/steam/steamapps/common/Hades/Hades"), "Hades");
  assert.equal(libraryGame("C:\\Program Files\\Rockstar Games\\Launcher\\Launcher.exe"), undefined);
  assert.equal(libraryGame("C:\\Program Files (x86)\\Steam\\steamapps\\common\\Game\\UnityCrashHandler64.exe"), undefined);
  assert.equal(libraryGame("D:\\GOG Games\\Witcher 3\\bin\\x64\\witcher3.exe"), "witcher3");
  assert.equal(libraryGame("C:\\Windows\\notepad.exe"), undefined);
  assert.equal(libraryGame(undefined), undefined);
});

test("waitForNoGame: at once without a game or a signal; during a game only once it is off; an abort ends the wait", async () => {
  await waitForNoGame(undefined);
  const s = new GameSignal();
  await waitForNoGame(() => s);
  s.set(true, ["GTA5"], true);
  let done = false;
  const w = waitForNoGame(s).then(() => (done = true));
  s.set(true, ["GTA5"], false); // the blocking switch changes, the game still runs (or closed less than the release time ago)
  await new Promise((r) => setImmediate(r));
  assert.equal(done, false);
  s.set(false, [], false);
  await w;
  assert.equal(done, true);
  s.set(true, ["GTA5"], true);
  const ac = new AbortController();
  const a = waitForNoGame(s, ac.signal);
  ac.abort();
  await a;
});

test("GameSignal.playing: the one answer from the shared watch and the light profile's apps", async () => {
  let known = ["GTA5"];
  const s = new GameSignal(Date.now, { running: async () => known, installedCount: () => 12 });
  // Known games count even while the light profile has not turned the signal on (it may be off).
  assert.deepEqual(await s.playing(), ["GTA5"]);
  s.set(true, ["GTA5", "Fullscreen video"], true);
  assert.deepEqual(await s.playing(), ["GTA5", "Fullscreen video"]);
  known = [];
  s.set(false, [], false);
  assert.deepEqual(await s.playing(), []);
  assert.equal(s.installedGames(), 12);
  // No watch, or one that fails: only the signal.
  const bare = new GameSignal(Date.now, { running: async () => Promise.reject(new Error("no ps")) });
  bare.set(true, ["Game"], false);
  assert.deepEqual(await bare.playing(), ["Game"]);
  assert.equal(new GameSignal().installedGames(), 0);
});
