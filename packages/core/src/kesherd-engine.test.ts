import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";
import { engineTool, hostedPids, kesherdPrograms } from "./kesherd-engine.js";

const SERVER = "/e/engines/b1/llama-server";

/** A kesherd that answers each request with the next of `answers` (none left: no answer at all), and the host. */
async function kesherd(answers: Array<[number, unknown] | "hang">) {
  const asked: Array<{ to: string; body: Record<string, unknown> | undefined }> = [];
  const server = createServer((req, res) => {
    let text = "";
    req.on("data", (d: Buffer) => (text += d.toString()));
    req.on("end", () => {
      asked.push({ to: `${req.method} ${req.url}`, body: text ? (JSON.parse(text) as Record<string, unknown>) : undefined });
      const next = answers.shift() ?? [404, {}];
      if (next !== "hang") res.writeHead(next[0]).end(JSON.stringify(next[1]));
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const config = { kesherd: { enabled: true }, engines: { llamaServerPath: SERVER } };
  const host = kesherdPrograms({ config, paths: { root: "/e" }, kesherd: { target: async () => ({ url, token: "t".repeat(32) }) } } as unknown as Parameters<typeof kesherdPrograms>[0]);
  return { host, asked, config, close: () => (server.closeAllConnections(), server.close()) };
}

test("only the programs beside the engine the settings name are kesherd's", () => {
  assert.equal(engineTool(SERVER, SERVER), "server");
  assert.equal(engineTool("/e/engines/b1/llama-bench", SERVER), "bench");
  assert.equal(engineTool("/e/engines/b1/rpc-server", SERVER), "rpc");
  assert.equal(engineTool("/e/engines/b2/llama-server", SERVER), undefined);
  assert.equal(engineTool("/e/engines/b1/sh", SERVER), undefined);
  assert.equal(engineTool(SERVER, undefined), undefined);
});

test("a program in kesherd reads like a child process", async () => {
  const k = await kesherd([
    [200, { id: 3, pid: 99_999_999 }],
    [200, { state: "running", code: 0, chunks: [{ err: false, text: "out" }, { err: true, text: "err" }], next: 2 }],
    [200, { state: "ended", code: 1, chunks: [], next: 2 }],
  ]);
  const p = (await k.host(SERVER, ["--jinja"], { LLAMA_API_KEY: "abc" }))!;
  const got: string[] = [];
  p.stdout!.on("data", (d: Buffer) => got.push(`o:${d.toString()}`));
  p.stderr!.on("data", (d: Buffer) => got.push(`e:${d.toString()}`));
  assert.ok(hostedPids.has(99_999_999));
  assert.deepEqual(await once(p, "close"), [1, null]);
  assert.deepEqual(got, ["o:out", "e:err"]);
  assert.equal(p.exitCode, 1);
  assert.ok(!hostedPids.has(99_999_999));
  assert.deepEqual(k.asked[0]!.body!.args, ["--jinja"]);
  assert.equal(k.asked[2]!.to, "GET /v1/engine?id=3&after=2&wait=5");
  k.close();
});

test("off or declined, the app starts it; an unanswered start is given up first", async () => {
  const k = await kesherd([[400, { error: "argument" }]]);
  assert.equal(await k.host(SERVER, ["--x"], {}), undefined);
  k.config.kesherd.enabled = false;
  assert.equal(await k.host(SERVER, [], {}), undefined);
  assert.equal(k.asked.length, 1);
  k.close();
  const slow = await kesherd(["hang", [200, { stopped: true }]]);
  assert.equal(await slow.host(SERVER, [], {}), undefined);
  assert.equal(slow.asked[1]!.to, "POST /v1/engine/stop");
  assert.equal(slow.asked[1]!.body!.key, slow.asked[0]!.body!.key);
  slow.close();
});
