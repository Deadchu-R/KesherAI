import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { arch, platform, tmpdir } from "node:os";
import { join } from "node:path";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { Speakers, meetingAudioDir } from "./speakers.js";

/** A fake DownloadManager: enqueue records the job and reports it done on the next tick. */
class FakeDownloads extends EventEmitter {
  enqueued: { url: string; dest: string; label: string; id: string }[] = [];

  enqueue(input: { url: string; dest: string; label: string }) {
    const id = `job-${this.enqueued.length + 1}`;
    this.enqueued.push({ ...input, id });
    setImmediate(() => this.emit("update", { id, status: "done" }));
    return { id };
  }
}

function pkgName(): string {
  return `sherpa-onnx-${platform() === "win32" ? "win" : platform()}-${arch()}`;
}

function seed(dir: string, which: string[]) {
  const files: Record<string, string> = {
    addon: join(dir, "node_modules", "sherpa-onnx-node", "sherpa-onnx.js"),
    native: join(dir, "node_modules", pkgName(), "sherpa-onnx.node"),
    segmentation: join(dir, "models", "segmentation.onnx"),
    embedding: join(dir, "models", "embedding.onnx"),
  };
  for (const name of which) {
    const path = files[name];
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, "");
    if (name === "addon") writeFileSync(join(path, "..", "package.json"), "");
  }
}

test("speakers identity", async () => {
  const cases: { fn: string; in: unknown; out: unknown }[] = [];
  // Recorded with `/`: each side joins with its platform's separator.
  const push = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: typeof out === "string" ? out.replaceAll("\\", "/") : out });

  // meetingAudioDir: the id is stripped to word characters and dashes.
  for (const id of ["abc-123", "a b/c.d", "שלום-1", "a_b", "", "!!!", "a😀b", "x..y"]) {
    push("meetingAudioDir", { journalDir: "/journal", id }, meetingAudioDir("/journal", id));
  }

  const dir = mkdtempSync(join(tmpdir(), "speakers-identity-"));
  try {
    // Nothing on disk: not ready, 75 MB still to download, addon not ready.
    const empty = new Speakers(dir, new FakeDownloads());
    push("status", { files: [] }, empty.status());
    push("addonReady", { files: [] }, empty.addonReady);
    push("addonPath", {}, new Speakers("/data/speakers", new FakeDownloads()).addonPath);

    // Diarize before setup: the not-set-up error.
    let error = "";
    try {
      await empty.diarize(new Float32Array(16000));
    } catch (e) {
      error = (e as Error).message;
    }
    push("diarizeNotReady", { files: [] }, { error });

    // All four files present: ready, addon ready, and prepare asks for nothing.
    seed(dir, ["addon", "native", "segmentation", "embedding"]);
    const ready = new Speakers(dir, new FakeDownloads());
    push("status", { files: ["addon", "native", "segmentation", "embedding"] }, ready.status());
    push("addonReady", { files: ["addon", "native"] }, ready.addonReady);
    const downloads = new FakeDownloads();
    const again = new Speakers(dir, downloads);
    await again.prepare();
    push("prepareReady", { files: ["addon", "native", "segmentation", "embedding"] }, { enqueued: downloads.enqueued.length });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  if (process.env.KESHER_GOLDEN_WRITE) {
    writeGolden("speakers", cases);
  } else {
    assert.deepEqual(cases, readGolden("speakers"));
  }
});
