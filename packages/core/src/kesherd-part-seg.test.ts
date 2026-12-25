import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { KesherConfigSchema } from "./config.js";
import { partSegInKesherd } from "./kesherd-part-seg.js";
import { PartSegmenter, RUNNER } from "./part-seg.js";

test("kesherd's part runner is the app's", async () => {
  const saved = await readFile(new URL("../../../apps/kesherd/crates/kesher-core/src/engines/part_seg_runner.py", import.meta.url), "utf8");
  assert.equal(saved.replace(/\r\n/g, "\n"), RUNNER.replace(/\r\n/g, "\n"));
});

/** A set-up parts engine whose Python cannot run, and a stand-in for kesherd that answers one finished run. */
async function setup(t: TestContext, split: () => object) {
  const root = await mkdtemp(join(tmpdir(), "kesher-parts-"));
  const dir = join(root, "p3sam");
  const python = join(dir, "venv", process.platform === "win32" ? "Scripts/python.exe" : "bin/python");
  await mkdir(dirname(python), { recursive: true });
  await writeFile(python, "");
  await writeFile(join(dir, "paths.json"), JSON.stringify({ code: dir }));
  const asked: Array<Record<string, unknown>> = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c: Buffer) => (body += c.toString()));
    req.on("end", () => {
      res.setHeader("content-type", "application/json");
      if (req.method !== "POST") return res.end(JSON.stringify({ state: "done", split: split() }));
      asked.push(JSON.parse(body) as Record<string, unknown>);
      const work = join(dir, "work", String(asked.at(-1)!.work));
      void mkdir(join(work, "out"), { recursive: true })
        .then(() => writeFile(join(work, "out", "parts.json"), JSON.stringify({ faces: [[0, 0, 0, 1]] })))
        .then(() => res.end(JSON.stringify({ run: 1 })));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const before = { url: process.env.KESHERD_URL, token: process.env.KESHERD_TOKEN };
  process.env.KESHERD_URL = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  process.env.KESHERD_TOKEN = "test-token-0123456789";
  t.after(async () => {
    server.close();
    for (const [name, value] of [["KESHERD_URL", before.url], ["KESHERD_TOKEN", before.token]] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await rm(root, { recursive: true, force: true });
  });
  const segmenter = (enabled: boolean) => new PartSegmenter(dir, async () => "uv", undefined, partSegInKesherd({ config: KesherConfigSchema.parse({ kesherd: { enabled } }), paths: { root } } as never));
  return { dir, asked, segmenter };
}

const GLB = Buffer.concat([Buffer.from("glTF"), Buffer.alloc(16)]);

test("a split goes to kesherd by its work folder's name; a started split is never run twice (K75)", async (t) => {
  let code = 0;
  const f = await setup(t, () => ({ code, tail: "DONE 1" }));
  const on = f.segmenter(true);
  assert.deepEqual(await on.segment(GLB), [[0, 0, 0, 1]]);
  assert.deepEqual(Object.keys(f.asked[0]!), ["kind", "work"]);
  assert.equal(f.asked[0]!.kind, "part-seg");
  assert.match(String(f.asked[0]!.work), /^[0-9a-f-]+$/);
  assert.equal(on.status().log.at(-1), "DONE 1");
  assert.deepEqual(await readdir(join(f.dir, "work")), []);
  code = 1;
  await assert.rejects(on.segment(GLB), /python stopped \(code 1\)/);
  assert.equal(f.asked.length, 2);
  // Off: not asked, and the app's own run starts (this stand-in Python cannot).
  await assert.rejects(f.segmenter(false).segment(GLB));
  assert.equal(f.asked.length, 2);
});
