/**
 * Records every start `LlamaEngine.load` makes, with a made-up server, and holds the TypeScript to the recording that
 * kesherd replays (`engines/llama_load.rs`). After a wanted change: `UPDATE_ARGV=1` writes it again.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { LlamaEngine } from "../llamacpp.js";

const RECORDING = new URL("../../../../apps/kesherd/crates/kesher-core/tests/fixtures/llama-load-argv.jsonl", import.meta.url);

interface Case {
  model: string;
  version: string;
  parallel?: number;
  fitTargetMiB?: number;
  kvType?: "f16" | "q8_0" | "q4_0";
  lookup?: boolean;
  kindSlots?: boolean;
  /** Always off: with it on, the arguments follow the memory of the computer that records. */
  ramCache: false;
  refuses?: string[];
}

const CASES: Case[] = [
  { model: "plain.gguf", version: "b1000", ramCache: false },
  { model: "Qwen3.6-27B-Q4.gguf", version: "b12500", parallel: 3, fitTargetMiB: 1024, ramCache: false },
  { model: "Qwen3-Coder-30B.gguf", version: "b12500", kvType: "f16", lookup: false, kindSlots: true, ramCache: false },
  { model: "plain.gguf", version: "b12500", refuses: ["--cache-reuse"], ramCache: false },
  { model: "plain.gguf", version: "b12500", parallel: 2, refuses: ["-np"], ramCache: false },
  { model: "plain.gguf", version: "b1000", refuses: ["--jinja"], ramCache: false },
];

/** The starts of one load. */
async function starts(c: Case, dir: string): Promise<string[][]> {
  const model = join(dir, c.model);
  await writeFile(model, "made up");
  const seen: string[][] = [];
  let refused = false;
  LlamaEngine.program = (async (_binary: string, args: string[]) => {
    const own = args.slice(8);
    seen.push(own.map((a) => a.replace(join(dir, "slots"), "DIR/slots")));
    const flag = c.refuses?.find((f) => own.includes(f));
    refused = !!flag;
    const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), exitCode: null as number | null, pid: undefined, kill: () => true });
    child.kill = () => {
      child.exitCode = 0;
      child.emit("exit", 0, null);
      return true;
    };
    if (flag) {
      setTimeout(() => child.stderr.write(`error: invalid argument: ${flag}\n`), 10);
      setTimeout(() => (child.exitCode = 1), 50);
    }
    return child;
  }) as unknown as typeof LlamaEngine.program;
  globalThis.fetch = (async () => new Response("{}", { status: refused ? 503 : 200 })) as typeof fetch;
  const engine = new LlamaEngine({ dir, binaryPath: model, port: 0, args: [], version: c.version, kvAuto: false, ramCache: c.ramCache, ...(c.parallel ? { parallel: c.parallel } : {}), ...(c.fitTargetMiB ? { fitTargetMiB: c.fitTargetMiB } : {}), ...(c.kvType ? { kvType: c.kvType } : {}), ...(c.lookup === undefined ? {} : { lookup: c.lookup }), ...(c.kindSlots ? { kindSlots: true } : {}) });
  await engine.load(model, { kind: "chosen" }).catch(() => undefined);
  await engine.stop();
  return seen;
}

test("the starts of a load are the recorded ones", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-argv-"));
  const program = LlamaEngine.program;
  const real = globalThis.fetch;
  try {
    const lines: string[] = [];
    for (const c of CASES) lines.push(JSON.stringify({ case: { ...c, model: c.model }, starts: await starts(c, dir) }));
    const now = `${lines.join("\n")}\n`;
    if (process.env.UPDATE_ARGV) await writeFile(RECORDING, now);
    assert.equal(now, (await readFile(RECORDING, "utf8")).replace(/\r\n/g, "\n"));
  } finally {
    LlamaEngine.program = program;
    globalThis.fetch = real;
    await rm(dir, { recursive: true, force: true });
  }
});
