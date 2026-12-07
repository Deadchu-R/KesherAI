import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** The repo root, found from this file (works from src and from a built copy). */
const root = join(dirname(fileURLToPath(import.meta.url)), "../../..");

test("the Companion's copies of the shared helpers have not drifted", () => {
  const r = spawnSync(process.execPath, [join(root, "tools/sync-companion-helpers.mjs"), "--check"], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
});
