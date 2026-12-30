import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { feedName, parseFeed, parseRange, safeFeedFile } from "./update-feed.js";

/** Where the golden fixtures are kept (the same place tools/identity/golden.mjs writes); `KESHER_GOLDEN_DIR` moves it. */
const FIXTURES = process.env.KESHER_GOLDEN_DIR || join(dirname(fileURLToPath(import.meta.url)), "../../../apps/kesherd/crates/kesher-core/tests/fixtures");

const feeds = [
  "version: 1.2.3\nfiles:\n  - url: KesherAI-Setup-1.2.3.exe\n    sha512: abc+/==\n    size: 1234\n  - url: other file.blockmap\n    size: 7\npath: x\n",
  "version: '0.6.698'\r\nfiles:\r\n  - url: \"a.exe\"\r\n    sha512: \"zz\"\r\n    size: 99999999999\r\n",
  "version:\n   2.0.0-beta\nfiles:\n-   url:   b.dmg\n    size: 5\n    sha512: q\n",
  "  version: 3.0\n",
  "version: 1\nfiles:\n  - url: \n  - url: c.AppImage\n    sha512:   \n    size: abc\n",
  "version: ''\nfiles:\n  - url: d.exe\n",
  "files:\n  - url: d.exe\n",
  "",
  "version: 1.0.0\nfiles:\n  - url: ../evil.exe\n    size: 3\n  - url: מִשְׂחָק.exe\n    sha512: h x\n",
];
const names = ["a.exe", "KesherAI Setup 1.0.exe", "a+b-c.d", "_x", " x", "", "a/b", "a\\b", "..", "a..b", ".hidden", "x".repeat(201), "x".repeat(202), "שלום.exe", "a\n", "-a"];
const ranges: Array<[string | null, number]> = [["bytes=0-99", 1000], ["bytes=5-", 1000], ["bytes=0-5000", 1000], ["bytes=999-", 1000], ["bytes=1000-", 1000], ["bytes=9-3", 1000], ["bytes=-5", 1000], ["bytes=0-1,5-9", 1000], ["items=0-1", 1000], ["bytes=0-1\n", 1000], ["bytes=0-", 0], [null, 10], ["", 10], ["bytes=007-08", 100]];

function cases(): unknown[] {
  return [
    ...["darwin", "linux", "win32", "freebsd"].map((platform) => ({ fn: "feedName", in: { platform }, out: feedName(platform as NodeJS.Platform) })),
    ...feeds.map((yml) => ({ fn: "parseFeed", in: { yml }, out: parseFeed(yml) ?? null })),
    ...names.map((name) => ({ fn: "safeFeedFile", in: { name }, out: safeFeedFile(name) })),
    ...ranges.map(([header, size]) => ({ fn: "parseRange", in: { header, size }, out: parseRange(header ?? undefined, size) ?? null })),
  ];
}

test("update-feed writes its golden cases for the Rust port, and reads them back the same", () => {
  const all = cases();
  assert.ok(all.length > 40);
  mkdirSync(FIXTURES, { recursive: true });
  const file = join(FIXTURES, "update_feed.jsonl");
  writeFileSync(file, all.map((c) => `${JSON.stringify(c)}\n`).join(""));
  const back = readFileSync(file, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as unknown);
  assert.deepEqual(back, JSON.parse(JSON.stringify(all)));
  // The cases cover a feed read, a refusal and a range.
  assert.ok(all.some((c) => (c as { fn: string; out: unknown }).fn === "parseFeed" && (c as { out: unknown }).out === null));
});
