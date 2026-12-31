import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { relative, resolve } from "node:path";
import { test, type TestContext } from "node:test";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { fastDownload, redact } from "./fast-download.js";
import { filesUnder, ModelsMove } from "./models-move.js";

type Reply = [status: number, chunks?: number[], end?: "drop" | "stall" | "stop"];
type DownloadCase = {
  size: number;
  parts?: number;
  head?: string;
  replies?: Record<string, Reply[]>;
  fallback?: Reply;
};

async function download(ctx: TestContext, input: DownloadCase) {
  const writes: number[][] = [];
  const requests: string[] = [];
  const logs: string[] = [];
  const progress: number[][] = [];
  const waits: number[] = [];
  const effects: string[] = [];
  const stop = new AbortController();
  const stallMs = 1500;
  let stall = () => {};
  const schedule = globalThis.setTimeout;
  ctx.mock.method(globalThis, "setTimeout", (callback: () => void, ms: number) => {
    if (ms === stallMs) {
      stall = callback;
      return schedule(() => {}, 60_000);
    }
    waits.push(ms);
    return schedule(callback, 0);
  });
  ctx.mock.method(Date, "now", () => 1000);
  ctx.mock.method(fs, "open", async (file: string, flags: string) => {
    effects.push(`open ${file} ${flags}`);
    return {
      write: async (_bytes: Uint8Array, _offset: number, length: number, position: number) => {
        writes.push([position, length]);
      },
      close: async () => { effects.push("close"); },
    };
  });
  ctx.mock.method(fs, "rm", async (file: string, opts: { force: boolean }) => {
    effects.push(`rm ${file} ${opts.force}`);
  });
  syncBuiltinESMExports();
  const counts = new Map<string, number>();
  const fetchImpl: typeof fetch = async (url, init) => {
    assert.equal(url, "https://example.invalid/file");
    const headers = new Headers(init?.headers);
    assert.equal(headers.get("x-demo"), "example");
    if (init?.method === "HEAD") {
      assert.equal(init.signal, stop.signal);
      requests.push("HEAD");
      if (input.head === undefined) throw new Error("offline");
      return new Response(null, { headers: { "content-length": input.head } });
    }
    assert.ok(init?.signal);
    const range = headers.get("range") ?? "";
    requests.push(`GET ${range}`);
    const index = counts.get(range) ?? 0;
    counts.set(range, index + 1);
    const reply = input.replies?.[range]?.[index] ?? input.fallback;
    if (!reply) throw new Error("unexpected request");
    const [status, chunks, end] = reply;
    if (end === "stall" || end === "stop") {
      if (end === "stall") stall();
      else stop.abort();
      assert.ok(init.signal.aborted);
      throw new Error("aborted");
    }
    let chunkIndex = 0;
    const body = chunks && new ReadableStream<Uint8Array>({
      pull(controller) {
        const size = chunks[chunkIndex++];
        if (size !== undefined) controller.enqueue(new Uint8Array(size));
        else if (end === "drop") controller.error(new Error("connection dropped"));
        else controller.close();
      },
    }, { highWaterMark: 0 });
    return new Response(body, { status });
  };
  let error: string | null = null;
  try {
    await fastDownload("https://example.invalid/file", "installer", {
      size: input.size, parts: input.parts, stallMs, headers: { "x-demo": "example" },
      signal: stop.signal, fetchImpl, log: (line) => logs.push(line),
      onProgress: (...values) => progress.push(values),
    });
  } catch (err) {
    error = (err as Error).message;
  } finally {
    ctx.mock.restoreAll();
    syncBuiltinESMExports();
  }
  return { requests: requests.sort(), writes: writes.sort(([a], [b]) => a! - b!), logs, waits, effects, progress, error };
}

type MoveCase = {
  nodes: Array<[path: string, kind: number | "dir" | "link"]>;
  from?: string;
  to?: string;
  cancel?: boolean;
  rename?: Record<string, string>;
  copySize?: number;
  mkdirError?: boolean;
  statError?: string;
};

async function move(ctx: TestContext, input: MoveCase) {
  const root = resolve(".kesher-tmp", "model-identity");
  const label = (path: string) => relative(root, path).replaceAll("\\", "/");
  const nodes = new Map(input.nodes);
  const effects: string[] = [];
  ctx.mock.method(Date, "now", () => 1234);
  ctx.mock.method(fs, "readdir", async (path: string, opts: { withFileTypes: boolean }) => {
    assert.ok(opts.withFileTypes);
    const dir = label(path);
    if (nodes.get(dir) !== "dir") throw new Error("missing directory");
    return [...nodes].flatMap(([path, kind]) => {
      const name = path.slice(dir.length + 1);
      return path.startsWith(`${dir}/`) && !name.includes("/") ? [{
        name, isDirectory: () => kind === "dir", isFile: () => typeof kind === "number",
      }] : [];
    });
  });
  ctx.mock.method(fs, "stat", async (path: string) => {
    const key = label(path);
    const size = nodes.get(key);
    if (input.statError === key || typeof size !== "number") throw new Error("no stat");
    return { size };
  });
  ctx.mock.method(fs, "mkdir", async (path: string, opts: { recursive: boolean }) => {
    effects.push(`mkdir ${label(path)} ${opts.recursive}`);
    if (input.mkdirError) throw new Error("mkdir failed");
  });
  ctx.mock.method(fs, "rename", async (from: string, to: string) => {
    effects.push(`rename ${label(from)} ${label(to)}`);
    const failure = input.rename?.[label(from)];
    if (failure) throw Object.assign(new Error(failure), { code: failure });
    nodes.set(label(to), nodes.get(label(from))!);
    nodes.delete(label(from));
  });
  ctx.mock.method(fs, "copyFile", async (from: string, to: string) => {
    effects.push(`copy ${label(from)} ${label(to)}`);
    nodes.set(label(to), input.copySize ?? nodes.get(label(from))!);
  });
  ctx.mock.method(fs, "unlink", async (path: string) => {
    effects.push(`unlink ${label(path)}`);
    nodes.delete(label(path));
  });
  ctx.mock.method(fs, "rm", async (path: string, opts: { force: boolean }) => {
    effects.push(`rm ${label(path)} ${opts.force}`);
    nodes.delete(label(path));
  });
  syncBuiltinESMExports();

  const from = resolve(root, input.from ?? "old");
  const to = resolve(root, input.to ?? "new");
  const mover = new ModelsMove();
  const failure = (err: unknown) => ({
    message: (err as Error).message,
    statusCode: (err as { statusCode?: number }).statusCode ?? null,
  });
  const status = (st: ReturnType<ModelsMove["status"]>) => ({
    running: st.running, from: st.from ? label(st.from) : null, to: st.to ? label(st.to) : null,
    files: st.files, done: st.done, bytes: st.bytes, bytesDone: st.bytesDone,
    kept: st.kept.map((path) => path.replaceAll("\\", "/")), error: st.error ?? null, finishedAt: st.finishedAt ?? null,
  });
  try {
    const list = await filesUnder(from).then(
      (files) => files.map(({ path, size }) => [label(path), size]),
      failure,
    );
    const initial = status(mover.status());
    let started;
    let conflict = null;
    try {
      started = status(mover.start(from, to));
      try { mover.start(from, to); } catch (err) { conflict = failure(err); }
      if (input.cancel) mover.cancel();
      await mover.idle();
    } catch (err) {
      started = failure(err);
    }
    return {
      list, initial, started, conflict, status: status(mover.status()), effects,
      remaining: [...nodes].filter(([, kind]) => typeof kind === "number").sort(),
    };
  } finally {
    ctx.mock.restoreAll();
    syncBuiltinESMExports();
  }
}

test("fast download and models move Rust fixtures", async (ctx) => {
  const cases: Array<{ fn: string; in: unknown; out: unknown }> = [];
  for (const line of [
    "", "שלום", 'GET https://h/?TOKEN=sample123&x=1 Bearer sample1234 kd_sample123',
    '?key=sample&access_token=sample&code=sample&sig=sample&signature=sample" tail',
    "טוקן bearer\uFEFFabcdefgh TOKEN short kai-sample000 ghp_example github_pat_example sk-example Kd_example",
    "https://demo:example@host שלוםtoken abcdefgh _Bearer abcdefgh token abcdefgſ ?ſig=example",
  ]) cases.push({ fn: "redact", in: line, out: redact(line) });

  const downloads: DownloadCase[] = [
    { size: 0 },
    { size: 0, head: "unknown" },
    { size: 0, head: "4.5", replies: { "": [[200, [2]]], "bytes=2-3.5": [[206, [3]]] } },
    { size: -1, head: "0x04", fallback: [200, [4]] },
    { size: 0, head: " 4 ", parts: 8, fallback: [200, [2, 5, 1]] },
    { size: 10, replies: { "": [[200, [4]]], "bytes=4-9": [[206, [6]]] } },
    { size: 10, replies: { "": [[200, [4]]], "bytes=4-9": [[200, [10]]] } },
    { size: 10, fallback: [200, []] },
    { size: 10, fallback: [204] },
    { size: 10, fallback: [500, []] },
    { size: 10, replies: { "": [[200, [], "stall"], [200, [10]]] } },
    { size: 10, fallback: [200, [], "stop"] },
    { size: 10, replies: { "": [[200, [4], "drop"]], "bytes=4-9": [[206, [6]]] } },
    { size: 9_000_000, parts: 2, replies: {
      "bytes=0-4499999": [[206, [1_000_000]]],
      "bytes=1000000-4499999": [[206, [3_500_000]]],
      "bytes=4500000-8999999": [[206, [4_500_000]]],
    } },
  ];
  for (const input of downloads) cases.push({ fn: "download", in: input, out: await download(ctx, input) });

  const nodes: MoveCase["nodes"] = [
    ["old", "dir"], ["old/a", 1], ["old/loras", "dir"], ["old/loras/שלום", 2],
    ["old/link", "link"], ["new", "dir"], ["new/a", 1],
  ];
  for (const input of [
    { nodes }, { nodes, to: "old/child" }, { nodes, from: "new/child" },
    { nodes, to: "old/../old" }, { nodes: [] }, { nodes, cancel: true },
    { nodes, rename: { "old/loras/שלום": "EXDEV" } },
    { nodes, rename: { "old/loras/שלום": "EXDEV" }, copySize: 1 },
    { nodes, rename: { "old/loras/שלום": "EPERM" } },
    { nodes, mkdirError: true }, { nodes, statError: "old/a" },
  ]) cases.push({ fn: "move", in: input, out: await move(ctx, input) });

  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("fast_download", cases);
  assert.deepEqual(readGolden("fast_download").map((row) => JSON.stringify(row)), cases.map((row) => JSON.stringify(row)));
});
