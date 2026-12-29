/**
 * Golden cases for the Rust port `update_feed` (apps/kesherd/crates/kesher-core/src/update_feed.rs). With
 * `KESHER_GOLDEN_WRITE=1` the fixture `update_feed.jsonl` is written first; always the fixture is compared with what
 * this file makes of update-feed.ts, each case as its `JSON.stringify` text. Made-up data only.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { feedName, keepForFeed, keepPrevious, newestFeed, parseFeed, parseRange, readPrevious, safeFeedFile } from "./update-feed.js";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";

interface Case {
  fn: string;
  in: unknown;
  out: unknown;
}

const sha = (body: string): string => createHash("sha512").update(body).digest("base64");

/** Dotted numeric order, as the update check compares versions. */
function cmp(a: string, b: string): number {
  const x = a.split(".");
  const y = b.split(".");
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const p = Number(x[i] ?? 0);
    const q = Number(y[i] ?? 0);
    if (p > q) return 1;
    if (p < q) return -1;
  }
  return 0;
}

/** The files of a folder with their text, by name (sorted); an empty object when there is no folder. */
async function listing(dir: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  if (!existsSync(dir)) return out;
  for (const name of (await readdir(dir)).sort()) out[name] = await readFile(join(dir, name), "utf8");
  return out;
}

/** Runs `body` in a fresh folder holding `files` (relative path with `/` to text). */
async function inFolder<T>(files: Record<string, string>, body: (root: string) => Promise<T>): Promise<T> {
  const root = await mkdtemp(join(tmpdir(), "kesher-feed-id-"));
  try {
    for (const [rel, text] of Object.entries(files)) {
      const path = join(root, ...rel.split("/"));
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, text);
    }
    return await body(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

const feedText = (version: string, ...files: Array<[string, string | undefined, number | undefined]>): string =>
  `version: ${version}\nfiles:\n${files.map(([n, s, z]) => `  - url: ${n}\n${s ? `    sha512: ${s}\n` : ""}${z === undefined ? "" : `    size: ${z}\n`}`).join("")}path: ${files[0]?.[0] ?? ""}\nreleaseDate: '2026-01-01T00:00:00.000Z'\n`;

const YMLS = [
  feedText("0.6.1", ["KesherAI-Setup-0.6.1.exe", "abc+/==", 1234]),
  feedText("1.2.3", ["a.exe", undefined, 5], ["b.exe", "QQ==", 6]),
  "",
  "not a feed",
  "version: 1.0.0\n",
  "version:\n  2.0.0\nfiles:\n",
  "version: '3.0.0'\nfiles:\n  - url: 'x y.exe'\n    size: 7\n",
  'version: "4.0.0"\r\nfiles:\r\n  - url: "c.exe"\r\n    sha512: "ZZ=="\r\n    size: 8\r\n',
  "version: \n",
  "version: ''\n",
  "version: 5\nfiles:\n  - url:\n",
  "version: 5\nfiles:\n  - url:\n  - url: d.exe\n    size: 9\n",
  "files:\n  - url: e.exe\n    size: 1\nversion: 6.0.0\n",
  "  version: 7.0.0\n",
  "x version: 7.0.0\n",
  "version: 1\nversion: 2\n",
  "version: 8.0.0\nfiles:\n\t- url: tab.exe\n\t  size: 10\n",
  "version: 8.0.0\nfiles:\n-\turl: tab2.exe\n",
  "version: 8.0.0\nfiles:\n  -url: no-space.exe\n",
  "version: 8.0.0\nfiles:\n  - url: f.exe\n    size: abc\n    sha512:\n",
  "version: 8.0.0\nfiles:\n  - url: f.exe\n    sha512: SS==\n  - url: g.exe\n    size: 12\n",
  "version: 8.0.0\nfiles:\n  - url: h.exe\n    x sha512: no\n    size: 3\nsha512: top\n",
  "version: 9.0.0\nfiles:\n  - url: huge.exe\n    size: 123456789012345678901234567890\n",
  `version: 9.0.1\nfiles:\n  - url: ${"9".repeat(400)}.exe\n    size: ${"9".repeat(400)}\n`,
  "﻿version: 9.1.0\nfiles:\n  - url: bom.exe\n",
  "version: 9.2.0 files:   - url: sep.exe     size: 4 ",
  "version: 9.3.0\rfiles:\r  - url: cr.exe\r    size: 5\r",
  "version: 9.4.0\nfiles:\n  - url:　nbsp.exe\n",
  "version: גרסה\nfiles:\n  - url: קובץ.exe\n    size: 11\n    sha512: שלום\n",
  "version: 10.0.0\nfiles:\n  - url: a.exe\n\n\n  - url: b.exe\n    size: 2\n\n",
  "version: 10.0.0\n\n\n   - url: lead.exe\n",
  "version: 10.0.0\nfiles: [- url: inline.exe]\n",
  "version: 10.0.0\n- url: one.exe - url: two.exe\n",
  "version: 'a'b\n",
  "version: \"\"x\n",
  "version: 11.0.0\nfiles:\n  - url: z.exe\n    size:\n      42\n",
  "version: 11.0.0\nfiles:\n  - url: z.exe\n    size: 4 2\n",
  "version: 11.0.0\nfiles:\n  - url: z.exe\n    size: 1.5\n",
  "version: 11.0.0\nfiles:\n  - url: z.exe\n    size: 00012\n",
  "version: 11.0.0\nfiles:\n  - url: z.exe\n    sha512: 'q'\n    sha512: w\n",
];

const PATHS = [
  "KesherAI-Setup-0.6.1.exe",
  "a",
  "_x",
  "x+y-z.w",
  "a b.exe",
  "a.b",
  "a".repeat(201),
  "a".repeat(202),
  "",
  " a",
  ".hidden",
  "-dash",
  "a/b",
  "a\\b",
  "../a",
  "a..b",
  "..",
  "a:b",
  "C:",
  "קובץ.exe",
  "a\nb",
  "aé",
  "tab\tx",
  "ok.exe ",
];

const RANGES: Array<[string | null, number]> = [
  [null, 1000],
  ["", 1000],
  ["bytes=0-99", 1000],
  ["bytes=0-", 1000],
  ["bytes=500-", 1000],
  ["bytes=0-5000", 1000],
  ["bytes=1000-", 1000],
  ["bytes=999-", 1000],
  ["bytes=999-999", 1000],
  ["bytes=-5", 1000],
  ["bytes=5-2", 1000],
  ["bytes=abc", 1000],
  ["bytes=0-0", 1],
  ["bytes=0-", 0],
  ["bytes=0-0", 0],
  ["bytes=0-9,20-29", 1000],
  [" bytes=0-1", 1000],
  ["BYTES=0-1", 1000],
  ["bytes=0-00", 1000],
  ["bytes=007-9", 1000],
  ["bytes=1-2\n", 1000],
  ["bytes=0-1-2", 1000],
  ["bytes==0-1", 1000],
  ["bytes=0 -1", 1000],
  ["bytes=١-٢", 1000],
  ["בייטים=0-1", 1000],
  ["bytes=99999999999-", 5000000000],
  ["bytes=4999999999-", 5000000000],
  ["bytes=0-99999999999", 5000000000],
  ["bytes=0-1", -1],
  ["items=0-1", 1000],
  ["0-1", 1000],
];

async function build(): Promise<Case[]> {
  const cases: Case[] = [];
  for (const platform of ["darwin", "linux", "win32", "freebsd", "aix", ""]) cases.push({ fn: "feedName", in: { platform }, out: feedName(platform as NodeJS.Platform) });
  for (const yml of YMLS) cases.push({ fn: "parseFeed", in: { yml }, out: parseFeed(yml) ?? null });
  for (const name of PATHS) cases.push({ fn: "safeFeedFile", in: { name }, out: safeFeedFile(name) });
  for (const [header, size] of RANGES) cases.push({ fn: "parseRange", in: { header, size }, out: parseRange(header ?? undefined, size) ?? null });

  // newestFeed: folders under the test folder, the version order of cmp.
  const feed = (v: string, ...names: string[]): string => feedText(v, ...names.map((n): [string, undefined, number] => [n, undefined, 1]));
  const newestCases: Array<{ platform: string; folders: string[]; files: Record<string, string> }> = [
    { platform: "win32", folders: [], files: {} },
    { platform: "win32", folders: ["a"], files: {} },
    { platform: "win32", folders: ["a", "b"], files: { "a/latest.yml": feed("0.6.1", "x.exe"), "a/x.exe": "1", "b/latest.yml": feed("0.6.2", "y.exe"), "b/y.exe": "2" } },
    { platform: "win32", folders: ["b", "a"], files: { "a/latest.yml": feed("0.6.10", "x.exe"), "a/x.exe": "1", "b/latest.yml": feed("0.6.9", "y.exe"), "b/y.exe": "2" } },
    { platform: "win32", folders: ["a", "b"], files: { "a/latest.yml": feed("1.0.0", "x.exe"), "a/x.exe": "1", "b/latest.yml": feed("1.0.0", "y.exe"), "b/y.exe": "2" } },
    { platform: "win32", folders: ["a", "b"], files: { "a/latest.yml": feed("0.6.1", "x.exe"), "a/x.exe": "1", "b/latest.yml": feed("0.7.0", "y.exe") } },
    { platform: "win32", folders: ["a"], files: { "a/latest.yml": feed("0.6.1", "x.exe", "z.exe"), "a/x.exe": "1" } },
    { platform: "win32", folders: ["a"], files: { "a/latest.yml": feed("0.6.1", "../x.exe"), "x.exe": "1" } },
    { platform: "win32", folders: ["a"], files: { "a/latest.yml": feed("0.6.1", "קובץ.exe"), "a/קובץ.exe": "1" } },
    { platform: "win32", folders: ["a"], files: { "a/latest.yml": "version: 1.0.0\n" } },
    { platform: "win32", folders: ["a"], files: { "a/latest.yml": "" } },
    { platform: "win32", folders: ["a"], files: { "a/latest.yml": "not a feed", "a/x.exe": "1" } },
    { platform: "darwin", folders: ["a", "b"], files: { "a/latest.yml": feed("9.0.0", "x.exe"), "a/x.exe": "1", "b/latest-mac.yml": feed("0.1.0", "m.dmg"), "b/m.dmg": "2" } },
    { platform: "linux", folders: ["a", "b"], files: { "a/latest-linux.yml": feed("0.1.0", "l.AppImage"), "a/l.AppImage": "1", "b/latest-linux.yml": feed("0.2.0", "l2.AppImage"), "b/l2.AppImage": "2" } },
    { platform: "win32", folders: ["a", "b", "c"], files: { "a/latest.yml": feed("2.0.0", "x.exe"), "a/x.exe": "1", "b/latest.yml": feed("3.0.0", "y.exe"), "c/latest.yml": feed("4.0.0", "z.exe"), "c/z.exe": "3" } },
    { platform: "win32", folders: ["a"], files: { "a/latest.yml/keep": "a folder with a feed's name" } },
  ];
  for (const c of newestCases) {
    const out = await inFolder(c.files, async (root) => {
      const r = newestFeed(c.folders.map((f) => join(root, f)), cmp, c.platform as NodeJS.Platform);
      return r ? { folder: c.folders.find((f) => join(root, f) === r.folder), feed: r.feed } : null;
    });
    cases.push({ fn: "newestFeed", in: c, out });
  }

  // keepForFeed: the installer under src/, the kept folder is feed/.
  const keepCases: Array<{ platform: string; installer: string; yml: string; files: Record<string, string> }> = [
    { platform: "win32", installer: "src/a.exe", yml: feedText("1.0.0", ["a.exe", "QQ==", 3]), files: { "src/a.exe": "abc" } },
    { platform: "win32", installer: "src/a.exe", yml: feedText("1.0.0", ["a.exe", "QQ==", 3]), files: { "src/a.exe": "abc", "feed/old.exe": "old", "feed/latest.yml": "old feed", "feed/a.exe": "older a" } },
    { platform: "darwin", installer: "src/m.dmg", yml: feedText("1.0.0", ["m.dmg", undefined, 3], ["n.dmg", "NN==", 4]), files: { "src/m.dmg": "abc" } },
    { platform: "linux", installer: "src/l.AppImage", yml: feedText("2.0.0", ["l.AppImage", "LL==", 99]), files: { "src/l.AppImage": "x" } },
    { platform: "win32", installer: "src/a.exe", yml: feedText("1.0.0", ["b.exe", "QQ==", 3]), files: { "src/a.exe": "abc", "feed/old.exe": "old" } },
    { platform: "win32", installer: "src/a.exe", yml: "not a feed", files: { "src/a.exe": "abc", "feed/old.exe": "old" } },
    { platform: "win32", installer: "src/a.exe", yml: "version: 1.0.0\n", files: { "src/a.exe": "abc" } },
    { platform: "win32", installer: "src/a.exe", yml: "", files: { "src/a.exe": "abc" } },
    { platform: "win32", installer: "src/a.exe", yml: "version: 1.0.0\nfiles:\n  - url: a.exe\n", files: { "src/a.exe": "abc" } },
    { platform: "win32", installer: "src/a.exe", yml: "version: 1.0.0\nfiles:\n  - url: a.exe\n    size: 123456789012345678901234567890\n", files: { "src/a.exe": "abc" } },
    { platform: "win32", installer: "src/a.exe", yml: `version: 1.0.0\nfiles:\n  - url: a.exe\n    size: ${"9".repeat(400)}\n`, files: { "src/a.exe": "abc" } },
    { platform: "win32", installer: "src/a.exe", yml: "version: 1.0.0\nfiles:\n  - url: a.exe\n    size: 1\n  - url: a.exe\n    sha512: DD==\n    size: 2\n", files: { "src/a.exe": "abc" } },
    { platform: "win32", installer: "src/שלום.exe", yml: "version: 1.0.0\nfiles:\n  - url: שלום.exe\n    size: 1\n", files: { "src/שלום.exe": "עברית" } },
    { platform: "win32", installer: "src/a.exe", yml: feedText("1.0.0", ["a.exe", "QQ==", 3]), files: { "src/a.exe": "" } },
  ];
  for (const c of keepCases) {
    const out = await inFolder(c.files, async (root) => {
      await keepForFeed(join(root, "feed"), join(root, ...c.installer.split("/")), c.yml, c.platform as NodeJS.Platform);
      return { feed: await listing(join(root, "feed")) };
    });
    cases.push({ fn: "keepForFeed", in: c, out });
  }

  // keepPrevious: the feed folder is feed/, the previous installer goes to previous/.
  const body = "installer bytes";
  const prevCases: Array<{ platform: string; running: string; files: Record<string, string> }> = [
    { platform: "win32", running: "0.6.1", files: { "feed/latest.yml": feedText("0.6.1", ["i.exe", sha(body), body.length]), "feed/i.exe": body } },
    { platform: "win32", running: "0.6.2", files: { "feed/latest.yml": feedText("0.6.1", ["i.exe", sha(body), body.length]), "feed/i.exe": body } },
    { platform: "win32", running: "0.6.1", files: { "feed/latest.yml": feedText("0.6.1", ["i.exe", sha(body), body.length]) } },
    { platform: "win32", running: "0.6.1", files: {} },
    { platform: "win32", running: "0.6.1", files: { "feed/latest.yml": "not a feed" } },
    { platform: "win32", running: "0.6.1", files: { "feed/latest.yml": feedText("0.6.1", ["i.exe", undefined, 1]), "feed/i.exe": body, "previous/old.exe": "old", "previous/previous.json": "{}" } },
    { platform: "win32", running: "0.6.1", files: { "feed/latest.yml": feedText("0.6.1", ["../i.exe", undefined, 1], ["j.exe", "JJ==", 1]), "feed/i.exe": body, "feed/j.exe": "j" } },
    { platform: "win32", running: "0.6.1", files: { "feed/latest.yml": feedText("0.6.1", ["gone.exe", undefined, 1], ["j.exe", undefined, 2]), "feed/j.exe": "j" } },
    { platform: "darwin", running: "1.0.0", files: { "feed/latest-mac.yml": feedText("1.0.0", ["m.dmg", sha("mac"), 3]), "feed/m.dmg": "mac" } },
    { platform: "linux", running: "1.0.0", files: { "feed/latest.yml": feedText("1.0.0", ["m.dmg", undefined, 3]), "feed/m.dmg": "mac" } },
    { platform: "win32", running: "", files: { "feed/latest.yml": "version: 1\n", "feed/x": "x" } },
    { platform: "win32", running: "0.6.1", files: { "feed/latest.yml": feedText("0.6.1", ["שלום.exe", undefined, 1]), "feed/שלום.exe": "x" } },
    { platform: "win32", running: "0.6.1", files: { "feed/latest.yml": feedText("0.6.1", ["q.exe", 'quote"d', 1]), "feed/q.exe": "q" } },
  ];
  for (const c of prevCases) {
    const out = await inFolder(c.files, async (root) => {
      const kept = await keepPrevious(join(root, "feed"), join(root, "previous"), c.running, c.platform as NodeJS.Platform);
      return { kept, previous: await listing(join(root, "previous")) };
    });
    cases.push({ fn: "keepPrevious", in: c, out });
  }

  // readPrevious: everything is in previous/. Bodies of several lengths exercise every block edge of the sha512.
  const readCases: Array<Record<string, string>> = [];
  const meta = (m: unknown): string => JSON.stringify(m);
  for (const n of [0, 1, 111, 112, 127, 128, 129, 239, 240, 300, 5000]) {
    const b = "x".repeat(n);
    readCases.push({ "previous/p.exe": b, "previous/previous.json": meta({ version: `1.${n}`, name: "p.exe", sha512: sha(b) }) });
  }
  const hebrew = "שלום עולם ".repeat(40);
  readCases.push({ "previous/p.exe": hebrew, "previous/previous.json": meta({ version: "גרסה", name: "p.exe", sha512: sha(hebrew) }) });
  readCases.push({ "previous/p.exe": "changed", "previous/previous.json": meta({ version: "1.0", name: "p.exe", sha512: sha("original") }) });
  readCases.push({ "previous/p.exe": "any", "previous/previous.json": meta({ version: "1.0", name: "p.exe" }) });
  readCases.push({ "previous/p.exe": "any", "previous/previous.json": meta({ version: "1.0", name: "p.exe", sha512: 5 }) });
  readCases.push({ "previous/p.exe": "any", "previous/previous.json": meta({ version: "1.0", name: "p.exe", sha512: null }) });
  readCases.push({ "previous/p.exe": "any", "previous/previous.json": '{"version":"1","name":"p.exe","version":"2"}' });
  readCases.push({ "previous/p.exe": "any", "previous/previous.json": '{"name":"p.exe","version":"3","sha512":"zz","sha512":5}' });
  readCases.push({ "previous/previous.json": meta({ version: "1.0", name: "p.exe" }) });
  readCases.push({ "previous/p.exe": "any" });
  readCases.push({});
  readCases.push({ "previous/p.exe": "any", "previous/previous.json": "" });
  readCases.push({ "previous/p.exe": "any", "previous/previous.json": "{not json" });
  readCases.push({ "previous/p.exe": "any", "previous/previous.json": "null" });
  readCases.push({ "previous/p.exe": "any", "previous/previous.json": "[]" });
  readCases.push({ "previous/p.exe": "any", "previous/previous.json": '"text"' });
  readCases.push({ "previous/p.exe": "any", "previous/previous.json": "7" });
  readCases.push({ "previous/p.exe": "any", "previous/previous.json": meta({ version: 1, name: "p.exe" }) });
  readCases.push({ "previous/p.exe": "any", "previous/previous.json": meta({ version: "1.0", name: 2 }) });
  readCases.push({ "previous/p.exe": "any", "previous/previous.json": meta({ version: "1.0" }) });
  readCases.push({ "previous/p.exe": "any", "previous/previous.json": meta({ name: "p.exe" }) });
  readCases.push({ "previous/p.exe": "any", "previous/previous.json": meta({ version: "1.0", name: "../p.exe" }) });
  readCases.push({ "previous/p.exe": "any", "previous/previous.json": meta({ version: "1.0", name: "a/p.exe" }) });
  readCases.push({ "previous/p.exe": "any", "previous/previous.json": meta({ version: "1.0", name: "קובץ.exe" }), "previous/קובץ.exe": "x" });
  readCases.push({ "previous/p.exe": "any", "previous/previous.json": meta({ version: "", name: "p.exe" }) });
  for (const files of readCases) {
    const out = await inFolder(files, async (root) => {
      const r = await readPrevious(join(root, "previous"));
      return r ? { version: r.version, file: r.file.slice(root.length + 1).replaceAll("\\", "/") } : null;
    });
    cases.push({ fn: "readPrevious", in: { files }, out });
  }
  return cases;
}

test("update-feed: the Rust port's golden cases are what the TypeScript makes", async () => {
  const cases = await build();
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("update_feed", cases);
  const golden = readGolden("update_feed") as unknown[];
  assert.equal(golden.length, cases.length);
  for (const [i, c] of cases.entries()) assert.equal(JSON.stringify(golden[i]), JSON.stringify(c), `case ${i} (${c.fn})`);
  // Every exported function has cases.
  for (const fn of ["feedName", "parseFeed", "safeFeedFile", "newestFeed", "keepForFeed", "keepPrevious", "readPrevious", "parseRange"]) assert.ok(cases.some((c) => c.fn === fn), fn);
});
