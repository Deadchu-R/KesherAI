import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { KesherConfigSchema } from "./config.js";
import { changeFoldersInKesherd } from "./routes/models.js";
import type { KesherServices } from "./services.js";

const TOKEN = "test-token-0123456789";

test("the folder change is made from kesherd's patch like the app makes it, and left to the app when kesherd is off or declines", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "kesher-models-folders-"));
  const asked: string[] = [];
  let answer: { status: number; body: string } = { status: 200, body: "{}" };
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c: Buffer) => (body += c.toString()));
    req.on("end", () => {
      asked.push(`${req.method} ${req.url?.split("?")[0]} ${body}`);
      res.setHeader("content-type", "application/json");
      res.writeHead(answer.status).end(answer.body);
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
  const services = (enabled: boolean, config: Record<string, unknown> = {}) => {
    const s = { config: KesherConfigSchema.parse({ kesherd: { enabled }, ...config }), paths: { root, models: join(root, "models") } };
    return s as unknown as Pick<KesherServices, "config" | "paths" | "kesherd">;
  };
  const mine = join(root, "mine");
  const lm = join(root, "lm");

  // Off: kesherd is not asked.
  assert.equal(await changeFoldersInKesherd({ folders: [] }, services(false)), false);
  assert.equal(asked.length, 0);

  // A patch: the download folder, the old one kept as a folder, the list as given.
  const s = services(true, { modelFolders: [{ folder: "/old", source: "Old" }] });
  answer = { status: 200, body: JSON.stringify({ patch: { modelsDir: mine, modelFolders: [{ folder: lm, source: "LM Studio" }] } }) };
  const body = { modelsDir: mine, folders: [{ folder: lm, source: "LM Studio" }] };
  assert.equal(await changeFoldersInKesherd(body, s), true);
  assert.equal(asked[0], `PUT /api/models/folders ${JSON.stringify(body)}`);
  assert.equal(s.config.modelsDir, mine);
  assert.equal(s.paths.models, mine);
  assert.deepEqual(s.config.modelFolders, [{ folder: lm, source: "LM Studio" }]);
  // The settings file's bytes are what the app's own change gives: the same keys, set the same way.
  const own = services(true, { modelFolders: [{ folder: "/old", source: "Old" }] });
  own.config.modelsDir = mine;
  own.config.modelFolders = [{ folder: lm, source: "LM Studio" }];
  assert.equal(JSON.stringify(s.config), JSON.stringify(own.config));

  // Back to the default: the setting is removed and the folder is the app's own.
  answer = { status: 200, body: '{"patch":{"modelsDir":null}}' };
  assert.equal(await changeFoldersInKesherd({ modelsDir: null }, s), true);
  assert.equal("modelsDir" in s.config, false);
  assert.equal(s.paths.models, join(root, "models"));
  assert.equal(s.config.modelFolders.length, 1, "the folders are left as they are");

  // Declined, a patch of another setting, or a bad shape: nothing changes, the app does it.
  const keep = JSON.stringify(s.config);
  for (const reply of [
    { status: 503, body: '{"error":"left to the app"}' },
    { status: 200, body: '{"patch":{"token":"x"}}' },
    { status: 200, body: '{"patch":{"modelsDir":"relative"}}' },
    { status: 200, body: '{"patch":{"modelFolders":[{"folder":1,"source":"a"}]}}' },
    { status: 200, body: "not json" },
  ]) {
    answer = reply;
    assert.equal(await changeFoldersInKesherd({ folders: [] }, s), false, reply.body);
    assert.equal(JSON.stringify(s.config), keep);
  }
  assert.equal(await changeFoldersInKesherd([], s), false);
});
