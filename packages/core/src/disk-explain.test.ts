import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { anonPath, anonSegment, explainFolder, folderProfile, parseExplanation } from "./disk-explain.js";

const win = { home: "C:\\Users\\alice", plat: "win32" as const };

test("anonSegment: user name, e-mails and ids are replaced", () => {
  assert.equal(anonSegment("ALICE", "alice"), "<user>");
  assert.equal(anonSegment("backup-alice-2024", "alice"), "backup-<user>-2024");
  assert.equal(anonSegment("someone@example.com", "x"), "<email>");
  assert.equal(anonSegment("{3F2504E0-4F89-11D3-9A0C-0305E82C3301}", "x"), "<id>");
  assert.equal(anonSegment("S-1-5-21-1004336348-1177238915", "x"), "<id>");
  assert.equal(anonSegment("node_modules", "alice"), "node_modules");
});

test("anonPath: home as ~, at most three parents, never the user name", () => {
  assert.deepEqual(anonPath("C:\\Users\\alice\\AppData\\Local\\SomeApp\\Cache", win), { name: "Cache", parent: "~/AppData/Local/SomeApp" });
  assert.deepEqual(anonPath("C:\\ProgramData\\a\\b\\c\\d\\Thing", win), { name: "Thing", parent: "C:/…/b/c/d" });
  assert.deepEqual(anonPath("/var/cache/foo", { home: "/home/u", plat: "linux" }), { name: "foo", parent: "/var/cache" });
  assert.doesNotMatch(JSON.stringify(anonPath("D:\\Data\\alice\\stuff", win)), /alice/i);
});

test("folderProfile: extensions and age shares, no names or contents", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-explain-"));
  try {
    const f = join(dir, "MyCache");
    await mkdir(join(f, "sub"), { recursive: true });
    await writeFile(join(f, "a.bin"), Buffer.alloc(3000));
    await writeFile(join(f, "sub", "b.LOG"), Buffer.alloc(1000));
    await writeFile(join(f, "secret-name.someone@example.com"), Buffer.alloc(0));
    const old = new Date(Date.now() - 400 * 86_400_000);
    await utimes(join(f, "sub", "b.LOG"), old, old);
    const p = await folderProfile(f, { home: dir, plat: process.platform });
    assert.equal(p.name, "MyCache");
    assert.equal(p.parent, "~");
    assert.equal(p.files, 3);
    assert.deepEqual(p.exts.slice(0, 2), [{ ext: "bin", share: 0.75 }, { ext: "log", share: 0.25 }]);
    assert.equal(p.age.week, 0.75);
    assert.equal(p.age.older, 0.25);
    assert.doesNotMatch(JSON.stringify(p), /secret|example|a\.bin/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("explainFolder: sends only the profile; a bad answer becomes unknown", async () => {
  let sent = "";
  const ask = async (_s: string, user: string) => {
    sent = user;
    return '```json\n{"owner":"pip","category":"safe_cache","reason":"Python package cache","confidence":1.4}\n```';
  };
  const profile = { name: "pip", parent: "~/AppData/Local", bytes: 1, files: 1, exts: [], age: { week: 1, month: 0, year: 0, older: 0 }, sampled: false };
  const r = await explainFolder(ask, profile, "en", new AbortController().signal);
  assert.deepEqual(r, { owner: "pip", category: "safe_cache", reason: "Python package cache", confidence: 1 });
  assert.deepEqual(JSON.parse(sent), profile);
  assert.equal(parseExplanation('{"owner":"x","category":"delete_all","reason":"","confidence":0.5}').category, "unknown");
  assert.equal(parseExplanation("no json").category, "unknown");
});
