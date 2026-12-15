import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BG_MODELS, BgRemover, LAMA_RUNNER, LAMA_URL } from "./bg-remove.js";

test("the background remover: not set up says so; only known models and real pictures are taken", async () => {
  const b = new BgRemover(await mkdtemp(join(tmpdir(), "bg-")), async () => "uv");
  assert.equal(b.status().installed, false);
  await assert.rejects(b.remove(Buffer.from("89504e47", "hex")), /Set up the background remover/);
});

test("Segment Anything needs a point", async () => {
  const { mkdir, writeFile } = await import("node:fs/promises");
  const dir = await mkdtemp(join(tmpdir(), "bg-"));
  const py = join(dir, "venv", process.platform === "win32" ? "Scripts" : "bin");
  await mkdir(py, { recursive: true });
  await writeFile(join(py, process.platform === "win32" ? "python.exe" : "python"), "");
  await writeFile(join(dir, "runner.py"), "");
  const b = new BgRemover(dir, async () => "uv");
  await assert.rejects(b.remove(Buffer.from("89504e470d0a1a0a", "hex"), "sam"), /Tap a point/);
  // The eraser (LaMa) reads the hole from a PNG's clear pixels, so a JPEG is refused before anything runs.
  await assert.rejects(b.remove(Buffer.from("ffd8ffe0", "hex"), "lama"), /needs a PNG/);
});

test("the eraser's runner reads the hole from the alpha and replaces only the hole", () => {
  assert.ok(BG_MODELS.includes("lama"));
  assert.match(LAMA_RUNNER, /getchannel\("A"\)/);
  assert.match(LAMA_RUNNER, /rgb\.paste\(res, \(0, 0\), hole\)/);
  assert.match(LAMA_URL, /^https:\/\/huggingface\.co\/.+\.onnx$/);
});
