import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { PIN_MISMATCH_EXIT, pinnedElevate, pinnedStartScript, readPinnedHash } from "./disk-scan-pin.js";

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

async function withExe(hashText: string | undefined, body: string, fn: (exe: string) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), "kesher-pin-"));
  try {
    const exe = join(dir, "kesher-disk-scan.exe");
    await writeFile(exe, body);
    if (hashText !== undefined) await writeFile(`${exe}.sha256`, hashText);
    await fn(exe);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("refuses to start when the hash file is missing", async () => {
  await withExe(undefined, "fake", async (exe) => {
    let ran = false;
    await assert.rejects(pinnedElevate({ run: async () => ((ran = true), 0) })(exe, ["index"]));
    assert.equal(ran, false);
  });
});

test("refuses to start when the exe differs from the hash", async () => {
  await withExe(`${sha("other")}  kesher-disk-scan.exe\n`, "fake", async (exe) => {
    let ran = false;
    await assert.rejects(pinnedElevate({ run: async () => ((ran = true), 0) })(exe, ["index"]), /pinned hash/);
    assert.equal(ran, false);
  });
});

test("starts from the protected copy when the hash matches", async () => {
  await withExe(`${sha("fake")}  kesher-disk-scan.exe\n`, "fake", async (exe) => {
    assert.equal(await readPinnedHash(exe), sha("fake"));
    const scripts: string[] = [];
    await pinnedElevate({ adminDir: "C:\\PF\\KesherAI\\disk-scan", run: async (s) => (scripts.push(s), 0) })(exe, ["index", "--root", "C:"]);
    assert.equal(scripts.length, 1);
    assert.ok(scripts[0]!.includes(sha("fake")));
    assert.ok(scripts[0]!.includes("Start-Process -FilePath $to"), "starts the protected copy, not the source");
    assert.ok(scripts[0]!.includes("C:\\PF\\KesherAI\\disk-scan"));
  });
});

test("a mismatch in the protected copy rejects", async () => {
  await withExe(sha("fake"), "fake", async (exe) => {
    await assert.rejects(pinnedElevate({ run: async () => PIN_MISMATCH_EXIT })(exe, ["index"]), /did not match/);
  });
});

test("the script rejects unsafe input", () => {
  assert.throws(() => pinnedStartScript("a.exe", "d", "xyz", []));
  assert.throws(() => pinnedStartScript("a.exe", "d", sha("a"), ['x"y']));
});
