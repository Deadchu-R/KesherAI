import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BgRemover, BG_MODELS, pickBgModel } from "./bg-remove.js";

test("one-click Remove background: Auto is BiRefNet HQ on a big computer, Lite on a phone or little memory; BEN2 is offered", () => {
  assert.equal(pickBgModel("auto", { ram: 32 * 1024 ** 3 }), "birefnet-general");
  assert.equal(pickBgModel(undefined, { ram: 32 * 1024 ** 3, lite: true }), "birefnet-general-lite");
  assert.equal(pickBgModel("", { ram: 8 * 1024 ** 3 }), "birefnet-general-lite");
  assert.equal(pickBgModel("ben2-base", { lite: true }), "ben2-base");
  assert.ok((BG_MODELS as readonly string[]).includes("ben2-base"));
});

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
});
