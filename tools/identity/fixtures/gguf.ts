/**
 * Golden fixtures of the GGUF header reader and the model folder scans (K126): what packages/core's gguf.ts,
 * gguf-scan.ts and model-scan.ts answer, for apps/kesherd/crates/kesher-core/tests/engine_gguf.rs to replay.
 * Made-up data only. Posix paths, so run it on Linux.
 */
import { mkdirSync, mkdtempSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { activeFractionFrom, activeFractionOf, mtpLayers, readGgufHeader } from "../../../packages/core/src/gguf.js";
import { listGgufFiles } from "../../../packages/core/src/gguf-scan.js";
import { insideAny, knownModelFolders, matchRecommended, pickEmbedding, scanFolder } from "../../../packages/core/src/model-scan.js";
import { writeGolden } from "../golden.mjs";

const le = (n: bigint | number, bytes: number): Buffer => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(BigInt.asUintN(64, BigInt(n)));
  return b.subarray(0, bytes);
};
const str = (s: string | Buffer): Buffer => Buffer.concat([le(Buffer.from(s).length, 8), Buffer.from(s)]);
const kv = (key: string, type: number, value: Buffer = Buffer.alloc(0)): Buffer => Buffer.concat([str(key), le(type, 4), value]);
const file = (entries: Buffer[], count = entries.length, version = 3): Buffer => Buffer.concat([Buffer.from("GGUF"), le(version, 4), le(0, 8), le(count, 8), ...entries]);
const array = (type: number, count: bigint | number, body: Buffer = Buffer.alloc(0)): Buffer => Buffer.concat([le(type, 4), le(count, 8), body]);
const f32 = (x: number) => { const b = Buffer.alloc(4); b.writeFloatLE(x); return b; };
const f64 = (x: number) => { const b = Buffer.alloc(8); b.writeDoubleLE(x); return b; };

const value = (v: unknown) =>
  typeof v === "bigint" ? { big: String(v) } : typeof v === "number" && !Number.isFinite(v) ? { num: String(v) } : v;
const entries = (h: Map<string, unknown> | undefined) => (h ? [...h].map(([k, v]) => [k, value(v)]) : null);

const root = mkdtempSync(join(tmpdir(), "k126-"));
const cases: unknown[] = [];

const scalars = [
  kv("u8", 0, Buffer.from([250])), kv("i8", 1, Buffer.from([255])), kv("u16", 2, le(500, 2)), kv("i16", 3, le(-500, 2)),
  kv("u32", 4, le(4_000_000_000, 4)), kv("i32", 5, le(-7, 4)), kv("f32", 6, f32(0.1)), kv("bool", 7, Buffer.from([2])),
  kv("u64", 10, le(2n ** 64n - 1n, 8)), kv("i64", 11, le(-(2n ** 63n), 8)), kv("f64", 12, f64(-1.5)), kv("nan", 12, f64(NaN)),
  kv("inf", 6, f32(Infinity)), kv("general.name", 8, str("מודל \u0001")), kv("bad.utf8", 8, str(Buffer.from([0x61, 0xff, 0xfe, 0xe2, 0x82]))), kv("empty", 8, str("")),
];
const moe = (count: Buffer, countType: number, used: Buffer, usedType: number) => [kv("m.expert_count", countType, count), kv("m.expert_used_count", usedType, used)];
const settings = [...moe(le(8, 4), 4, le(2, 4), 4), kv("m.nextn_predict_layers", 4, le(2, 4))];
const tokens = [
  kv("tokenizer.tokens", 9, array(8, 3, Buffer.concat([str(""), str("a token"), str("b")]))),
  kv("tokenizer.ids", 9, array(2, 2, Buffer.from([1, 0, 2, 0]))),
  kv("after", 4, le(9, 4)),
];
const files: Buffer[] = [
  file(scalars), file([...settings, ...tokens]), file([...tokens, ...settings]), file(settings, 3, 99), file(settings, 9),
  file([kv("a", 4, le(1, 4)), kv("a", 4, le(2, 4))]), file([kv("a", 4, le(1, 4)), kv("u", 13), kv("b", 4, le(2, 4))]),
  // Arrays of unknown or nested types skip nothing; long ones run past the end.
  file([kv("x", 9, array(9, 4)), kv("b", 4, le(2, 4))]), file([kv("b", 4, le(2, 4)), kv("x", 9, array(12, 1000))]),
  file([kv("x", 9, array(0, 2n ** 64n - 1n)), kv("b", 4, le(2, 4))]), file([kv("x", 9, array(0, 2n ** 64n - 1n))]),
  file([kv("x", 9, array(8, 1, le(1000, 8)))]), file([kv("x", 9, array(8, 5, str("a")))]),
  file([Buffer.concat([le(2 * 1024 * 1024, 8)])], 1), Buffer.from("fake"), Buffer.from("GGU"), Buffer.alloc(0),
  file(moe(le(4, 4), 4, le(4, 4), 4)), file(moe(str(" 0x10 "), 8, str("3"), 8)), file(moe(le(100, 8), 10, le(1, 4), 5)),
  file(moe(str("sixteen"), 8, le(1, 4), 4)), file([kv("m.nextn_predict_layers", 8, str("1e1"))]), file([kv("m.nextn_predict_layers", 7, Buffer.from([1]))]),
];
const whole = file([...settings, ...tokens]);
for (let n = 4; n < whole.length; n += 3) files.push(whole.subarray(0, n));

for (const [i, bytes] of files.entries()) {
  const path = join(root, `h${i}.gguf`);
  writeFileSync(path, bytes);
  const header = await readGgufHeader(path);
  const max = 24 + (i % 5) * 37;
  cases.push({
    fn: "header",
    hex: bytes.toString("hex"),
    all: entries(header),
    max,
    some: entries(await readGgufHeader(path, max)),
    model: entries(await readGgufHeader(path, 4 * 1024 ** 2, (k) => k.startsWith("tokenizer."))),
    mtp: value(await mtpLayers(path)),
    fraction: (header && activeFractionFrom(header)) ?? null,
    fractionOf: (await activeFractionOf(path, bytes.length, i)) ?? null,
  });
}

const BIG = 50 * 1024 * 1024;
const tree = join(root, "tree");
const made: Array<{ path: string; size?: number; text?: string }> = [];
const weight = (path: string, size = BIG) => made.push({ path, size });
const text = (path: string, body: string) => made.push({ path, text: body });
weight("a/x.GGUF");
weight("a/B.gguf", BIG + 5);
weight("a/b/c/d/e/f/deep.gguf");
weight("a/b/c/d/e/f/g/h/deeper.gguf");
weight(".hidden/y.gguf");
weight("node_modules/ignored.gguf");
weight("venv/ignored.safetensors");
weight("summary.safetensors", BIG + 1);
weight("weights.ONNX");
weight("pickle.pt", BIG + 2);
weight("small.gguf", BIG - 1);
weight("mmproj-x.gguf");
weight("partial.gguf.part");
weight("notes.txt");
weight("hub/models--Example--Qwen3-Embedding-GGUF/snapshots/id/sub/Qwen3-Embedding-Q4_K_M.gguf", BIG + 9);
weight("hub/models--Example--Nomic/snapshots/id/nomic-embed-text.gguf", BIG + 1);
weight("hub/models--Example--E5/snapshots/id/e5-small.gguf", BIG);
weight("hub/loose.bin");
weight("pick/Demo-7B-q4_k_m.gguf", BIG + 3);
weight("pick/demo-7b-Q4_K_M-copy.gguf", BIG + 3);
weight("pick/demo-7b-Q8.gguf", BIG + 30);
weight("ollama/fallback.gguf");
const manifest = JSON.stringify({ layers: [{ mediaType: "config", digest: "sha256:no" }, { mediaType: "application/vnd.ollama.image.model", digest: "sha256:abc" }] });
text("ollama/blobs/sha256-abc", "GGUF made up");
text("ollama/manifests/registry/library/demo/latest", manifest);
text("ollama/manifests/registry/team/demo/large", manifest);
text("ollama/manifests/registry/library/demo/broken", "{error");
text("ollama/manifests/registry/library/demo/none", "{\"layers\":[]}");
text("ollama/manifests/registry/library/demo/gone", manifest.replace("abc", "gone"));
text("empty-ollama/manifests/registry/library/x/y", "{}");
weight("empty-ollama/own.gguf");

for (const f of made) {
  const path = join(tree, f.path);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, f.text ?? "GGUF");
  if (f.size) truncateSync(path, f.size);
}
const rel = (p: string) => relative(tree, p);
const scans: unknown[] = [];
const found = [];
for (const [dir, source, depth] of [["", "Folder", 7], ["", "Folder", 2], ["hub", "Hugging Face", 7], ["pick", "LM Studio", 7], ["ollama", "Custom", 0], ["ollama", "Ollama", 7], ["empty-ollama", "Ollama", 7], ["missing", "Jan", 7]] as const) {
  const models = await scanFolder({ folder: join(tree, dir), source }, depth);
  found.push(...models);
  scans.push({ dir, source, depth, models: models.map((m) => ({ path: rel(m.path), name: m.name, size: m.size, source: m.source, format: m.format })) });
}
const lists = [0, 1, 5, 9].map((depth) => ({ depth, files: listGgufFiles(tree, depth).map(rel) }));
const matches = [["x/Demo-7B-GGUF", "q4_k_m.*\\.gguf$"], ["x/demo-7b", "Q8"], ["x/Qwen3-Embedding-GGUF", "Q4_K_M\\.gguf$"], ["x/other", "."]].map(([repo, pattern]) => {
  const m = matchRecommended(found, repo!, pattern!);
  return { repo, pattern, path: m ? rel(m.path) : null };
});
const embeddings = [found, found.filter((m) => !/qwen/i.test(m.path)), []].map((list) => {
  const m = pickEmbedding(list);
  return { paths: list.map((x) => rel(x.path)), path: m ? rel(m.path) : null };
});
cases.push({ fn: "scan", tree: made, scans, lists, matches, embeddings });

for (const env of [{}, { APPDATA: "/a", LOCALAPPDATA: "/l", HF_HOME: "/hf/", OLLAMA_MODELS: "/o" }])
  cases.push({ fn: "known", env, out: knownModelFolders("/home/made-up", env).map((f) => [f.folder, f.source]) });
for (const [path, folders] of [["/a/b/c", ["/a/b"]], ["/a/b", ["/a/b"]], ["/a/bc", ["/a/b/"]], ["/a/b/../c", ["/a/b"]], ["/a/./b/c", ["/x", "/a//b/"]]] as const)
  cases.push({ fn: "inside", path, folders, out: insideAny(path, folders) });

rmSync(root, { recursive: true, force: true });
writeGolden("gguf", cases);
