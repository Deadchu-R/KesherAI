import { test } from "node:test";
import assert from "node:assert/strict";
import { glanceLevel, glanceLine, healthGlance, type HealthSnapshot } from "./health-glance.js";

const GB = 1024 ** 3;
const snap: HealthSnapshot = {
  reading: {
    drives: [
      { name: "C:", freeBytes: 120 * GB, totalBytes: 1000 * GB },
      { name: "D:", freeBytes: 30 * GB, totalBytes: 2000 * GB },
    ],
    ram: { usedBytes: 18 * GB, totalBytes: 64 * GB },
    cpu: { percent: 34, temp: 62 },
    gpus: [{ name: "RTX 3090", temp: 71, memUsedBytes: 8 * GB, memTotalBytes: 24 * GB }],
  },
  live: {
    model: "qwen3-14b-q4.gguf",
    gpuApps: [
      { pid: 1, name: "llama-server.exe", bytes: 8 * GB, own: true },
      { pid: 2, name: "ollama.exe", bytes: 5 * GB, own: false },
      { pid: 3, name: "game.exe", bytes: 2 * GB, own: false },
    ],
  },
  heavy: { running: { he: "יצירת תמונה", en: "Making an image" }, waiting: [{ he: "וידאו", en: "Video" }] },
  running: { downloads: 2, tasks: ["Fix the hub status"], selfWork: true },
};

test("glance: processor, each card, memory and every drive, with levels", () => {
  const g = healthGlance(snap, false);
  assert.deepEqual(g.tiles.map((t) => [t.id, t.value, t.level]), [
    ["cpu", "34% · 62°C", "ok"],
    ["gpu0", "71°C · 8/24 GB", "ok"],
    ["ram", "18/64 GB", "ok"],
  ]);
  assert.deepEqual(g.drives.map((t) => [t.label, t.value, t.level]), [
    ["C:", "120 GB free of 1000", "ok"],
    ["D:", "30 GB free of 2000", "bad"],
  ]);
  assert.equal(glanceLevel(g), "bad", "a nearly full drive makes the card's dot red");
});

test("glance: the models loaded (the engine by its model, other model programs by name) and what runs now", () => {
  const g = healthGlance(snap, false);
  assert.deepEqual(g.models, ["qwen3-14b-q4.gguf", "ollama · 5 GB"]);
  assert.deepEqual(g.running, ["Making an image", "1 waiting in line", "2 downloads", "Task: Fix the hub status", "Self-work"]);
  const he = healthGlance(snap, true);
  assert.deepEqual(he.running, ["יצירת תמונה", "1 ממתינות לתור", "2 הורדות", "משימה: Fix the hub status", "עבודה עצמית"]);
  assert.equal(he.tiles[0]?.label, "מעבד");
});

test("glance: hot parts and an older PC without the running list", () => {
  const hot = healthGlance({ ...snap, reading: { ...snap.reading, cpu: { percent: 50, temp: 90 }, gpus: [{ name: "", temp: 80, memUsedBytes: 0, memTotalBytes: 0 }] }, running: undefined, heavy: undefined }, false);
  assert.equal(hot.tiles[0]?.level, "bad");
  assert.deepEqual([hot.tiles[1]?.label, hot.tiles[1]?.level], ["Graphics card", "warn"]);
  assert.deepEqual(hot.running, []);
});

test("glance line for the chat card", () => {
  assert.equal(glanceLine(healthGlance(snap, false)), "Processor 34% · 62°C · RTX 3090 71°C · Memory 18/64 GB");
});
