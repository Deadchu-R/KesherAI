import { test } from "node:test";
import assert from "node:assert/strict";
import { heavyReasons, WINDOWS_SHELL, type HeavySnapshot } from "./heavy-app.js";
import { busyPrograms } from "./inbox-busy.js";

// Found 19.12: "A game is running (ShellHost)" kept local self-work paused for hours with no game open.

test("ShellHost and other Windows shell processes are not games, even full screen or busy on the card", () => {
  for (const name of ["ShellHost.exe", "explorer.exe", "StartMenuExperienceHost.exe", "SearchHost.exe", "ShellExperienceHost", "TextInputHost.exe", "dwm.exe"]) {
    const s: HeavySnapshot = { games: [name], fullscreen: name, gpu: [{ name, vramMb: 900, gpuPct: 60 }], usage: [{ name, cpuPct: 90, cpuForS: 600, ramMb: 20_000 }] };
    assert.deepEqual(heavyReasons(s, {}, { vramMb: 500, gpuPct: 15, gpuPctAlone: 30, cpuOn: true, cpuPct: 50, cpuSeconds: 60, ramOn: true, ramGb: 8 }), [], name);
  }
  assert.ok(WINDOWS_SHELL.includes("shellhost"));
});

test("a real game is still judged by what it uses", () => {
  const s: HeavySnapshot = { games: [], gpu: [{ name: "MiniXS.exe", vramMb: 2000, gpuPct: 40 }] };
  assert.deepEqual(heavyReasons(s, {}).map((r) => r.app), ["MiniXS"]);
});

test("a program run from the Windows folder never counts as a game, even inside a listed game folder", () => {
  const programs = [
    { name: "ShellHost", path: "C:\\Windows\\System32\\ShellHost.exe" },
    { name: "StartMenuExperienceHost", path: "C:\\Windows\\SystemApps\\StartMenu\\StartMenuExperienceHost.exe" },
    { name: "NewGame", path: "E:\\SteamLibrary\\steamapps\\common\\New Game\\NewGame.exe" },
  ];
  assert.deepEqual(busyPrograms(programs, [{ name: "Windows", folder: "C:\\Windows" }]).games, ["NewGame"]);
});
