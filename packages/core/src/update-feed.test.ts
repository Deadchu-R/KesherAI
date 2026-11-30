import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { feedName, keepPrevious, readPrevious } from "./update-feed.js";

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
