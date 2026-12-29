import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { link, mkdir, mkdtemp, readFile, rm, symlink, truncate, utimes, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { KesherConfigSchema } from "./config.js";
import { scanBigFolders } from "./big-folders.js";
import { findDuplicates } from "./disk-dupes.js";
import { driveFileTag, skipInDriveWalk } from "./drive-scan.js";
import { buildIndex } from "./disk-index.js";
import { buildIndexInKesherd, findDuplicatesInKesherd, walkDrivesInKesherd, scanBigFoldersInKesherd, scanComputerInKesherd, walkStorageInKesherd, scanFoldersInKesherd } from "./kesherd-runs.js";
import { scanComputer, scanFolder } from "./model-scan.js";
import { Storage, userFolders } from "./storage.js";
import type { KesherServices } from "./services.js";
import { kesherdData, stopChild } from "./test-utils.js";

const TOKEN = "test-token-0123456789";

/** Just the services a run needs. */
function services(kesherd: Record<string, unknown>, modelFolders: Array<{ folder: string; source: string }> = [], root = tmpdir()): Pick<KesherServices, "config" | "paths" | "kesherd"> {
  const config = KesherConfigSchema.parse({ kesherd, modelFolders });
  return { config, paths: { root } } as unknown as Pick<KesherServices, "config" | "paths" | "kesherd">;
}

/** A model-sized (sparse) file. */
async function model(path: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, "GGUF");
  await truncate(path, 51 * 1024 * 1024);
}

test("a run in kesherd: nothing while it is off, and any answer it cannot use leaves the work to the app", async (t) => {
  const real = globalThis.fetch;
  const token = process.env.KESHERD_TOKEN;
  process.env.KESHERD_TOKEN = TOKEN;
  t.after(() => {
    globalThis.fetch = real;
    if (token === undefined) delete process.env.KESHERD_TOKEN;
    else process.env.KESHERD_TOKEN = token;
  });
  const home = join(tmpdir(), "no-such-home");
  const on = services({ enabled: true, url: "http://127.0.0.1:9" });
  let answers: Array<[number, string]> = [];
  let asked = 0;
  globalThis.fetch = (async () => {
    const [status, body] = answers[Math.min(asked++, answers.length - 1)]!;
    return new Response(body, { status });
  }) as typeof fetch;
  assert.equal(await scanComputerInKesherd(services({ enabled: false }), home, {}), undefined);
  assert.equal(await scanBigFoldersInKesherd(services({ enabled: false }), [{ label: "h", path: home }]), undefined);
  assert.equal(await findDuplicatesInKesherd(services({ enabled: false }), [home]), undefined);
  assert.equal(await walkStorageInKesherd(services({ enabled: false }), [{ name: "Desktop", path: home }]), undefined);
  assert.equal(await walkDrivesInKesherd(services({ enabled: false }), [{ root: home, others: [] }], []), undefined);
  assert.equal(asked, 0);
  for (const bad of [[[429, "{}"]], [[200, "{}"]], [[200, '{"run":1}'], [200, '{"state":"failed","models":[]}']], [[200, '{"run":1}'], [404, "{}"]]] as Array<Array<[number, string]>>) {
    answers = bad;
    asked = 0;
    assert.equal(await scanComputerInKesherd(on, home, {}), undefined, JSON.stringify(bad));
  }
  // A run it gives up on is cancelled; a failed one has ended by itself.
  const posted: string[] = [];
  const stub = globalThis.fetch;
  globalThis.fetch = (async (url: URL, init?: RequestInit) => {
    if (init?.method === "POST") posted.push(`${url.pathname} ${String(init.body)}`);
    return stub(url, init);
  }) as typeof fetch;
  answers = [[200, '{"run":7}'], [200, "not json"], [200, "{}"]];
  asked = 0;
  assert.equal(await scanComputerInKesherd(on, home, {}), undefined);
  assert.equal(posted.at(-1), '/v1/runs/cancel {"run":7}');
  posted.length = 0;
  answers = [[200, '{"run":8}'], [200, '{"state":"failed"}']];
  asked = 0;
  assert.equal(await scanComputerInKesherd(on, home, {}), undefined);
  assert.equal(posted.length, 1, "only the start");
  answers = [[200, '{"run":1}'], [200, '{"state":"running","models":[]}'], [200, '{"state":"done","models":[]}']];
  asked = 0;
  assert.deepEqual(await scanComputerInKesherd(on, home, {}), []);
  assert.equal(asked, 3);
});

test("the drive walk's rules are the ones kesherd's walk is held to", async () => {
  const cases = JSON.parse(await readFile(new URL("../../../apps/kesherd/crates/kesher-core/src/drive-walk-cases.json", import.meta.url), "utf8")) as {
    skip: Array<{ name: string; depth: number; isDir: boolean; isLink: boolean; windows: boolean; skip: boolean }>;
    tag: Array<{ dirs: string[]; name: string; days: number; inKesher: boolean; tag: string }>;
  };
  for (const c of cases.skip) assert.equal(skipInDriveWalk(c, c.windows ? "win32" : "linux"), c.skip, JSON.stringify(c));
  for (const c of cases.tag) assert.equal(driveFileTag(c.dirs, c.name, c.days * 86_400_000, c.inKesher) ?? "", c.tag, JSON.stringify(c));
});

test("a drive walk asked to stop ends early and keeps what kesherd found", async (t) => {
  const real = globalThis.fetch;
  const token = process.env.KESHERD_TOKEN;
  process.env.KESHERD_TOKEN = TOKEN;
  t.after(() => {
    globalThis.fetch = real;
    if (token === undefined) delete process.env.KESHERD_TOKEN;
    else process.env.KESHERD_TOKEN = token;
  });
  const stop = new AbortController();
  const posted: string[] = [];
  globalThis.fetch = (async (url: URL, init?: RequestInit) => {
    if (init?.method === "POST") {
      posted.push(`${url.pathname} ${String(init.body)}`);
      return new Response('{"run":3}');
    }
    stop.abort();
    return new Response('{"state":"done","drives":[{"files":[["/mnt/d/a",5,1,"",true,"caches"]],"folders":[["",5]],"partial":true}]}');
  }) as typeof fetch;
  const walks = await walkDrivesInKesherd(services({ enabled: true, url: "http://127.0.0.1:9" }), [{ root: join(tmpdir(), "d"), others: [] }], [], stop.signal);
  assert.equal(posted.at(-1), '/v1/runs/cancel {"run":3,"partial":true}');
  assert.deepEqual(walks, [{ files: [{ path: "/mnt/d/a", bytes: 5, mtime: 1, top: "", protect: true, tag: "caches" }], folders: new Map([["", 5]]), partial: true }]);
});

// The identity check against a built kesherd: KESHERD_BIN=<path to the program> (skipped without it).
test("the model scan: kesherd's run finds what the app's scan finds", { skip: !process.env.KESHERD_BIN }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "kesherd-runs "));
  const app = await mkdtemp(join(tmpdir(), "kesherd-runs-app "));
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number };
  server.close();
  const child = spawn(process.env.KESHERD_BIN!, ["--port", String(port)], { env: { ...process.env, KESHERD_TOKEN: TOKEN, ...(await kesherdData(app, [dir])) }, stdio: "ignore" });
  const token = process.env.KESHERD_TOKEN;
  process.env.KESHERD_TOKEN = TOKEN;
  t.after(async () => {
    await stopChild(child);
    if (token === undefined) delete process.env.KESHERD_TOKEN;
    else process.env.KESHERD_TOKEN = token;
    for (const d of [dir, app]) await rm(d, { recursive: true, force: true });
  });
  const home = join(dir, "home");
  const own = join(dir, "מודלים של המשתמש");
  await model(join(home, ".lmstudio", "models", "org", "a.gguf"));
  await model(join(home, ".cache", "huggingface", "hub", "models--Qwen--Q", "snapshots", "sha", "q.safetensors"));
  await model(join(home, ".ollama", "models", "blobs", "sha256-1"));
  const manifest = join(home, ".ollama", "models", "manifests", "registry.ollama.ai", "library", "llama", "3b");
  await mkdir(dirname(manifest), { recursive: true });
  await writeFile(manifest, JSON.stringify({ layers: [{ mediaType: "application/vnd.ollama.image.model", digest: "sha256:1" }] }));
  await model(join(own, "b.gguf"));
  await model(join(own, "mmproj-b.gguf"));
  const s = services({ enabled: true, url: `http://127.0.0.1:${port}` }, [{ folder: own, source: "Folder" }], app);
  let found: Awaited<ReturnType<typeof scanComputerInKesherd>>;
  for (let i = 0; i < 50 && !found; i++) {
    found = await scanComputerInKesherd(s, home, {});
    if (!found) await new Promise((done) => setTimeout(done, 100));
  }
  const expected = await scanComputer([{ folder: own, source: "Folder" }], home, {});
  assert.equal(expected.length, 4);
  assert.deepEqual(found, expected);

  // The models list's walk of the person's own folders, several models in one folder.
  for (const name of ["Z", "a", "ב", "_"]) await model(join(own, `${name}.gguf`));
  const mine = [{ folder: own, source: "Folder" }, { folder: join(dir, "gone"), source: "Folder" }];
  assert.deepEqual(await scanFoldersInKesherd(s, mine), (await Promise.all(mine.map((f) => scanFolder(f)))).flat());
  assert.equal(await scanFoldersInKesherd(s, []), undefined);
  for (const name of ["Z", "a", "ב", "_"]) await rm(join(own, `${name}.gguf`));

  // The disk index of the same tree, with names whose order and a link that matter.
  for (const name of ["Z", "a", "ב", "_"]) await model(join(dir, "drive", name, "same.bin"));
  await writeFile(join(dir, "drive", "note.txt"), "x");
  await symlink(own, join(dir, "drive", "link"), "junction");
  const indexed = await buildIndexInKesherd(s, join(dir, "drive"));
  const walked = await buildIndex(join(dir, "drive"));
  assert.ok(indexed);
  assert.deepEqual({ ...indexed, at: "", ms: 0 }, { ...walked, at: "", ms: 0 });

  // The big folders of the same tree: a skipped folder, the two levels and a link.
  await writeFile(join(dir, "drive", "Z", "extra.txt"), "12345");
  const roots = [{ label: "Drive", path: join(dir, "drive"), skip: ["A"] }, { label: "Home", path: home }, { label: "Gone", path: join(dir, "gone") }];
  const big = await scanBigFoldersInKesherd(s, roots);
  const bigHere = await scanBigFolders(roots);
  assert.ok(big);
  assert.deepEqual(big.roots, bigHere.roots);

  // Duplicates: equal files of 1 MB and more, a near copy, a hard link and the quarantine.
  const copies = join(dir, "copies");
  const content = Buffer.alloc(1_100_000, 7);
  await mkdir(join(copies, ".kesher_trash"), { recursive: true });
  await mkdir(join(copies, "תת"), { recursive: true });
  for (const name of ["one", join("תת", "two"), join(".kesher_trash", "gone")]) await writeFile(join(copies, name), content);
  const near = Buffer.from(content);
  near[500_000] = 1;
  await writeFile(join(copies, "near"), near);
  await link(join(copies, "one"), join(copies, "one-again"));
  const dupes = await findDuplicatesInKesherd(s, [copies, copies]);
  const dupesHere = await findDuplicates([copies, copies]);
  assert.ok(dupes);
  assert.equal(dupes.groups.length, 1);
  assert.deepEqual({ ...dupes, at: "", ms: 0 }, { ...dupesHere, at: "", ms: 0 });

  // Storage: the cards from kesherd's walk are the cards of the app's own walk.
  const person = join(dir, "person");
  const sized = async (path: string, bytes: number) => {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, "x");
    await truncate(path, bytes);
  };
  await sized(join(person, "Downloads", "setup.exe"), 10);
  await sized(join(person, "Downloads", "a.pdf"), 20);
  await sized(join(person, "Videos", "clip.mov"), 400 * 1024 * 1024);
  await sized(join(person, "Videos", "clip.compressed.mp4"), 30);
  await sized(join(person, "Pictures", "צילום מסך 1.png"), 40);
  await sized(join(person, "Documents", "game", "project.godot"), 50);
  await sized(join(person, "Documents", "game", "one.bin"), 3 * 1024 * 1024);
  await sized(join(person, "Desktop", "one.bin"), 3 * 1024 * 1024);
  await sized(join(person, "Desktop", "node_modules", "skipped.bin"), 60);
  const listing = await walkStorageInKesherd(s, await userFolders(person));
  assert.ok(listing);
  const fromKesherd = await new Storage(person).scanHere(listing);
  const fromApp = await new Storage(person).scanHere();
  assert.deepEqual({ ...fromKesherd.result, at: "" }, { ...fromApp.result, at: "" });
  assert.deepEqual(new Map(fromKesherd.files), new Map(fromApp.files));
  assert.deepEqual(fromKesherd.found, fromApp.found);

  // Drives: the cards from kesherd's walk are the cards of the app's own walk (sizes all differ, so the order is set).
  const disk = join(dir, "disk");
  await sized(join(disk, "Stuff", "temp", "old.log"), 11);
  await sized(join(disk, "Stuff", "cache", "c.bin"), 12);
  await sized(join(disk, "Downloads", "setup.exe"), 13);
  await sized(join(disk, "shots", "Screenshot 1.png"), 14);
  await sized(join(disk, "Videos", "big.mkv"), 600 * 1024 * 1024);
  await sized(join(disk, "game", "package.json"), 15);
  await sized(join(disk, "kesher", "m.part"), 16);
  await sized(join(disk, "inner", "other.bin"), 17);
  const old = new Date(Date.now() - 100 * 86_400_000);
  for (const p of [join("Stuff", "temp", "old.log"), join("Downloads", "setup.exe"), join("shots", "Screenshot 1.png"), join("kesher", "m.part")]) await utimes(join(disk, p), old, old);
  const drive = { id: "d", kind: "fixed" as const, root: disk, totalBytes: 1, freeBytes: 1 };
  const o = { kesherDirs: [join(disk, "kesher")], allRoots: [disk, join(disk, "inner")] };
  const walks = await walkDrivesInKesherd(s, [{ root: disk, others: [join(disk, "inner")] }], o.kesherDirs);
  assert.ok(walks);
  const cardsFromKesherd = await new Storage(person).scanDrivesHere([drive], o, undefined, walks);
  const cardsFromApp = await new Storage(person).scanDrivesHere([drive], o);
  assert.equal(cardsFromApp.result[0]!.cards.length, 7);
  assert.deepEqual(cardsFromKesherd.result, cardsFromApp.result);
  assert.deepEqual(new Map(cardsFromKesherd.files), new Map(cardsFromApp.files));
});
