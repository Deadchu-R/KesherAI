import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { KesherConfigSchema } from "./config.js";
import { KesherdVoice } from "./kesherd-voice.js";
import type { KesherServices } from "./services.js";

test("kesherd's speaking script is the app's", async () => {
  const source = await readFile(new URL("./voice-clone.ts", import.meta.url), "utf8");
  const script = /const SCRIPT = `([\s\S]*?)`;\n/.exec(source.replace(/\r\n/g, "\n"))?.[1];
  assert.ok(script);
  const saved = await readFile(new URL("../../../apps/kesherd/crates/kesher-core/src/engines/chatterbox_say.py", import.meta.url), "utf8");
  assert.equal(saved.replace(/\r\n/g, "\n"), script);
});

/** A stand-in for kesherd that answers one finished run, and what it was asked. */
async function fake(t: TestContext, voice: () => object, onStart: (body: Record<string, unknown>) => Promise<void> = async () => undefined) {
  const asked: Array<Record<string, unknown>> = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c: Buffer) => (body += c.toString()));
    req.on("end", () => {
      res.setHeader("content-type", "application/json");
      if (req.method !== "POST") return res.end(JSON.stringify({ state: "done", voice: voice() }));
      asked.push(JSON.parse(body) as Record<string, unknown>);
      void onStart(asked.at(-1)!).then(() => res.end(JSON.stringify({ run: 1 })));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const root = await mkdtemp(join(tmpdir(), "kesher-voice-"));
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
  const voiceFor = (enabled: boolean) => new KesherdVoice(() => ({ config: KesherConfigSchema.parse({ kesherd: { enabled } }), paths: { root } }) as unknown as Pick<KesherServices, "config" | "paths" | "kesherd">);
  return { asked, root, voice: voiceFor };
}

test("a recording goes to kesherd by a plain name and is removed after; a failed program is the app's to run", async (t) => {
  let code = 0;
  let found = "";
  const folder: string[] = [];
  const f = await fake(t, () => ({ code, stdout: "shalom", stderr: "" }), async (body) => {
    found = await readFile(join(folder[0]!, String(body.audio)), "utf8");
  });
  folder.push(join(f.root, "kesherd", "voice"));
  assert.equal(await f.voice(false).whisper(Buffer.from("RIFF"), ".wav", { model: "small", mode: "text" }), undefined);
  assert.equal(f.asked.length, 0, "off: not asked");
  assert.deepEqual(await f.voice(true).whisper(Buffer.from("RIFF"), ".WAV", { model: "small", mode: "text", language: "he" }), { stdout: "shalom", stderr: "" });
  assert.match(String(f.asked[0]!.audio), /^[0-9a-f-]+\.wav$/);
  assert.equal(found, "RIFF");
  assert.deepEqual(await readdir(folder[0]!), []);
  code = 1;
  assert.equal(await f.voice(true).whisper(Buffer.from("RIFF"), ".wav", { model: "small", mode: "text" }), undefined);
});

test("speech comes back from kesherd's folder, and a setup that started is never run twice", async (t) => {
  let code = 0;
  const folder: string[] = [];
  const f = await fake(t, () => ({ code, tail: "pip: no space left" }), async (body) => {
    if (typeof body.out === "string") await writeFile(join(folder[0]!, body.out), "WAV");
  });
  folder.push(join(f.root, "kesherd", "voice"));
  const voice = f.voice(true);
  assert.equal((await voice.say({ voice: "me", text: "hi", lang: "he", parts: ["hi"], pauses: [0.8] }))?.toString(), "WAV");
  await mkdir(join(f.root, "work"));
  const made = await voice.systemVoice("hi", join(f.root, "work", "a"), "linux");
  assert.equal(made, join(f.root, "work", "a.wav"));
  assert.equal(await readFile(made!, "utf8"), "WAV");
  assert.deepEqual(await readdir(folder[0]!), []);
  assert.equal(await f.voice(false).install(), false);
  assert.equal(await voice.install(), true);
  code = 1;
  await assert.rejects(voice.install(), /no space left/);
});

test("training goes to kesherd by plain names with the app's script and base models; a failed training is never run twice (K101)", async (t) => {
  const { CHAT_BASES, SCRIPT } = await import("./chat-trainer.js");
  const rust = (await readFile(new URL("../../../apps/kesherd/crates/kesher-core/src/train_runs.rs", import.meta.url), "utf8")).replace(/\r\n/g, "\n");
  const saved = await readFile(new URL("../../../apps/kesherd/crates/kesher-core/src/engines/unsloth_train.py", import.meta.url), "utf8");
  assert.equal(saved.replace(/\r\n/g, "\n"), SCRIPT);
  assert.ok(rust.includes(`pub const BASES: &[&str] = &[${CHAT_BASES.map((b) => JSON.stringify(b.id)).join(", ")}];`), "the base models are the app's");
  let code = 0;
  const f = await fake(t, () => ({ code, tail: "CUDA error: out of memory", gguf: "m-q4_k_m.gguf" }));
  const ask = { name: "my-model", dataset: "my-texts", base: CHAT_BASES[0]!.id, steps: 50 };
  assert.equal(await f.voice(false).train(ask), "not-started");
  assert.equal(f.asked.length, 0, "off: not asked");
  assert.equal(await f.voice(true).train(ask), join(f.root, "kesherd", "train", "my-model", "gguf", "m-q4_k_m.gguf"));
  assert.deepEqual(f.asked[0], { kind: "chat-train", ...ask });
  code = 1;
  await assert.rejects(f.voice(true).train(ask), /out of memory/);
});
