import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findReceiptFiles } from "./playtest-receipt.js";
import { MAX_SAMPLES, parsePlaytest, playtestTools } from "./playtest-tool.js";

const walk = (n: number) => Array.from({ length: n }, (_, i) => ({ t_ms: i * 100, x: i * 0.1, y: 1, z: 0, vx: 3, vy: 0, vz: 0 }));
const ctx = {} as never;

test("a fall and an error line give two receipts; a clean run gives none", async () => {
  const dir = await mkdtemp(join(tmpdir(), "playtest-"));
  try {
    const tool = playtestTools({ dataDir: () => dir })[0]!;
    // Falls 30 m/s (under the clip speed) until below the floor limit.
    const positions = [...walk(10), ...[1, 2, 3, 4, 5].map((i) => ({ t_ms: 900 + i * 1000, x: 1, y: 1 - i * 30, z: 0 }))];
    const logs = [{ kind: "error", category: "Shader", text: "Shader error in 'Lit'" }];
    const r = await tool.run({ engine: "unity", project: "Demo", scene: "Main", positions, logs }, ctx);
    assert.match(r.output, /2 receipt/);
    assert.match(r.output, /Fell through the floor/);
    assert.match(r.output, /Shader error/);
    assert.equal((await findReceiptFiles(dir, "Demo")).length, 2);

    const clean = await tool.run({ engine: "unity", project: "Clean", positions: walk(10), logs: [] }, ctx);
    assert.match(clean.output, /No bugs/);
    assert.equal((await findReceiptFiles(dir, "Clean")).length, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("input is checked and capped", () => {
  assert.match(parsePlaytest({ project: "A" }) as string, /engine/);
  assert.match(parsePlaytest({ engine: "unity" }) as string, /project/);
  assert.match(parsePlaytest({ engine: "unity", project: "A", positions: walk(MAX_SAMPLES + 1) }) as string, /At most/);
  assert.match(parsePlaytest({ engine: "unity", project: "A", positions: [{ t_ms: 1 }] }) as string, /positions\[0\]/);
  assert.match(parsePlaytest({ engine: "unity", project: "A", logs: [{ kind: "x", text: "a" }] }) as string, /kind/);
});
