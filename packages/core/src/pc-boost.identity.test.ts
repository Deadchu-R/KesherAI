import assert from "node:assert/strict";
import childProcess from "node:child_process";
import fs from "node:fs";
import files from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import path from "node:path";
import { test } from "node:test";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";

type Row = NonNullable<Parameters<typeof import("./pc-boost.js").memoryPrograms>[0]>[number];
type Reply = { out?: string; err?: string; ok?: boolean };
type Entry = [name: string, kind: "directory" | "file" | "other"];
type Host = {
  windows?: boolean;
  replies?: Reply[];
  dirs?: Record<string, Entry[]>;
  sizes?: Record<string, number>;
  files?: Record<string, string>;
  existing?: string[];
};

test("PC boost and game discovery produce the Rust identity fixture", async (t) => {
  const cases: unknown[] = [];
  let host: Host = {};
  let calls: unknown[][] = [];
  let reply = 0;
  const hour = 3_600_000;
  let now = 1;
  const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
  const systemRoot = process.env.SystemRoot;
  const programData = process.env.ProgramData;
  const nativeJoin = path.join;
  const windowsJoin = path.win32.join;
  process.env.SystemRoot = "C:\\Windows";
  process.env.ProgramData = "C:\\ProgramData";
  t.after(() => {
    Object.defineProperty(process, "platform", platform);
    if (systemRoot === undefined) delete process.env.SystemRoot;
    else process.env.SystemRoot = systemRoot;
    if (programData === undefined) delete process.env.ProgramData;
    else process.env.ProgramData = programData;
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });

  t.mock.method(Date, "now", () => now);
  t.mock.method(path, "join", (...parts: string[]) =>
    /^[a-z]:[\\/]/i.test(parts[0] ?? "") || parts[0]?.startsWith("\\\\")
      ? windowsJoin(...parts)
      : nativeJoin(...parts),
  );
  t.mock.method(childProcess, "execFile", (program: string, args: string[], options: {
    windowsHide?: boolean;
    timeout?: number;
    maxBuffer?: number;
  }, callback: (error: Error | null, stdout: string, stderr: string) => void) => {
    assert.equal(options.windowsHide, true);
    const command = args[3] ?? "";
    const elevation = /^(Start-Process powershell\.exe -Verb RunAs -WindowStyle Hidden -Wait -ArgumentList '-NoProfile','-EncodedCommand',')([^']+)'$/.exec(command);
    if (elevation) {
      assert.equal(Buffer.from(elevation[2]!, "base64").toString("utf16le"),
        "Stop-Service wuauserv,bits -Force -ErrorAction SilentlyContinue; Remove-Item 'C:\\Windows\\SoftwareDistribution\\Download\\*' -Recurse -Force -ErrorAction SilentlyContinue; Start-Service wuauserv,bits -ErrorAction SilentlyContinue");
      args = [...args.slice(0, 3), elevation[1] + "<script>'"];
    }
    calls.push(["run", program, args, options.timeout, options.maxBuffer ?? null]);
    const result = host.replies?.[reply++];
    assert.ok(result, "unexpected program invocation");
    callback(result.ok === false ? new Error("fake command failed") : null, result.out ?? "", result.err ?? "");
    return undefined;
  });
  t.mock.method(files, "readdir", async (dir: string, options?: { withFileTypes?: boolean }) => {
    calls.push(["entries", dir]);
    const entries = host.dirs?.[dir];
    if (!entries) throw new Error("fake unreadable directory");
    return entries.map(([name, kind]) => options?.withFileTypes
      ? { name, isDirectory: () => kind === "directory", isFile: () => kind === "file" }
      : name);
  });
  t.mock.method(files, "stat", async (file: string) => {
    calls.push(["size", file]);
    const size = host.sizes?.[file];
    if (size === undefined) throw new Error("fake missing file");
    return { size };
  });
  t.mock.method(files, "readFile", async (file: string) => {
    calls.push(["read", file]);
    const text = host.files?.[file];
    if (text === undefined) throw new Error("fake missing file");
    return text;
  });
  const realExists = fs.existsSync;
  t.mock.method(fs, "existsSync", (dir: string) => {
    if (!dir.toLowerCase().includes("\\xboxgames\\")) return realExists(dir);
    calls.push(["exists", dir]);
    return host.existing?.includes(dir) ?? false;
  });
  syncBuiltinESMExports();

  const boost = await import("./pc-boost.js");
  const games = await import("./pc-games.js");
  const examine = async (op: string, input: unknown, setup: Host, run: () => unknown) => {
    host = setup;
    calls = [];
    reply = 0;
    Object.defineProperty(process, "platform", { ...platform, value: setup.windows === false ? "linux" : "win32" });
    const result = await run();
    assert.equal(reply, setup.replies?.length ?? 0);
    cases.push({ op, input, host: setup, result: result ?? null, calls });
  };

  const mb = 1024 ** 2;
  const row = (Id: number, ProcessName: string, size: number, SessionId = 1, MainWindowTitle?: string): Row =>
    ({ Id, ProcessName, WorkingSet64: size * mb, SessionId, MainWindowTitle });
  const rows = [
    row(1, "chrome", 400, 1, "YouTube"), row(2, "CHROME", 300), row(3, "Discord", 500),
    row(4, "explorer", 900), row(5, "MsMpEng", 900, 0), row(6, "KesherAI", 900),
    row(7, "llama-server", 9_000), row(8, "tiny", 10), row(9, "SomeService", 800, 0),
    row(10, "floor", 50), row(11, "SecurityHealthService", 900), row(12, "משחק", 75),
    row(13, "משחק", 10, 1, "שלום".repeat(40)), row(14, "ſystem", 60), row(15, "KesherAI", 60),
  ];
  for (const entries of [rows, [], Array.from({ length: 26 }, (_, i) => row(i + 1, "App" + i, 70))]) {
    await examine("memory", entries, {}, () => boost.memoryPrograms(entries));
  }
  await examine("memory", null, { windows: false }, () => boost.memoryPrograms());
  await examine("memory", null, { replies: [{ out: JSON.stringify(row(30, "Sample", 100)) }] }, () => boost.memoryPrograms());
  await examine("memory", null, { replies: [{ out: "bad JSON" }] }, () => boost.memoryPrograms());

  const head = "שלום ".repeat(75);
  for (const [name, force, setup] of [
    ["explorer", false, {}], ["a & del x", false, {}], ["", false, {}], ["משחק", false, {}],
    ["Notepad++", false, { windows: false }], ["Sample (2)+", false, { replies: [{ out: " closed \r\n" }] }],
    ["Sample", true, { replies: [{ ok: false, err: " " + head + " " }] }],
  ] as const) {
    await examine("close", { name, force }, setup as Host, () => boost.closeProgram(name, force));
  }

  for (const setup of [{ windows: false }, { replies: [{ out: '{"items":"2","bytes":"1024"}' }] }, { replies: [{ out: "null" }] }]) {
    await examine("recycle", null, setup, () => boost.recycleBin());
  }
  for (const setup of [{ windows: false }, { replies: [{}] }, { replies: [{ ok: false }] }]) {
    await examine("emptyRecycle", null, setup, () => boost.emptyRecycleBin());
    await examine("clearUpdate", null, setup, () => boost.clearUpdateCache());
  }
  await examine("updatePath", null, {}, () => boost.UPDATE_CACHE);

  const dir = boost.UPDATE_CACHE;
  const nested = path.win32.join(dir, "nested");
  const tree: Host = {
    dirs: {
      [dir]: [["first", "file"], ["nested", "directory"], ["link", "other"], ["missing", "file"]],
      [nested]: [["child", "file"]],
    },
    sizes: { [path.win32.join(dir, "first")]: 17, [path.win32.join(nested, "child")]: 19 },
  };
  const partial: Host = { ...tree, dirs: { [dir]: tree.dirs![dir]! } };
  for (const setup of [tree, partial, {}]) {
    await examine("updateBytes", null, setup, () => boost.updateCacheBytes());
    await examine("folderBytes", dir, setup, () => games.folderBytes(dir));
  }
  await examine("updateBytes", nested, tree, () => boost.updateCacheBytes(nested));

  for (const setup of [
    { windows: false }, { replies: [{ out: "bad JSON" }] },
    { replies: [{ out: JSON.stringify({ Name: "שלום".repeat(40), Location: "מיקום".repeat(60) }) }] },
    { replies: [{ out: JSON.stringify([null, {}, { Name: "Sample" }, { Name: 42, Location: false }]) }] },
  ]) {
    await examine("startup", null, setup, () => boost.startupPrograms());
  }

  const libraries = '"libraryfolders" { "0" { "path" "C:\\\\Program Files (x86)\\\\Steam" "apps" { "570" "123" } } "1" { "path" "D:\\\\SteamLibrary" } }';
  const steam = '"AppState" { "appid" "570" "name" "Dota 2" "installdir" "dota 2 beta" "SizeOnDisk" "45000000000" "LastPlayed" "1763200000" }';
  const vdfEdge = '"LibraryFolders" { "10" { "path" "E:/משחקים" } "2" { "path" "D:/Games" } "1" "old" }';
  for (const vdf of ['"a" { "b" "c" }', vdfEdge, "", '} "a" { "b" "c" "b" "ד" ', '"a" ' + JSON.stringify('escaped "quote" \\ path')]) {
    await examine("vdf", vdf, {}, () => games.parseVdf(vdf));
  }
  for (const vdf of [libraries, vdfEdge, '']) {
    await examine("libraries", vdf, {}, () => games.steamLibraries(vdf));
  }
  for (const [acf, library] of [
    [steam, "D:\\SteamLibrary"], [steam, "e:/SteamLibrary"],
    ['"AppState" { "appid" "228980" "name" "Steamworks Common Redistributables" }', "x"],
    ['"AppState" { "appid" "1" "name" "pRoToN 9" }', "x"],
    ['"AppState" { "appid" "1" "name" "Steam Linux Runtime 3" }', "x"],
    ['"AppState" { "appid" "א /?" "name" "משחק" "SizeOnDisk" "no" "LastPlayed" "0" }', "x"],
    ['', "x"],
  ]) {
    await examine("steam", { acf, library }, {}, () => games.steamGame(acf!, library!));
  }
  for (const manifest of [
    { DisplayName: "Fortnite", InstallSize: 30_000_000_000, InstallLocation: "C:\\Games\\Fortnite" },
    { DisplayName: "Fortnite", InstallLocation: "F:\\Epic\\Fortnite" },
    { DisplayName: "משחק", InstallLocation: ' "\uFEFF\\Sample', InstallSize: "bad" },
    { DisplayName: "Sample", InstallLocation: '\u0085F:\\Sample' },
    { DisplayName: "Tool", bIsApplication: false }, { DisplayName: 12 }, {},
  ]) {
    const json = JSON.stringify(manifest);
    await examine("epic", json, {}, () => games.epicGame(json));
  }
  await examine("epic", "not json", {}, () => games.epicGame("not json"));

  const steamDir = "C:\\Steam\\steamapps";
  const extraDir = "D:\\SteamLibrary\\steamapps";
  const epicDir = "C:\\ProgramData\\Epic\\EpicGamesLauncher\\Data\\Manifests";
  const xbox = "E:\\XboxGames\\Sample\\Content";
  const steamReply = { out: " C:/Steam\r\n" };
  const storeReply = { out: JSON.stringify([
    { Name: "Microsoft.Sample", InstallLocation: xbox },
    { Name: "Microsoft.NoFiles", InstallLocation: "E:\\XboxGames\\Missing\\Content" },
    { Name: "Other.StoreApp", InstallLocation: "C:\\WindowsApps\\Sample" },
    { InstallLocation: xbox },
  ]) };
  const catalog: Host = {
    dirs: {
      [steamDir]: [["README", "file"], ["AppManifest_570.ACF", "file"]],
      [extraDir]: [["appmanifest_42.acf", "file"], ["appmanifest_bogus.acf", "file"]],
      [epicDir]: [["test.item", "file"], ["ignored.ITEM", "file"]],
      [xbox]: [["data", "file"]],
    },
    files: {
      [steamDir + "\\libraryfolders.vdf"]: '"libraryfolders" { "0" { "path" "C:/Steam" } "1" { "path" "D:/SteamLibrary" } }',
      [steamDir + "\\AppManifest_570.ACF"]: steam,
      [extraDir + "\\appmanifest_42.acf"]: '"AppState" { "appid" "42" "name" "משחק" }',
      [epicDir + "\\test.item"]: JSON.stringify({ DisplayName: "Epic Sample", InstallSize: 20, InstallLocation: "F:\\Sample" }),
    },
    existing: [xbox],
    sizes: { [xbox + "\\data"]: 100 },
  };
  games.forgetGameScanCache();
  await examine("scan", { now }, { windows: false }, () => games.findGamesAndStoreApps());
  await examine("scan", { now }, { ...catalog, replies: [steamReply, storeReply] }, () => games.findGamesAndStoreApps());
  await examine("scan", { now, measured: [42] }, catalog, () => games.findGamesAndStoreApps(async (dirs) => {
    assert.deepEqual(dirs, [xbox]);
    return [42];
  }));
  now += 6 * hour;
  await examine("scan", { now }, { ...catalog, replies: [{ out: "" }] }, () => games.findGamesAndStoreApps());
  now += hour;
  await examine("scan", { now }, { ...catalog, replies: [storeReply] }, () => games.findGamesAndStoreApps());
  now = 1 + 7 * 24 * hour;
  await examine("scan", { now }, { ...catalog, replies: [steamReply, storeReply] }, () => games.findGamesAndStoreApps());
  await examine("forget", null, {}, () => games.forgetGameScanCache());
  await examine("scan", { now }, { replies: [{ out: "" }, { out: "broken" }] }, () => games.findGamesAndStoreApps());
  now += hour;
  await examine("scan", { now }, { replies: [steamReply] }, () => games.findGamesAndStoreApps());

  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("pc_boost", cases);
  assert.deepEqual(readGolden("pc_boost").map((item: unknown) => JSON.stringify(item)), cases.map((item) => JSON.stringify(item)));
});

