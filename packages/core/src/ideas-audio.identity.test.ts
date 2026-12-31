import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, rm, stat, utimes, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { IdeaAudio, audioUntil, type AudioPolicy } from "./ideas-audio.js";

const DAY = 86_400_000;
const NOW = 1_700_000_000_000;
const TMP = fileURLToPath(new URL("../../../.kesher-tmp/", import.meta.url));
const DAYS: AudioPolicy = { mode: "days", days: 30, capBytes: 5 * 1024 ** 3 };
const FOREVER: AudioPolicy = { ...DAYS, mode: "forever" };
const OFF: AudioPolicy = { ...DAYS, mode: "off" };

interface Entry {
  name: string;
  bytes: number;
  t: number;
  file: boolean;
}

type Step =
  | { op: "adopt"; id: string; name: string; bytes: number }
  | { op: "find" | "remove"; id: string }
  | { op: "cleanup"; policy: AudioPolicy; sessions: string[] }
  | { op: "until"; policy: AudioPolicy; t: number };

function entry(name: string, age = 0, bytes = 10, file = true): Entry {
  return { name, bytes, t: NOW - age * DAY, file };
}

function adopt(id: string, name: string, bytes = 42): Step {
  return { op: "adopt", id, name, bytes };
}

function cleanup(policy: AudioPolicy, ...sessions: string[]): Step {
  return { op: "cleanup", policy, sessions };
}

const setups: { name: string; entries: Entry[]; steps: Step[] }[] = [
  {
    name: "adopt, find, replace, remove twice",
    entries: [],
    steps: [
      adopt("a", "הקלטה.WAV"), { op: "find", id: "a" },
      adopt("a", "replacement.unknown", 11), { op: "find", id: "a" },
      { op: "remove", id: "a" }, { op: "find", id: "a" }, { op: "remove", id: "a" },
      adopt("x".repeat(64), ".wav"), adopt("test-_9", "clip.OGG"),
    ],
  },
  {
    name: "bad session ids and missing directory",
    entries: [],
    steps: [
      cleanup(OFF), { op: "find", id: "missing" },
      adopt("../x", "clip.m4a"), adopt("x\\y", "clip.m4a"), adopt("", "clip.m4a"),
      adopt("עברית", "clip.m4a"), adopt("x".repeat(65), "clip.m4a"), adopt("x\n", "clip.m4a"),
      { op: "find", id: "../x" }, { op: "remove", id: "../x" },
    ],
  },
  {
    name: "expiry boundary, filtered entries, orphan, forever and off",
    entries: [
      entry("old.m4a", 31), entry("boundary.webm", 30), entry("new.ogg", 5),
      entry("ancient.wav", 400), entry("orphan.m4a"), entry("ignored.WAV"),
      entry("folder.wav", 0, 0, false), entry("עברית.wav"), entry(".wav"),
    ],
    steps: [
      cleanup(FOREVER, "old", "boundary", "new", "ancient"),
      cleanup(DAYS, "old", "boundary", "new"),
      { op: "find", id: "boundary" }, { op: "find", id: "folder" },
      { op: "find", id: "ignored" }, cleanup(OFF, "boundary", "new"),
    ],
  },
  {
    name: "cap evicts oldest first and stops at equality",
    entries: [entry("a.m4a", 3, 400), entry("b.m4a", 2, 400), entry("c.m4a", 1, 400)],
    steps: [
      cleanup({ ...DAYS, capBytes: 800 }, "a", "b", "c"),
      cleanup({ ...DAYS, capBytes: 500 }, "a", "b", "c"), { op: "find", id: "c" },
    ],
  },
  {
    name: "tied times and duplicate session ids",
    entries: [entry("a.ogg"), entry("a.wav"), entry("b.m4a")],
    steps: [
      { op: "find", id: "a" }, cleanup({ ...FOREVER, capBytes: 20 }, "a", "b"),
      { op: "find", id: "a" }, { op: "remove", id: "a" }, cleanup(OFF),
    ],
  },
  {
    name: "audioUntil",
    entries: [],
    steps: [
      { op: "until", policy: { ...DAYS, days: 7 }, t: 1000 },
      { op: "until", policy: { ...DAYS, days: 0.5 }, t: 1000 },
      { op: "until", policy: FOREVER, t: 1000 }, { op: "until", policy: OFF, t: 1000 },
    ],
  },
];

async function run(setup: (typeof setups)[number]) {
  const base = await mkdtemp(join(TMP, "ideas-audio-"));
  const dir = join(base, "kept");
  const source = join(base, "source");
  const audio = new IdeaAudio(dir, () => NOW);
  try {
    const entries: Entry[] = [];
    if (setup.entries.length) {
      await mkdir(dir);
      for (const item of setup.entries) {
        const path = join(dir, item.name);
        if (item.file) {
          await writeFile(path, Buffer.alloc(item.bytes));
          await utimes(path, item.t / 1000, item.t / 1000);
        } else {
          await mkdir(path);
        }
      }
      for (const name of await readdir(dir)) {
        const item = setup.entries.find((item) => item.name === name);
        assert.ok(item);
        entries.push(item);
      }
    }
    const out = [];
    await mkdir(source);
    for (const step of setup.steps) {
      switch (step.op) {
        case "adopt": {
          const file = join(source, step.name);
          await writeFile(file, Buffer.alloc(step.bytes));
          await utimes(file, NOW / 1000, NOW / 1000);
          let path;
          try {
            path = await audio.adopt(step.id, file);
          } catch (error) {
            assert.ok(error instanceof Error);
            assert.equal(error.message, "Bad session id.");
            out.push({ error: error.message });
            break;
          }
          assert.equal(path, join(dir, basename(path)));
          await assert.rejects(stat(file), { code: "ENOENT" });
          out.push(basename(path));
          break;
        }
        case "find": {
          const kept = await audio.find(step.id);
          if (kept) assert.equal(kept.path, join(dir, basename(kept.path)));
          out.push(kept ? { path: basename(kept.path), bytes: kept.bytes, t: kept.t } : null);
          break;
        }
        case "remove":
          await audio.remove(step.id);
          out.push(null);
          break;
        case "cleanup":
          out.push(await audio.cleanup(step.policy, new Set(step.sessions)));
          break;
        case "until":
          out.push(audioUntil(step.policy, step.t) ?? null);
          break;
      }
    }
    return { name: setup.name, entries, steps: setup.steps, out };
  } finally {
    await rm(base, { recursive: true, force: true });
  }
}

test("ideas audio matches its Rust comparison fixture", async () => {
  await mkdir(TMP, { recursive: true });
  const cases = [];
  for (const setup of setups) cases.push(await run(setup));
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("ideas_audio", cases);
  assert.deepEqual(readGolden("ideas_audio").map((item) => JSON.stringify(item)), cases.map((item) => JSON.stringify(item)));
});
