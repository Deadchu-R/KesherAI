import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, open, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { KesherConfigSchema } from "./config.js";
import { KesherdModelsMove, deleteInKesherd } from "./kesherd-models.js";
import { phoneModels } from "./routes/models.js";
import type { KesherServices } from "./services.js";

const TOKEN = "test-token-0123456789";

test("model files go to kesherd only when it is on; a refusal leaves them to the app", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "kesher-models-"));
  const asked: string[] = [];
  let refuse = false;
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c: Buffer) => (body += c.toString()));
    req.on("end", () => {
      asked.push(`${req.method} ${req.url?.split("?")[0]} ${body}`);
      res.setHeader("content-type", "application/json");
      if (refuse) return res.writeHead(400).end("{}");
      if (req.method === "POST") return res.end(JSON.stringify({ run: 2 }));
      res.end(JSON.stringify({ state: "done", folders: 1, bytes: 2, files: { freed: 2, files: 1, kept: ["a"] } }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const before = { url: process.env.KESHERD_URL, token: process.env.KESHERD_TOKEN };
  process.env.KESHERD_URL = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  process.env.KESHERD_TOKEN = TOKEN;
  t.after(async () => {
    server.close();
    for (const [name, value] of [["KESHERD_URL", before.url], ["KESHERD_TOKEN", before.token]] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await rm(root, { recursive: true, force: true });
  });
  const services = (enabled: boolean) => ({ config: KesherConfigSchema.parse({ kesherd: { enabled } }), paths: { root } }) as unknown as Pick<KesherServices, "config" | "paths" | "kesherd">;

  assert.equal(await deleteInKesherd(services(false), join(root, "m.gguf")), undefined);
  assert.equal(asked.length, 0, "off: not asked");
  assert.deepEqual(await deleteInKesherd(services(true), "/m.gguf"), { freed: 2, files: 1, kept: ["a"] });
  assert.equal(asked[0], `POST /v1/runs ${JSON.stringify({ kind: "models-delete", path: "/m.gguf" })}`);

  const from = join(root, "old");
  await mkdir(from);
  await writeFile(join(from, "m.gguf"), "12");
  const move = async (enabled: boolean) => {
    const mover = new KesherdModelsMove();
    mover.services = services(enabled);
    mover.start(from, join(root, "models"));
    await mover.idle();
    return mover.status();
  };
  assert.deepEqual((await move(true)).kept, ["a"]);
  assert.ok(await stat(join(from, "m.gguf")), "kesherd's move: the app touched nothing");
  refuse = true;
  assert.equal(await deleteInKesherd(services(true), "/m.gguf"), undefined);
  assert.deepEqual((await move(true)).kept, []);
  assert.ok(await stat(join(root, "models", "m.gguf")), "refused: the app moved it");
});

test("the phone list: the same models, order and ids as kesherd's port/models.rs on the same fixtures", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "kesher-phone-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const models = join(root, "models");
  const other = join(root, "lm");
  await mkdir(join(models, "image"), { recursive: true });
  await mkdir(other);
  const make = async (path: string, mib: number) => {
    const file = await open(path, "w");
    await file.truncate(mib * 1024 * 1024);
    await file.close();
  };
  const files: Array<[string, number]> = [[join(models, "Big.GGUF"), 90], [join(models, "small.gguf"), 60], [join(models, "tiny.gguf"), 10], [join(models, "huge.gguf"), 2000], [join(models, "llava-mmproj.gguf"), 80], [join(models, "m-00001-of-00002.gguf"), 80], [join(models, "half.gguf.part"), 80], [join(models, "image", "pic.gguf"), 80], [join(other, "lm.gguf"), 70]];
  for (const [path, mib] of files) await make(path, mib);
  const services = { config: KesherConfigSchema.parse({ modelFolders: [{ folder: other, source: "LM Studio" }] }), paths: { models } } as unknown as Pick<KesherServices, "config" | "paths" | "kesherd">;
  const id = (path: string) => createHash("sha256").update(path).digest("hex").slice(0, 16);
  const shown = (await phoneModels(services)).map(({ path: _p, ...m }) => m);
  assert.deepEqual(shown, [
    { id: id(join(models, "small.gguf")), name: "small", size: 60 * 1024 ** 2 },
    { id: id(join(other, "lm.gguf")), name: "lm", size: 70 * 1024 ** 2 },
    { id: id(join(models, "Big.GGUF")), name: "Big", size: 90 * 1024 ** 2 },
  ]);
});
