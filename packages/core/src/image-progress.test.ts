import { test } from "node:test";
import assert from "node:assert/strict";
import { ImageProgress, imageJobKey } from "./image-progress.js";

test("imageJobKey takes only a plain key", () => {
  assert.equal(imageJobKey("3f2a9c1e-7b1d-4e0a-9a51-2c7d8e9f0a1b"), "3f2a9c1e-7b1d-4e0a-9a51-2c7d8e9f0a1b");
  assert.equal(imageJobKey(["abcdefgh1"]), "abcdefgh1");
  for (const bad of [undefined, "", "short", "../../etc/passwd", "a b c d e f", "x".repeat(65), 12345678]) assert.equal(imageJobKey(bad), undefined, String(bad));
});

test("ImageProgress joins updates, keeps the last preview, and forgets a finished or old request", () => {
  let now = 0;
  const p = new ImageProgress(() => now);
  p.set("job-00001", { device: "Desk-PC", phase: "queued" });
  p.set("job-00001", { phase: "sampling", step: 3, steps: 20, preview: "data:image/jpeg;base64,AA" });
  p.set("job-00001", { step: 4 });
  assert.deepEqual(p.get("job-00001"), { device: "Desk-PC", phase: "sampling", step: 4, steps: 20, preview: "data:image/jpeg;base64,AA" });
  p.done("job-00001");
  assert.equal(p.get("job-00001"), undefined);
  p.set("job-00002", { step: 1 });
  now = 11 * 60_000;
  assert.equal(p.get("job-00002"), undefined);
  p.set("bad key", { step: 1 });
  assert.equal(p.get("bad key"), undefined);
});

test("ImageProgress keeps a bounded number of requests", () => {
  const p = new ImageProgress();
  for (let i = 0; i < 70; i++) p.set(`job-${String(i).padStart(5, "0")}`, { step: i });
  assert.equal(p.get("job-00000"), undefined);
  assert.deepEqual(p.get("job-00069"), { step: 69 });
});
