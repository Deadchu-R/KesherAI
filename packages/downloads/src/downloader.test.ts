import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { DownloadManager, type DownloadJob } from "./downloader.js";
import { estimateFit, type HardwareInfo } from "./hardware.js";
import { ModelStore } from "./model-store.js";

const PAYLOAD = Buffer.alloc(256 * 1024, 7);
const SHA = createHash("sha256").update(PAYLOAD).digest("hex");

/** Serves PAYLOAD with Range support, like Hugging Face's CDN does. */
async function startServer(): Promise<{ server: Server; url: string }> {
  const server = createServer((req, res) => {
    const m = /bytes=(\d+)-/.exec(req.headers.range ?? "");
    const start = m ? Number(m[1]) : 0;
    res.writeHead(m ? 206 : 200, { "content-length": PAYLOAD.length - start });
    res.end(PAYLOAD.subarray(start));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const addr = server.address() as { port: number };
  return { server, url: `http://127.0.0.1:${addr.port}/model.bin` };
}

function waitFor(dm: DownloadManager, status: DownloadJob["status"]): Promise<DownloadJob> {
  return new Promise((resolve) => {
    dm.on("update", (job) => {
      if (job.status === status || job.status === "failed") resolve(job);
    });
  });
}

test("downloads, resumes a partial file and verifies SHA-256", async () => {
  const { server, url } = await startServer();
  try {
    const dir = await mkdtemp(join(tmpdir(), "kesher-dl-"));
    const dest = join(dir, "model.bin");
    // Pretend a previous run stopped half way.
    await writeFile(`${dest}.part`, PAYLOAD.subarray(0, 100_000));

    const dm = new DownloadManager();
    const done = waitFor(dm, "done");
    dm.enqueue({ url, dest, size: PAYLOAD.length, sha256: SHA });
    const job = await done;

    assert.equal(job.status, "done", job.error);
    assert.deepEqual(await readFile(dest), PAYLOAD);
  } finally {
    server.close();
  }
});

test("a wrong hash fails the job", async () => {
  const { server, url } = await startServer();
  try {
    const dir = await mkdtemp(join(tmpdir(), "kesher-dl-"));
    const dm = new DownloadManager();
    const failed = waitFor(dm, "failed");
    dm.enqueue({ url, dest: join(dir, "x.bin"), sha256: "0".repeat(64) });
    const job = await failed;
    assert.equal(job.status, "failed");
    assert.match(job.error ?? "", /SHA-256 mismatch/);
    assert.equal(job.errorKind, "changed");
  } finally {
    server.close();
  }
});

test("estimateFit grades against VRAM and RAM", () => {
  const GB = 1024 ** 3;
  const hw: HardwareInfo = {
    platform: "linux", cpu: "x", ramTotal: 64 * GB, ramFree: 32 * GB, unifiedMemory: false,
    gpus: [{ name: "GPU", vramTotal: 16 * GB, vramFree: 15 * GB }],
  };
  assert.equal(estimateFit(8 * GB, hw), "fits");
  assert.equal(estimateFit(23 * GB, hw), "tight");
  assert.equal(estimateFit(80 * GB, hw), "too-big");
});

test("performance estimates rank models sensibly on a 12 GB RTX 4070 Ti", async () => {
  const { estimatePerformance } = await import("./hardware.js");
  const GB = 1024 ** 3;
  const hw: HardwareInfo = {
    platform: "win32", cpu: "AMD Ryzen 7", ramTotal: 64 * GB, ramFree: 40 * GB, unifiedMemory: false,
    gpus: [{ name: "NVIDIA GeForce RTX 4070 Ti", vramTotal: 12 * GB, vramFree: 11 * GB }],
  };
  const small = estimatePerformance(2.5 * GB, hw);
  const mid = estimatePerformance(9 * GB, hw);
  const moe = estimatePerformance(18.6 * GB, hw, { activeFraction: 0.11 });
  const dense30 = estimatePerformance(18.6 * GB, hw);
  const huge = estimatePerformance(120 * GB, hw);
  assert.equal(small.rating, "good");
  assert.ok(small.tokensPerSecond > mid.tokensPerSecond);
  assert.ok(moe.tokensPerSecond > dense30.tokensPerSecond * 3, "MoE models read only their active experts");
  assert.equal(dense30.rating, "slow");
  assert.equal(huge.rating, "too-big");
  assert.equal(huge.tasks.length, 0);
  assert.deepEqual(small.tasks.map((t) => t.task), ["short-answer", "long-answer", "read-file", "load"]);
});

test("summarizeCard keeps the first real paragraphs of a model card", async () => {
  const { summarizeCard, parametersFromName } = await import("./huggingface.js");
  const card = `---\nlicense: apache-2.0\n---\n# Qwen3-8B\n\n<img src="x.png">\n\n[![badge](b.svg)](https://x)\n\n**Qwen3** is the latest generation of [large language models](https://qwen.ai) in the Qwen series, with dense and MoE models.\n\n| a | b |\n|---|---|\n\nIt supports thinking and non-thinking modes in one model, switching seamlessly.`;
  assert.equal(
    summarizeCard(card),
    "Qwen3 is the latest generation of large language models in the Qwen series, with dense and MoE models.\n\nIt supports thinking and non-thinking modes in one model, switching seamlessly.",
  );
  assert.equal(parametersFromName("Qwen/Qwen3-8B-GGUF"), "8B");
  assert.equal(parametersFromName("unsloth/Qwen3-Coder-30B-A3B-Instruct-GGUF"), "30B");
  assert.equal(parametersFromName("HuggingFaceTB/SmolLM2-135M-Instruct"), "135M");
  assert.equal(parametersFromName("black-forest-labs/FLUX.1-dev"), undefined);
});

test("pause keeps the part file and resume finishes the download", async () => {
  const { createServer } = await import("node:http");
  const { mkdtemp, readFile } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { DownloadManager } = await import("./downloader.js");
  const data = Buffer.alloc(400_000, 7);
  const srv = createServer((req, res) => {
    const range = /bytes=(\d+)-/.exec(req.headers.range ?? "");
    const start = range ? Number(range[1]) : 0;
    res.writeHead(range ? 206 : 200, { "content-length": String(data.length - start) });
    // Send slowly so there is time to pause.
    let i = start;
    const tick = () => {
      if (i >= data.length) return res.end();
      res.write(data.subarray(i, i + 20_000));
      i += 20_000;
      setTimeout(tick, 15);
    };
    tick();
  });
  await new Promise<void>((ok) => srv.listen(0, "127.0.0.1", ok));
  const url = `http://127.0.0.1:${(srv.address() as { port: number }).port}/f.bin`;
  const dir = await mkdtemp(join(tmpdir(), "kesher-dl-"));
  const dm = new DownloadManager();
  const job = dm.enqueue({ url, dest: join(dir, "f.bin"), size: data.length });
  for (let i = 0; i < 500 && !((dm.list()[0]?.received ?? 0) > 0); i++) await new Promise((r) => setTimeout(r, 10)); // some bytes have arrived
  assert.ok(dm.pause(job.id));
  assert.equal(dm.list()[0]!.status, "paused");
  const got = dm.list()[0]!.received;
  assert.ok(got > 0 && got < data.length);
  dm.retry(job.id);
  for (let i = 0; i < 200 && dm.list()[0]!.status !== "done"; i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(dm.list()[0]!.status, "done");
  assert.deepEqual(await readFile(join(dir, "f.bin")), data);
  srv.closeAllConnections();
  srv.close();
});

test("free space can be read for a folder that does not exist yet", async () => {
  const { freeSpace } = await import("./downloader.js");
  const free = await freeSpace("/tmp/kesher-not-there/deeper");
  assert.ok(free === undefined || free > 0);
});

test("the speed limit slows a download down", async () => {
  const { createServer } = await import("node:http");
  const data = Buffer.alloc(600 * 1024, 7);
  const srv = createServer((_req, res) => {
    res.writeHead(200, { "content-length": String(data.length) });
    res.end(data);
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r()));
  const dir = await mkdtemp(join(tmpdir(), "kesher-limit-"));
  const dm = new DownloadManager();
  dm.limit = 400 * 1024; // 400 KB/s: 600 KB takes about 1.5 s
  const t0 = Date.now();
  const job = dm.enqueue({ url: `http://127.0.0.1:${(srv.address() as { port: number }).port}/f`, dest: join(dir, "f.bin") });
  await new Promise<void>((ok, no) => dm.on("update", (j: { id: string; status: string; error?: string }) => j.id === job.id && (j.status === "done" ? ok() : j.status === "failed" ? no(new Error(j.error)) : undefined)));
  assert.ok(Date.now() - t0 > 1000, `took ${Date.now() - t0} ms`);
  srv.close();
});

test("a failed download says why, and restart starts it again from zero", async () => {
  const { server, url } = await startServer();
  try {
    const dir = await mkdtemp(join(tmpdir(), "kesher-dl-"));
    const dest = join(dir, "r.bin");
    const dm = new DownloadManager();
    const failed = waitFor(dm, "failed");
    const queued = dm.enqueue({ url, dest, sha256: "0".repeat(64) });
    assert.equal((await failed).errorKind, "changed");
    // A stale partial file must be gone after a restart, and the job runs again (and fails the same way here).
    await writeFile(`${dest}.part`, Buffer.alloc(10));
    const again = waitFor(dm, "queued");
    const job = await dm.restart(queued.id);
    assert.equal(job?.received, 0);
    assert.equal(job?.errorKind, undefined);
    assert.equal((await again).status, "queued");
  } finally {
    server.close();
  }
});


test("content store: a checked download goes in; the same file again is linked, not downloaded", async () => {
  let served = 0;
  const server = createServer((req, res) => {
    served++;
    res.writeHead(200, { "content-length": PAYLOAD.length });
    res.end(PAYLOAD);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/model.bin`;
  try {
    const dir = await mkdtemp(join(tmpdir(), "kesher-dl-"));
    const store = new ModelStore(join(dir, ".store"));
    const dm = new DownloadManager();
    dm.storeFor = () => store;
    const first = waitFor(dm, "done");
    dm.enqueue({ url, dest: join(dir, "a", "model.gguf"), size: PAYLOAD.length, sha256: SHA });
    assert.equal((await first).integrity, "ok");
    assert.equal(await store.has(SHA, PAYLOAD.length), true);
    assert.equal(served, 1);
    const dm2 = new DownloadManager();
    dm2.storeFor = () => store;
    const second = waitFor(dm2, "done");
    dm2.enqueue({ url, dest: join(dir, "b", "same.gguf"), size: PAYLOAD.length, sha256: SHA });
    const job = await second;
    assert.equal(job.dedup, "placed");
    assert.equal(served, 1);
    assert.deepEqual(await readFile(join(dir, "b", "same.gguf")), PAYLOAD);
    // A download without a hash is never taken into the store or linked.
    const dm3 = new DownloadManager();
    dm3.storeFor = () => store;
    const third = waitFor(dm3, "done");
    dm3.enqueue({ url, dest: join(dir, "c", "nohash.gguf"), size: PAYLOAD.length });
    assert.equal((await third).dedup, undefined);
    assert.equal(served, 2);
  } finally {
    server.close();
  }
});