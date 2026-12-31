import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
// @ts-expect-error plain JavaScript helper without types
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { feedName, keepForFeed, keepPrevious, newestFeed, parseFeed, parseRange, readPrevious, safeFeedFile } from "./update-feed.js";

// The Rust port (apps/kesherd/crates/kesher-core/src/update_feed.rs) must give the same results: made-up data only.
// Write the fixture with KESHER_GOLDEN_WRITE=1.

/** A folder's files: a text is a file, null is a folder. */
type Files = Record<string, string | null>;

const sha = (text: string): string => createHash("sha512").update(text).digest("base64");
const feedText = (version: string, name: string, body: string, withSha = true): string =>
  `version: ${version}\nfiles:\n  - url: ${name}\n${withSha ? `    sha512: ${sha(body)}\n` : ""}    size: ${body.length}\n`;

/** Dotted numbers, as the update check compares versions. */
const compare = (a: string, b: string): number => {
  const x = a.split(".").map((n) => Number(n) || 0);
  const y = b.split(".").map((n) => Number(n) || 0);
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0) ? 1 : -1;
  return 0;
};

async function put(dir: string, files: Files): Promise<void> {
  await mkdir(dir, { recursive: true });
  for (const [name, text] of Object.entries(files)) {
    if (text === null) await mkdir(join(dir, name), { recursive: true });
    else await writeFile(join(dir, name), text);
  }
}

/** Every file of a folder, by name (a folder is null). */
async function snapshot(dir: string): Promise<Files> {
  const out: Files = {};
  for (const name of (await readdir(dir, { withFileTypes: true })).map((e) => e.name).sort()) {
    try {
      out[name] = await readFile(join(dir, name), "utf8");
    } catch {
      out[name] = null;
    }
  }
  return out;
}

const relative = (root: string, path: string | undefined): string | null => (path === undefined ? null : path.slice(root.length + 1).split("\\").join("/"));

async function build(): Promise<unknown[]> {
  const cases: unknown[] = [];
  const add = (fn: string, input: unknown, out: unknown): number => cases.push({ fn, in: input, out: out ?? null });

  for (const platform of ["win32", "darwin", "linux", "freebsd", "", "דרווין", "Darwin"]) add("feedName", { platform }, feedName(platform));

  const feeds = [
    "",
    "nothing",
    "version:",
    "version: ''",
    "version: 1.2.3",
    "version: 1.2.3\n",
    "version: '1.2.3'\nfiles:\n",
    'version: "0.6.1"\nfiles:\n  - url: KesherAI-Setup-0.6.1.exe\n    sha512: abc+/==\n    size: 1234\n',
    "version: 0.6.1\nfiles:\n  - url: a.exe\n    size: 5\n  - url: b.exe\n    sha512: xyz\n    size: 7\n    blockMapSize: 9\n",
    "version: 0.6.1\r\nfiles:\r\n  - url: a.exe\r\n    sha512: s1\r\n    size: 5\r\n",
    "  version: 1.0.0\n",
    "files:\n  - url: a.exe\n",
    "version:\n  2.0.0\n",
    "version: 1.0.0\nfiles:\n  - url:\n",
    "version: 1.0.0\nfiles:\n  - url: ''\n    size: 3\n",
    "version: 1.0.0\nfiles:\n  - url: 'my file.exe'\n    size: 3\n",
    "version: 1.0.0\nfiles:\n  - url:   \n    size: 3\n  - url: ok.exe\n",
    "version: 1.0.0\nfiles:\n-   url: a.exe\n    size: 12\n- url: b.exe\n",
    "version: 1.0.0\nfiles:\n  -url: a.exe\n",
    "version: 1.0.0\nfiles:\n  - url: a.exe\n    size: abc\n",
    "version: 1.0.0\nfiles:\n  - url: a.exe\n    size: 007\n",
    "version: 1.0.0\nfiles:\n  - url: a.exe\n    size: 12345678901234567890\n",
    "version: 1.0.0\nfiles:\n  - url: a.exe\n    size: " + "9".repeat(400) + "\n",
    "version: 1.0.0\nfiles:\n  - url: a.exe\n    sha512: ''\n    size: 3\n",
    "version: 1.0.0\nfiles:\n  - url: a.exe\n    sha512:\n      deep\n    size:\n      4\n",
    "version: 1.0.0\n\n\n  - url: a.exe\n\n   - url: b.exe\n",
    "version: 1.0.0\nversion: 2.0.0\n",
    "name: x\nversion: 3.1.4-beta.1\n",
    "version: 1.0.0 # comment\n",
    "version: גרסה-1\nfiles:\n  - url: התקנה.exe\n    sha512: בדיקה\n    size: 10\n",
    "גרסה: 1\n",
    "version: 1.0.0\u2028files:\u2028  - url: a.exe\u2028    size: 8\u2028",
    "version:\u00a01.5\n",
    "\ufeffversion: 1.0.0\n",
    "\ufeff\nversion: 1.0.0\n",
    "version: 1.0.0\nfiles:\n  - url: a.exe\n  - url: b.exe\n    size: 2\n    sha512: h2\n",
    "version: 1.0.0\n- url: a.exe\n  size: 4\n  sha512: q\n",
  ];
  for (const yml of feeds) add("parseFeed", { yml }, parseFeed(yml));

  const names = [
    "a.exe",
    "KesherAI-Setup-0.6.1.exe",
    "My App Setup.exe",
    "_x",
    "9lives",
    "a+b-c.d",
    "",
    ".hidden",
    " leading",
    "-dash",
    "+plus",
    "a..b",
    "..",
    "a/b",
    "a\\b",
    "C:evil",
    "a\nb",
    "a\n",
    "a".repeat(201),
    "a".repeat(202),
    "a".repeat(200),
    "התקנה.exe",
    "é.exe",
    "a b  c",
    "a.",
    "trailing ",
    "a%2e%2e",
    "a~b",
    "a_b-c.d+e f",
  ];
  for (const name of names) add("safeFeedFile", { name }, safeFeedFile(name));

  const ranges: Array<[string | undefined, number]> = [
    ["bytes=0-9", 100],
    ["bytes=0-", 100],
    ["bytes=50-", 100],
    ["bytes=0-1000", 100],
    ["bytes=99-99", 100],
    ["bytes=100-", 100],
    ["bytes=100-200", 100],
    ["bytes=10-5", 100],
    ["bytes=-5", 100],
    ["bytes=0-0", 1],
    ["bytes=0-", 0],
    ["bytes=0-0", 0],
    [undefined, 100],
    ["", 100],
    ["bytes=", 100],
    ["bytes=a-b", 100],
    ["bytes=1-2,4-5", 100],
    ["bytes=1-2-3", 100],
    ["Bytes=1-2", 100],
    ["bytes=1-2 ", 100],
    [" bytes=1-2", 100],
    ["bytes=1-2\n", 100],
    ["bytes=1 -2", 100],
    ["items=1-2", 100],
    ["bytes=007-010", 100],
    ["bytes=0-9", -1],
    ["bytes=0-9", 5],
    ["bytes=5-", 5],
    ["bytes=4-", 5],
    ["bytes=٣-٤", 100],
    ["בייטים=1-2", 100],
    ["bytes=0-9007199254740993", Number("9007199254740993")],
    ["bytes=12345678901234567890-", 100],
    ["bytes=0-4294967296", 5000000000],
  ];
  for (const [header, size] of ranges) add("parseRange", { header: header ?? null, size }, parseRange(header, size));

  const root = await mkdtemp(join(tmpdir(), "kesher-identity-"));
  let n = 0;
  const fresh = (): string => join(root, `t${n++}`);
  try {
    // newestFeed: folders by name; the answer names the folder.
    const newest = async (platform: string, folders: Record<string, Files>): Promise<void> => {
      const base = fresh();
      for (const [folder, files] of Object.entries(folders)) await put(join(base, folder), files);
      const found = newestFeed(Object.keys(folders).map((f) => join(base, f)), compare, platform);
      add("newestFeed", { platform, folders }, found && { folder: relative(base, found.folder), feed: found.feed });
    };
    const b = "installer";
    await newest("win32", {});
    await newest("win32", { a: {} });
    await newest("win32", { a: { "latest.yml": feedText("0.6.1", "a-0.6.1.exe", b), "a-0.6.1.exe": b } });
    await newest("win32", { a: { "latest.yml": feedText("0.6.1", "a-0.6.1.exe", b) } });
    await newest("win32", {
      old: { "latest.yml": feedText("0.6.1", "a-0.6.1.exe", b), "a-0.6.1.exe": b },
      fresh: { "latest.yml": feedText("0.6.10", "a-0.6.10.exe", b), "a-0.6.10.exe": b },
      middle: { "latest.yml": feedText("0.6.2", "a-0.6.2.exe", b), "a-0.6.2.exe": b },
    });
    await newest("win32", {
      one: { "latest.yml": feedText("1.0.0", "a.exe", b), "a.exe": b },
      two: { "latest.yml": feedText("1.0.0", "a.exe", b, false), "a.exe": b },
    });
    await newest("darwin", { m: { "latest-mac.yml": feedText("2.0.0", "a.dmg", b), "a.dmg": b, "latest.yml": feedText("9.0.0", "z.exe", b), "z.exe": b } });
    await newest("linux", { l: { "latest.yml": feedText("2.0.0", "a.AppImage", b), "a.AppImage": b } });
    await newest("linux", { l: { "latest-linux.yml": feedText("2.0.0", "a.AppImage", b), "a.AppImage": b } });
    await newest("win32", { broken: { "latest.yml": "not a feed", "x.exe": b }, good: { "latest.yml": feedText("0.1.0", "x.exe", b), "x.exe": b } });
    await newest("win32", { empty: { "latest.yml": "version: 1.0.0\nfiles:\n" } });
    await newest("win32", { dir: { "latest.yml": null }, good: { "latest.yml": feedText("0.1.0", "x.exe", b), "x.exe": b } });
    await newest("win32", { unsafe: { "latest.yml": "version: 5.0.0\nfiles:\n  - url: ..\n    size: 1\n" }, good: { "latest.yml": feedText("0.1.0", "x.exe", b), "x.exe": b } });
    await newest("win32", { two: { "latest.yml": "version: 5.0.0\nfiles:\n  - url: a.exe\n    size: 1\n  - url: b.exe\n    size: 1\n", "a.exe": b } });
    await newest("win32", { two: { "latest.yml": "version: 5.0.0\nfiles:\n  - url: a.exe\n    size: 1\n  - url: b.exe\n    size: 1\n", "a.exe": b, "b.exe": b } });
    await newest("win32", { heb: { "latest.yml": `version: 1.0.0\nfiles:\n  - url: התקנה.exe\n    size: 1\n`, "התקנה.exe": b }, ok: { "latest.yml": feedText("0.0.1", "ok.exe", b), "ok.exe": b } });

    // keepForFeed: the installer is written to src/<name>, the feed folder may hold older files.
    const keep = async (platform: string, existing: Files, installer: string, body: string | null, yml: string): Promise<void> => {
      const base = fresh();
      await put(join(base, "feed"), existing);
      await mkdir(join(base, "src"), { recursive: true });
      if (body !== null) await writeFile(join(base, "src", installer), body);
      let out: unknown;
      try {
        await keepForFeed(join(base, "feed"), join(base, "src", installer), yml, platform);
        const made = await readdir(base).then((l) => l.includes("feed"));
        out = { done: true, files: made ? await snapshot(join(base, "feed")) : null };
      } catch {
        out = { done: false };
      }
      add("keepForFeed", { platform, existing, installer, body, yml }, out);
    };
    const kb = "kept installer";
    await keep("win32", {}, "a-1.exe", kb, feedText("1.0.0", "a-1.exe", kb));
    await keep("win32", { "latest.yml": "old", "a-0.exe": "old exe", "other.txt": "x" }, "a-1.exe", kb, feedText("1.0.0", "a-1.exe", kb));
    await keep("darwin", { "latest.yml": "keep me" }, "a-1.dmg", kb, feedText("1.0.0", "a-1.dmg", kb, false));
    await keep("linux", {}, "a-1.AppImage", kb, feedText("1.0.0", "a-1.AppImage", kb));
    await keep("win32", { "latest.yml": "unchanged" }, "a-1.exe", kb, feedText("1.0.0", "other.exe", kb));
    await keep("win32", { "latest.yml": "unchanged" }, "a-1.exe", kb, "not a feed");
    await keep("win32", {}, "a-1.exe", null, feedText("1.0.0", "a-1.exe", kb));
    await keep("win32", { sub: null }, "a-1.exe", kb, feedText("1.0.0", "a-1.exe", kb));
    await keep("win32", {}, "a-1.exe", kb, "version: 1.0.0\nfiles:\n  - url: a-1.exe\n    size: 3\n  - url: b.exe\n    sha512: zz\n    size: 4\n  - url: a-1.exe\n    sha512: yy\n    size: 5\n");
    await keep("win32", {}, "a-1.exe", kb, "version: 1.0.0\nfiles:\n  - url: a-1.exe\n");
    await keep("win32", {}, "a-1.exe", kb, "version: 1.0.0\nfiles:\n  - url: a-1.exe\n    size: " + "9".repeat(400) + "\n");
    await keep("win32", { "latest.yml": "x" }, "התקנה.exe", kb, "version: גרסה\nfiles:\n  - url: התקנה.exe\n    sha512: בדיקה\n    size: 14\n");
    await keep("win32", {}, "My App Setup.exe", kb, "version: 2.0.0\nfiles:\n  - url: 'My App Setup.exe'\n    size: 14\n");
    await keep("win32", {}, "a-1.exe", kb, "");

    // keepPrevious then readPrevious (and again after the kept file is changed).
    const previous = async (platform: string, running: string, feed: Files, prev: Files, tamper: Files | null): Promise<void> => {
      const base = fresh();
      await put(join(base, "feed"), feed);
      if (Object.keys(prev).length) await put(join(base, "prev"), prev);
      let out: Record<string, unknown>;
      try {
        const kept = await keepPrevious(join(base, "feed"), join(base, "prev"), running, platform);
        const read = await readPrevious(join(base, "prev"));
        out = { kept, files: await readdir(base).then((l) => (l.includes("prev") ? snapshot(join(base, "prev")) : null)), previous: read && { version: read.version, file: relative(base, read.file) } };
        if (tamper) {
          await put(join(base, "prev"), tamper);
          const again = await readPrevious(join(base, "prev"));
          out.afterTamper = again && { version: again.version, file: relative(base, again.file) };
        }
      } catch {
        out = { error: true };
      }
      add("previous", { platform, running, feed, prev, tamper }, out);
    };
    const pb = "installer bytes";
    const win = "KesherAI-Setup-0.6.1.exe";
    await previous("win32", "0.6.1", { [win]: pb, "latest.yml": feedText("0.6.1", win, pb) }, {}, null);
    await previous("win32", "0.6.1", { [win]: pb, "latest.yml": feedText("0.6.1", win, pb) }, {}, { [win]: "something else" });
    await previous("win32", "0.6.1", { [win]: pb, "latest.yml": feedText("0.6.1", win, pb) }, {}, { "previous.json": JSON.stringify({ version: "0.6.1", name: win }) });
    await previous("win32", "0.6.1", { [win]: pb, "latest.yml": feedText("0.6.1", win, pb, false) }, {}, null);
    await previous("win32", "0.6.2", { [win]: pb, "latest.yml": feedText("0.6.1", win, pb) }, {}, null);
    await previous("win32", "0.6.1", { [win]: pb }, {}, null);
    await previous("win32", "0.6.1", { "latest.yml": feedText("0.6.1", win, pb) }, {}, null);
    await previous("win32", "0.6.1", { [win]: pb, "latest.yml": "garbage" }, {}, null);
    await previous("darwin", "0.6.1", { "a.dmg": pb, "latest-mac.yml": feedText("0.6.1", "a.dmg", pb) }, { "old.dmg": "o", "previous.json": "{}" }, null);
    await previous("win32", "0.6.1", { [win]: pb, "latest.yml": feedText("0.6.1", win, pb) }, { [win]: "stale", "stale.exe": "s" }, null);
    await previous("win32", "0.6.1", { [win]: pb, "latest.yml": `version: 0.6.1\nfiles:\n  - url: gone.exe\n    size: 1\n  - url: ${win}\n    sha512: ${sha(pb)}\n    size: 1\n` }, {}, null);
    await previous("win32", "0.6.1", { [win]: pb, "latest.yml": `version: 0.6.1\nfiles:\n  - url: ..\n    size: 1\n  - url: ${win}\n    size: 1\n` }, {}, null);
    await previous("win32", "0.6.1", { [win]: pb, "latest.yml": feedText("0.6.1", win, pb) }, { sub: null }, null);
    await previous("linux", "גרסה-1", { "a.AppImage": pb, "latest-linux.yml": `version: גרסה-1\nfiles:\n  - url: a.AppImage\n    sha512: ${sha(pb)}\n    size: 1\n` }, {}, null);

    // readPrevious alone, from a folder.
    const read = async (prev: Files): Promise<void> => {
      const base = fresh();
      await put(join(base, "prev"), prev);
      const found = await readPrevious(join(base, "prev"));
      add("readPrevious", { prev }, found && { version: found.version, file: relative(base, found.file) });
    };
    const file = "App-1.exe";
    await read({});
    await read({ "previous.json": "" });
    await read({ "previous.json": "not json" });
    await read({ "previous.json": "null" });
    await read({ "previous.json": "[]" });
    await read({ "previous.json": '"text"' });
    await read({ "previous.json": "12" });
    await read({ "previous.json": "{}" });
    await read({ "previous.json": JSON.stringify({ version: "1", name: file }) });
    await read({ "previous.json": JSON.stringify({ version: "1", name: file }), [file]: "x" });
    await read({ "previous.json": JSON.stringify({ version: 1, name: file }), [file]: "x" });
    await read({ "previous.json": JSON.stringify({ version: "1", name: 5 }), [file]: "x" });
    await read({ "previous.json": JSON.stringify({ version: "1" }), [file]: "x" });
    await read({ "previous.json": JSON.stringify({ name: file }), [file]: "x" });
    await read({ "previous.json": JSON.stringify({ version: "1", name: "../App-1.exe" }), [file]: "x" });
    await read({ "previous.json": JSON.stringify({ version: "1", name: "sub/App-1.exe" }), [file]: "x" });
    await read({ "previous.json": JSON.stringify({ version: "1", name: "" }) });
    await read({ "previous.json": JSON.stringify({ version: "1", name: file, sha512: sha("x") }), [file]: "x" });
    await read({ "previous.json": JSON.stringify({ version: "1", name: file, sha512: sha("y") }), [file]: "x" });
    await read({ "previous.json": JSON.stringify({ version: "1", name: file, sha512: "" }), [file]: "x" });
    await read({ "previous.json": JSON.stringify({ version: "1", name: file, sha512: 7 }), [file]: "x" });
    await read({ "previous.json": JSON.stringify({ version: "1", name: file, sha512: null }), [file]: "x" });
    await read({ "previous.json": JSON.stringify({ version: "1", name: file, sha512: sha("") }), [file]: "" });
    await read({ "previous.json": JSON.stringify({ version: "1", name: file, sha512: sha("x".repeat(300)) }), [file]: "x".repeat(300) });
    await read({ "previous.json": JSON.stringify({ version: "1", name: file, sha512: sha("שלום עולם") }), [file]: "שלום עולם" });
    await read({ "previous.json": JSON.stringify({ version: "גרסה", name: file }), [file]: "x" });
    await read({ "previous.json": JSON.stringify({ version: "1", name: "התקנה.exe" }), "התקנה.exe": "x" });
    await read({ "previous.json": JSON.stringify({ version: "1", name: file }), [file]: null });
    await read({ "previous.json": null });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
  return cases;
}

test("update-feed gives what the Rust port gives (golden update_feed)", async () => {
  const cases = await build();
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("update_feed", cases);
  const golden = readGolden("update_feed") as unknown[];
  assert.equal(golden.length, cases.length);
  for (let i = 0; i < cases.length; i++) assert.equal(JSON.stringify(golden[i]), JSON.stringify(cases[i]), `case ${i}`);
});
