import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import Fastify from "fastify";
import { RUST_FORWARDS, installRustForward } from "../rust-forward.js";
import { modelsForward } from "./models-forward.js";

const keys = (list: string[]) => [...new Set(list)].sort();

test("the list is the routes kesherd's llama.cpp logic answers", async () => {
  const dir = new URL("../../../../apps/kesherd/crates/kesher-core/src/engine_llama/", import.meta.url);
  const answered: string[] = [];
  for (const file of ["engine.rs", "models.rs", "catalog.rs"]) {
    const source = await readFile(new URL(file, dir), "utf8");
    for (const arm of source.matchAll(/\("(GET|PUT|POST)", "(\/api\/[^"]+)"\) =>/g)) answered.push(`${arm[1]} ${arm[2]}`);
  }
  assert.deepEqual(keys(modelsForward.routes.map((r) => `${r.method} ${r.url}`)), keys(answered));
});

test("the group is not registered yet", () => {
  assert.equal(RUST_FORWARDS.some((g) => g.id === "models"), false);
});

test("off, or not ported in kesherd, the app answers a load as before", async () => {
  let asked = 0;
  const kesherd = createServer((_req, res) => {
    asked++;
    res.writeHead(501, { "content-type": "application/json" }).end('{"error":"left to the app"}');
  });
  await new Promise<void>((done) => kesherd.listen(0, "127.0.0.1", done));
  const url = `http://127.0.0.1:${(kesherd.address() as AddressInfo).port}`;
  try {
    for (const owner of ["app", "kesherd"]) {
      const app = Fastify();
      installRustForward(app, { settings: () => ({ enabled: true, owners: { models: owner } }), where: () => ({ target: { url, token: "kesherd-token" } }), dataDir: "/data", groups: [modelsForward] });
      app.post("/api/engines/llamacpp/load", async () => ({ from: "app" }));
      const r = await app.inject({ method: "POST", url: "/api/engines/llamacpp/load", payload: { modelPath: "m.gguf" } });
      assert.deepEqual([r.statusCode, r.json()], [200, { from: "app" }], owner);
      await app.close();
    }
    assert.equal(asked, 1);
  } finally {
    kesherd.closeAllConnections();
    await new Promise<void>((done) => kesherd.close(() => done()));
  }
});
