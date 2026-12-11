import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ViduS3Provider,
  VIDU_S3_RTX3090_WARNING,
  resolveViduVariant,
  viduS3Factory,
  type ViduS3Options,
} from "./vidu-s3.js";
import type { ProviderConfig } from "./provider.js";

const baseConfig = (opts?: ViduS3Options & { baseUrl?: string }): ProviderConfig => ({
  id: "vidu-test",
  type: "vidu-s3",
  name: "Vidu Test",
  baseUrl: opts?.baseUrl,
  options: opts,
});

test("vidu-s3 config round-trips through JSON (serialization)", () => {
  const config: ProviderConfig = baseConfig({ variant: "editing-pro", vramGiB: 24, licenseKey: "abc" });
  const json = JSON.stringify(config);
  const back = JSON.parse(json) as ProviderConfig;
  const provider = new ViduS3Provider(back);
  assert.equal(provider.variant, "editing-pro");
  assert.equal(provider.vramGiB, 24);
  assert.equal(provider.hasEndpoint, false);
});

test("vidu-s3 flags RTX 3090 (24 GB) for pro variants only", () => {
  assert.equal(viduS3Factory.type, "vidu-s3");
  // Pro + 24 GiB → warning.
  const pPro = new ViduS3Provider(baseConfig({ variant: "avatar-pro", vramGiB: 24 }));
  assert.ok(pPro.capabilities.video);
  // The helper is pure; exercise it directly.
  const warn = require("./vidu-s3.js").viduS3VramWarning as typeof import("./vidu-s3.js").viduS3VramWarning;
  assert.equal(warn("avatar-pro", 24), VIDU_S3_RTX3090_WARNING);
  // Mini on the same card → no warning.
  assert.equal(warn("avatar-mini", 24), "");
  // Pro on a bigger card → no warning.
  assert.equal(warn("avatar-pro", 40), "");
  // Unknown VRAM → no warning.
  assert.equal(warn("avatar-pro", undefined), "");
});

test("vidu-s3 falls back when endpoint URL is unset", async () => {
  const provider = new ViduS3Provider(baseConfig({ variant: "avatar-mini" }));
  assert.equal(provider.hasEndpoint, false);
  assert.equal(await provider.checkHealth(), false);
  await assert.rejects(
    () => provider.generateVideo({ providerModelId: "avatar-mini", prompt: "hi" }),
    /no baseUrl configured/,
  );
  // Models still list so the UI can show metadata even without an endpoint.
  const models = await provider.listModels();
  assert.equal(models.length, 1);
  assert.equal(models[0].providerModelId, "avatar-mini");
});

test("resolveViduVariant defaults to avatar-mini for missing or bad values", () => {
  assert.equal(resolveViduVariant(undefined), "avatar-mini");
  assert.equal(resolveViduVariant({}), "avatar-mini");
  assert.equal(resolveViduVariant({ variant: "not-real" }), "avatar-mini");
  assert.equal(resolveViduVariant({ variant: "editing-mini" }), "editing-mini");
});