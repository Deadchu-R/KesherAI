import assert from "node:assert/strict";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { benchWithKesherd } from "./kesherd-bench.js";
import { LlamaEngine } from "./llamacpp.js";

test("llama-bench gets the arguments kesherd builds", { skip: process.platform === "win32" }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "bench-"));
  const server = join(dir, "llama-server");
  await writeFile(server, "");
  await writeFile(join(dir, "llama-bench"), '#!/bin/sh\nprintf "%s\\n" "$@"\n');
  await chmod(join(dir, "llama-bench"), 0o755);
  const want = JSON.parse(await readFile(new URL("../../../apps/kesherd/crates/kesher-core/src/calibrate-bench-case.json", import.meta.url), "utf8")) as { model: string; args: string[] };
  const out = await new LlamaEngine({ dir, binaryPath: server, port: 1, args: [] }).bench(want.model, "q8_0", [0, 16384, 49152]);
  assert.deepEqual(out.trim().split("\n"), want.args);
  await rm(dir, { recursive: true, force: true });
});

/** A kesherd that answers each request with the next of `answers`, and the services that ask it. */
async function kesherd(answers: Array<[number, unknown]>, own: string[]) {
  const asked: string[] = [];
  const server = createServer((req, res) => {
    asked.push(`${req.method} ${req.url}`);
    const [status, body] = answers.shift() ?? [404, {}];
    res.writeHead(status).end(JSON.stringify(body));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const s = {
    config: { kesherd: { enabled: true }, engines: { llamaServerPath: "/e/llama-server" } },
    paths: { root: "/e" },
    kesherd: { target: () => ({ url, token: "t".repeat(32) }) },
    engine: { status: () => ({ binaryPath: "/e/llama-server" }), bench: async () => (own.push("own"), "own") },
  } as unknown as Parameters<typeof benchWithKesherd>[0];
  return { s, asked, close: () => server.close() };
}

test("a run kesherd does not start is measured by the app; a started one is never measured twice", async () => {
  const own: string[] = [];
  const refused = await kesherd([[400, { error: "model" }]], own);
  assert.equal(await benchWithKesherd(refused.s, "/m.gguf", "f16", [0]), "own");
  refused.close();
  const done = await kesherd([[200, { run: 1 }], [200, { state: "running" }], [200, { state: "done", bench: { code: 1, stdout: "[1]" } }]], own);
  assert.equal(await benchWithKesherd(done.s, "/m.gguf", "f16", [0]), "[1]");
  done.close();
  const failed = await kesherd([[200, { run: 2 }], [200, { state: "done", bench: { code: null, stdout: "" } }]], own);
  await assert.rejects(benchWithKesherd(failed.s, "/m.gguf", "f16", [0]), /may not fit/);
  failed.close();
  const lost = await kesherd([[200, { run: 3 }]], own);
  await assert.rejects(benchWithKesherd(lost.s, "/m.gguf", "f16", [0]), /lost in kesherd/);
  lost.close();
  assert.deepEqual(own, ["own"]);
});
