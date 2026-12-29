import assert from "node:assert/strict";
import { lstat, mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { BACKUP_DAYS, BACKUP_MAX_BYTES, pruneGameBackups } from "./game-backups.js";

const day = 86_400_000;
const now = 1_800_000_000_000;
type BackupFile = [path: string, ageMs: number, size: number];
type BackupCase = {
  name: string;
  root: string;
  files: BackupFile[];
  options: { now: number; days?: number; maxBytes?: number };
};

const inputs: BackupCase[] = [
  {
    name: "old backups go before the size cap is applied",
    root: ".",
    files: [["unity/old", 40 * day, 10], ["unity/a", 3 * day, 10], ["unity/b", 2 * day, 10], ["unity/c", day, 10]],
    options: { now, maxBytes: 20 },
  },
  { name: "missing root", root: "missing", files: [], options: { now } },
  { name: "empty root", root: ".", files: [], options: { now } },
  { name: "root is a file", root: "file", files: [["file", 40 * day, 10]], options: { now } },
  {
    name: "regular engine entries and nested directories are skipped",
    root: ".",
    files: [["root-file", 40 * day, 10], ["unity/nested/file", 40 * day, 10], ["unity/old", 40 * day, 10]],
    options: { now },
  },
  {
    name: "default age cutoff is inclusive",
    root: ".",
    files: [["unity/at-cutoff", 30 * day, 1], ["unity/before-cutoff", 30 * day + 1, 1]],
    options: { now },
  },
  {
    name: "Hebrew names and equal timestamps across engines",
    root: ".",
    files: [["יוניטי/גיבוי", day, 4], ["godot/b", day, 4], ["godot/a", day, 4]],
    options: { now, days: 1, maxBytes: 8 },
  },
  {
    name: "custom fractional age limit",
    root: ".",
    files: [["unity/too-old", day / 2 + 1, 1], ["unity/at-cutoff", day / 2, 1]],
    options: { now, days: 0.5 },
  },
  {
    name: "zero-byte cap keeps an empty backup when the total fits",
    root: ".",
    files: [["unity/nonempty", day, 1], ["godot/empty", 0, 0]],
    options: { now, maxBytes: 0 },
  },
];

test("game backup pruning matches the golden cases", async () => {
  assert.equal(BACKUP_DAYS, 30);
  assert.equal(BACKUP_MAX_BYTES, 500 * 1024 * 1024);
  const scratch = fileURLToPath(new URL("../../../.kesher-tmp/", import.meta.url));
  await mkdir(scratch, { recursive: true });
  const cases = [];
  for (const input of inputs) {
    const folder = await mkdtemp(join(scratch, "game-backups-ts-"));
    try {
      for (const [name, age, size] of input.files) {
        const path = join(folder, name);
        await mkdir(dirname(path), { recursive: true });
        await writeFile(path, "x".repeat(size));
        const time = new Date(input.options.now - age);
        await utimes(path, time, time);
      }
      const removed = await pruneGameBackups(join(folder, input.root), input.options);
      const remaining = [];
      for (const [name] of input.files) {
        const entry = await lstat(join(folder, name)).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== "ENOENT") throw error;
          return undefined;
        });
        if (entry) remaining.push(name);
      }
      cases.push({ ...input, result: { removed, remaining } });
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  }
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("game_backups", cases);
  assert.deepEqual(readGolden("game_backups").map((entry: unknown) => JSON.stringify(entry)),
    cases.map((entry) => JSON.stringify(entry)));
});
