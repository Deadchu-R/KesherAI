import assert from "node:assert/strict";
import { test } from "node:test";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { EMBED_CACHE_MIB, EMBED_PROVIDER, EMBEDDING_MODEL, embedText, embeddingArgs } from "./semantic.js";

const models = ["Qwen3-Embedding-0.6B-Q8_0", "qwen3-embedding", "multilingual-e5-small", "E5-large", "nomic-embed-text-v1.5", "text-embedding-3-small", "llamacpp-embed/מודל", ""];
const texts = ["how do I get my money back", "איך מקבלים החזר כספי", "", "line\nbreak"];
const caches: (number | null | string | undefined)[] = [undefined, null, "512", 0, -1, 0.4, 0.5, 1.5, 1024, 2048, 99_999, 20_480.4, 1e21, Number.POSITIVE_INFINITY, Number.NaN, -0.4];
const versions = [undefined, "", "b12110", "b6730", "b6729", "b6710", "b0", "b", "B6710", "b6710x", "xb6710", "v1", "b-5", "b٣٠"];

const cases: unknown[] = [
  { fn: "constants", out: { model: { repo: EMBEDDING_MODEL.repo, pattern: [EMBEDDING_MODEL.pattern.source, EMBEDDING_MODEL.pattern.flags], fallback: [EMBEDDING_MODEL.fallback.source, EMBEDDING_MODEL.fallback.flags], name: EMBEDDING_MODEL.name, sizeGb: EMBEDDING_MODEL.sizeGb }, provider: EMBED_PROVIDER, cacheMiB: EMBED_CACHE_MIB } },
  ...models.flatMap((modelId) => texts.flatMap((text) => (["query", "doc"] as const).map((kind) => ({ fn: "embedText", in: { modelId, text, kind }, out: embedText(modelId, text, kind) })))),
  ...caches.flatMap((cacheMiB) => versions.map((version) => ({ fn: "embeddingArgs", in: { cacheMiB: Number.isNaN(cacheMiB) || cacheMiB === Number.POSITIVE_INFINITY ? String(cacheMiB) : cacheMiB, version }, out: embeddingArgs(cacheMiB as number | undefined, version) }))),
];

test("semantic: the Rust port's cases match the TypeScript", () => {
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("semantic", cases);
  const golden = readGolden("semantic");
  assert.equal(golden.length, cases.length);
  golden.forEach((g, i) => assert.equal(JSON.stringify(g), JSON.stringify(cases[i])));
});
