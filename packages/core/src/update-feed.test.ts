import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { feedName, keepForFeed, keepPrevious, readPrevious } from "./update-feed.js";

// The rollback's kept installer (security scan 30.11): kept with its release's sha512, run only while it still matches.

test("keepPrevious keeps the installer with its sha512; readPrevious refuses a changed file", async () => {
  const root = await mkdtemp(join(tmpdir(), "kesher-prev-"));
  try {
    const feedDir = join(root, "feed");
    const prevDir = join(root, "previous");
    const body = Buffer.from("installer bytes");
    const sha = createHash("sha512").update(body).digest("base64");
    await mkdir(feedDir, { recursive: true });
    await writeFile(join(feedDir, "KesherAI-Setup-0.6.1.exe"), body);
    await writeFile(join(feedDir, feedName("win32")), `version: 0.6.1\nfiles:\n  - url: KesherAI-Setup-0.6.1.exe\n    sha512: ${sha}\n    size: ${body.length}\n`);
    assert.equal(await keepPrevious(feedDir, prevDir, "0.6.1", "win32"), true);
    assert.deepEqual(await readPrevious(prevDir), { version: "0.6.1", file: join(prevDir, "KesherAI-Setup-0.6.1.exe") });
    // Changed on disk after it was kept: not run.
    await writeFile(join(prevDir, "KesherAI-Setup-0.6.1.exe"), "something else");
    assert.equal(await readPrevious(prevDir), undefined);
    // A copy kept before the fingerprint was recorded still works.
    await writeFile(join(prevDir, "previous.json"), JSON.stringify({ version: "0.6.1", name: "KesherAI-Setup-0.6.1.exe" }));
    assert.equal((await readPrevious(prevDir))?.version, "0.6.1");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("after several updates only the installed version's installer and the one before are kept", async () => {
  const root = await mkdtemp(join(tmpdir(), "kesher-prev-"));
  try {
    const feedDir = join(root, "feed");
    const prevDir = join(root, "previous");
    for (const [i, v] of ["0.6.1", "0.6.2", "0.6.3"].entries()) {
      const name = `KesherAI-Setup-${v}.exe`;
      await writeFile(join(root, name), v);
      if (i) await keepPrevious(feedDir, prevDir, `0.6.${i}`, "win32");
      await keepForFeed(feedDir, join(root, name), `version: ${v}\nfiles:\n  - url: ${name}\n    size: ${v.length}\n`, "win32");
    }
    assert.deepEqual((await readdir(feedDir)).sort(), ["KesherAI-Setup-0.6.3.exe", feedName("win32")].sort());
    assert.deepEqual((await readdir(prevDir)).sort(), ["KesherAI-Setup-0.6.2.exe", "previous.json"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
