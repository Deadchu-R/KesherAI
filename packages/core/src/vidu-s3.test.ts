import { describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  findViduS3Variant,
  VIDU_S3_DEFAULT_ENABLED,
  VIDU_S3_PREFLIGHT,
  VIDU_S3_VARIANTS,
  viduS3PreflightWarnings,
} from "./vidu-s3.js";

describe("Vidu S3 optional video models", () => {
  test("defaults to opt-in/disabled", () => {
    assert.equal(VIDU_S3_DEFAULT_ENABLED, false, "Vidu S3 must be disabled until the user opts in");
  });

  test("defines Avatar and Editing variants with multi-GPU support", () => {
    const ids = VIDU_S3_VARIANTS.map((v) => v.id);
    assert.ok(ids.includes("vidu-s3-avatar"), "Avatar variant is defined");
    assert.ok(ids.includes("vidu-s3-editing"), "Editing variant is defined");
    for (const v of VIDU_S3_VARIANTS) {
      assert.equal(v.multiGpu, true, `${v.name} supports multi-GPU / remote-node targets`);
      assert.ok(v.diskGb >= 70 && v.diskGb <= 150, `${v.name} disk need is within 70–150 GB`);
      assert.ok(v.vramMb > 0, `${v.name} declares a VRAM need`);
      assert.ok(v.license.length > 0, `${v.name} has a license/terms notice`);
    }
  });

  test("surfaces disk warning when free space is below the variant's need", () => {
    const avatar = findViduS3Variant("vidu-s3-avatar")!;
    const warnings = viduS3PreflightWarnings(avatar, 50, 30_000, true);
    const disk = warnings.find((w) => w.kind === "disk");
    assert.ok(disk, "disk warning is present");
    assert.match(disk.message, /needs about 70 GB free/i);
    assert.match(disk.message, /50\.0 GB is available/i);
  });

  test("surfaces informational disk notice within the 70–150 GB range", () => {
    const editing = findViduS3Variant("vidu-s3-editing")!;
    const warnings = viduS3PreflightWarnings(editing, 200, 40_000, true);
    const disk = warnings.find((w) => w.kind === "disk");
    assert.ok(disk, "disk notice is present even when space suffices");
    assert.match(disk.message, /will use about 150 GB/i);
    assert.match(disk.message, /range 70–150 GB/i);
  });

  test("surfaces VRAM warning when free graphics memory is below the variant's need", () => {
    const editing = findViduS3Variant("vidu-s3-editing")!;
    const warnings = viduS3PreflightWarnings(editing, 200, 16_000, true);
    const vram = warnings.find((w) => w.kind === "vram");
    assert.ok(vram, "VRAM warning is present");
    assert.match(vram.message, /needs about 31\.3 GB of graphics memory/i);
    assert.match(vram.message, /15\.6 GB is free/i);
  });

  test("surfaces license warning until the terms are accepted", () => {
    const avatar = findViduS3Variant("vidu-s3-avatar")!;
    const warnings = viduS3PreflightWarnings(avatar, undefined, undefined, false);
    const license = warnings.find((w) => w.kind === "license");
    assert.ok(license, "license warning is present before acceptance");
    assert.match(license.message, /Vidu Open Model License/i);
  });

  test("returns no resource warnings when resources suffice and license is accepted", () => {
    const avatar = findViduS3Variant("vidu-s3-avatar")!;
    const warnings = viduS3PreflightWarnings(avatar, 200, 30_000, true);
    const resourceWarnings = warnings.filter((w) => w.kind !== "license");
    // Disk notice may still appear; only blocking warnings matter here.
    const blocking = resourceWarnings.filter((w) => !(w.kind === "disk" && /will use about/i.test(w.message)));
    assert.equal(blocking.length, 0, "no blocking disk/VRAM warnings when resources suffice");
  });

  test("preflight thresholds cover the documented 70–150 GB disk range and 24 GB VRAM floor", () => {
    assert.equal(VIDU_S3_PREFLIGHT.minDiskGb, 70);
    assert.equal(VIDU_S3_PREFLIGHT.maxDiskGb, 150);
    assert.equal(VIDU_S3_PREFLIGHT.minVramMb, 24_000);
  });
});