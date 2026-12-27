/**
 * K137 and K139 (docs/KESHERD.md, part 6E): kesherd's Unity command line and fast path are Rust twins that `cargo test`
 * holds to committed golden fixtures. This holds the fixtures to the TypeScript: their generators must still write them.
 */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const root = fileURLToPath(new URL("../../../", import.meta.url));
// The fixtures hold paths of the Unix layout, as their Rust tests do.
const skip = process.platform === "win32" ? "the fixtures hold Unix paths" : false;

for (const name of ["unity-cli", "unity-fast"]) {
  test(`the ${name} golden fixture is what the TypeScript answers today`, { skip }, async (t) => {
    const out = await mkdtemp(join(tmpdir(), "unity-golden-"));
    t.after(() => rm(out, { recursive: true, force: true }));
    await promisify(execFile)(process.execPath, ["--conditions=source", "--import", "tsx", join("tools", "identity", "fixtures", `${name}.ts`)], { cwd: root, env: { ...process.env, KESHER_GOLDEN_DIR: out } });
    const file = `games-${name}.jsonl`;
    const committed = await readFile(join(root, "apps/kesherd/crates/kesher-core/tests/fixtures", file), "utf8");
    // A git checkout may turn the line ends into CRLF.
    assert.equal(await readFile(join(out, file), "utf8"), committed.replaceAll("\r\n", "\n"), `run tools/identity/fixtures/${name}.ts, then cargo test`);
  });
}
