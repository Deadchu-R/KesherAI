import assert from "node:assert/strict";
import { resolveObjectURL } from "node:buffer";
import { test } from "node:test";
import { Worker } from "node:worker_threads";
import { applyFx, applyFxAsync, defaultFx } from "../../../plugins/image-editor/ui/effects.js";

// Give the production worker entry point the browser message API inside a real Node worker.
class BrowserWorker {
  static replies = 0;
  private readonly worker: Worker;
  onmessage?: (event: { data: { buffer: ArrayBuffer } }) => void;
  onerror?: (error: Error) => void;

  constructor(url: URL) {
    const bootstrap = `
      import { parentPort } from "node:worker_threads";
      globalThis.self = {
        postMessage: (data, transfer) => parentPort.postMessage(data, transfer),
      };
      await import(${JSON.stringify(url.href)});
      parentPort.on("message", (data) => self.onmessage({ data }));
    `;
    this.worker = new Worker(new URL(`data:text/javascript,${encodeURIComponent(bootstrap)}`), { execArgv: [] });
    this.worker.on("message", (data) => {
      BrowserWorker.replies++;
      this.onmessage?.({ data });
    });
    this.worker.on("error", (error) => this.onerror?.(error));
  }

  postMessage(data: object, transfer: ArrayBuffer[]) {
    this.worker.postMessage(data, transfer);
  }

  terminate() {
    void this.worker.terminate();
  }
}

const w = 12, h = 12;
const pixels = Uint8ClampedArray.from({ length: w * h * 4 }, (_, i) => i % 4 === 3 ? 255 : (i * 71) % 256);
const mask = Uint8Array.from({ length: w * h }, (_, i) => (i * 43) % 256);
const fx = defaultFx("lensblur");
const opts = { mask, scale: 0.75 };
const expected = pixels.slice();
applyFx(expected, w, h, fx, opts);

test("picture effect worker matches the main thread and preserves the inputs", { timeout: 10000 }, async () => {
  const input = pixels.slice();
  const inputMask = mask.slice();
  const replies = BrowserWorker.replies;
  assert.notDeepEqual(expected, input);
  assert.deepEqual(await applyFxAsync(input, w, h, fx, { ...opts, mask: inputMask, WorkerClass: BrowserWorker, slot: {} }), expected);
  assert.equal(BrowserWorker.replies, replies + 1);
  assert.deepEqual(input, pixels);
  assert.deepEqual(inputMask, mask);
});

test("the sandboxed preview starts the module through a blob and releases its URL", { timeout: 10000 }, async () => {
  const workerModule = new URL("../../../plugins/image-editor/ui/effects-worker.js", import.meta.url);
  let blobUrl = "";
  let bootstrap: ReturnType<typeof resolveObjectURL>;
  class SandboxWorker extends BrowserWorker {
    constructor(url: string) {
      super(workerModule);
      blobUrl = url;
      bootstrap = resolveObjectURL(url);
    }
  }

  const origin = Object.getOwnPropertyDescriptor(globalThis, "origin");
  Object.defineProperty(globalThis, "origin", { value: "null", configurable: true });
  try {
    assert.deepEqual(await applyFxAsync(pixels, w, h, fx, { ...opts, WorkerClass: SandboxWorker, slot: {} }), expected);
    assert.match(blobUrl, /^blob:/);
    assert.equal(await bootstrap?.text(), `import ${JSON.stringify(workerModule.href)};`);
    assert.equal(resolveObjectURL(blobUrl), undefined);
  } finally {
    if (origin) Object.defineProperty(globalThis, "origin", origin);
    else Reflect.deleteProperty(globalThis, "origin");
  }
});

test("picture effects fall back if a worker is unavailable or fails to load", { timeout: 10000 }, async () => {
  assert.deepEqual(await applyFxAsync(pixels, w, h, fx, { ...opts, slot: {} }), expected);
  const unavailable = class { constructor() { throw new Error("Worker unavailable"); } };
  assert.deepEqual(await applyFxAsync(pixels, w, h, fx, { ...opts, WorkerClass: unavailable, slot: {} }), expected);
  const workerUrl = new URL("./missing-effects-worker.js", import.meta.url);
  assert.deepEqual(await applyFxAsync(pixels, w, h, fx, { ...opts, WorkerClass: BrowserWorker, workerUrl, slot: {} }), expected);
});

test("a newer request cancels only the previous effect in the same slot", { timeout: 10000 }, async () => {
  const workerOpts = { ...opts, WorkerClass: BrowserWorker, slot: {} };
  const first = applyFxAsync(pixels, w, h, fx, workerOpts);
  const other = applyFxAsync(pixels, w, h, fx, { ...workerOpts, slot: {} });
  const latest = applyFxAsync(pixels, w, h, fx, workerOpts);
  assert.deepEqual(await Promise.all([first, other, latest]), [null, expected, expected]);
});
