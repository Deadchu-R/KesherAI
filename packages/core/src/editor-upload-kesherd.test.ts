import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, readFile, readdir, symlink, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { saveUploadPiece } from "./editor-upload.js";
import { editorUploadRoutes } from "./routes/editor-upload.js";

// The words below are the ones apps/kesherd/crates/kesher-core/tests/port_editor_upload.rs checks on the Rust side.
const REFUSALS: Array<[string, { name: string; id: string; index: number; total: number; size: number }, number, string]> = [
  ["a.exe", { name: "a.exe", id: "upload-0001", index: 0, total: 1, size: 3 }, 415, "This kind of file cannot be opened in the editors (a model, picture, sound or video)."],
  ["empty", { name: "a.png", id: "upload-0001", index: 0, total: 1, size: 0 }, 415, "The file is empty."],
  ["over 1 GB", { name: "a.png", id: "upload-0001", index: 0, total: 1, size: 2_000_000_000 }, 415, "A file up to 1 GB."],
  ["bad id", { name: "a.png", id: "bad id", index: 0, total: 1, size: 3 }, 400, "The upload id is not valid."],
  ["too many pieces", { name: "a.png", id: "upload-0001", index: 0, total: 257, size: 3 }, 400, "Too many pieces."],
  ["bad place", { name: "a.png", id: "upload-0001", index: 1, total: 1, size: 3 }, 400, "This piece's place is not valid."],
  ["size mismatch", { name: "b.png", id: "upload-0004", index: 0, total: 1, size: 9 }, 400, "The pieces do not add up to the file's size."],
];

test("the app refuses a piece with the words kesherd uses, and writes nothing", async () => {
  const folder = await mkdtemp(join(tmpdir(), "kesher-piece-"));
  for (const [label, p, status, message] of REFUSALS) {
    await assert.rejects(saveUploadPiece({ folder, ...p, bytes: Buffer.from("hi!") }), { status, message }, label);
  }
  assert.deepEqual(await readdir(join(folder, "shared")), [], "the half file of a size mismatch is removed");
  assert.deepEqual(await readdir(join(folder, ".upload-tmp")), []);
});

test("nothing is written through a link", async () => {
  const folder = await mkdtemp(join(tmpdir(), "kesher-piece-"));
  const outside = await mkdtemp(join(tmpdir(), "kesher-outside-"));
  await mkdir(folder, { recursive: true });
  try {
    await symlink(outside, join(folder, "shared"), "junction");
  } catch {
    return; // This system does not allow links.
  }
  await assert.rejects(saveUploadPiece({ folder, id: "upload-0001", index: 0, total: 1, name: "a.png", size: 3, bytes: Buffer.from("hi!") }), { status: 400, message: "The upload folder is a link." });
  assert.deepEqual(await readdir(outside), []);
});

test("a piece kesherd took is not written by the app; one it left is written once (K43)", async () => {
  const folder = await mkdtemp(join(tmpdir(), "kesher-piece-"));
  let asked = 0;
  let answer: { status: number; body: string } = { status: 200, body: JSON.stringify({ done: true, name: "from-kesherd.png" }) };
  const fake = createServer((req, res) => {
    asked++;
    req.resume();
    res.writeHead(answer.status, { "content-type": "application/json" }).end(answer.body);
  });
  await new Promise<void>((r) => fake.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(fake.address() as { port: number }).port}`;
  const services = { config: { kesherd: { enabled: true } }, paths: { root: folder }, kesherd: { target: async () => ({ url, token: "t" }) } } as never;
  const app = Fastify();
  app.addContentTypeParser("application/octet-stream", { parseAs: "buffer" }, (_r, b, d) => d(null, b));
  await editorUploadRoutes(app, async () => folder, services);
  const send = (name: string, upload: string, size: number) =>
    app.inject({ method: "POST", url: `/api/conversations/c1/files/piece?name=${name}&upload=${upload}&index=0&total=1&size=${size}`, headers: { "content-type": "application/octet-stream" }, payload: Buffer.from("hi!") });
  try {
    // kesherd wrote: its answer is passed on and the app writes nothing.
    let r = await send("a.png", "upload-0001", 3);
    assert.deepEqual([r.statusCode, r.json()], [200, { done: true, name: "from-kesherd.png" }]);
    assert.equal(asked, 1);
    assert.deepEqual(await readdir(folder), []);
    // kesherd refused: the refusal is passed on, and nothing is written.
    answer = { status: 200, body: JSON.stringify({ refused: { status: 415, error: "The file is empty." } }) };
    r = await send("a.png", "upload-0001", 0);
    assert.deepEqual([r.statusCode, r.json()], [415, { error: "The file is empty." }]);
    assert.deepEqual(await readdir(folder), []);
    // kesherd declined (503): the app writes the piece, once.
    answer = { status: 503, body: "{}" };
    r = await send("a.png", "upload-0002", 3);
    assert.deepEqual([r.statusCode, r.json()], [200, { done: true, name: "a.png" }]);
    assert.equal(asked, 3);
    assert.equal(await readFile(join(folder, "shared", "a.png"), "utf8"), "hi!");
    assert.deepEqual(await readdir(join(folder, "shared")), ["a.png"]);
  } finally {
    await app.close();
    fake.close();
  }
});
