/** The identity check of the Stremio taste file owned by kesherd (K96, D2). */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { askKesherdStore, type KesherdPortOptions } from "./kesherd-port.js";
import { StremioTaste } from "./stremio.js";
import { kesherdData, stopChild } from "./test-utils.js";

const TOKEN = "test-token-0123456789";
/** Against a built kesherd: KESHERD_BIN=<path to the program> (skipped without it). */
const skip = !process.env.KESHERD_BIN;

/** A free loopback port. */
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number };
  server.close();
  return port;
}

test("Stremio taste: the file kesherd writes is the app's, byte for byte", { skip }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "kesherd-stremio "));
  const port = await freePort();
  const child = spawn(process.env.KESHERD_BIN!, ["--port", String(port)], { env: { ...process.env, KESHERD_TOKEN: TOKEN, ...(await kesherdData(dir, [])) }, stdio: "ignore" });
  t.after(async () => {
    await stopChild(child);
    await rm(dir, { recursive: true, force: true });
  });
  const options: KesherdPortOptions = { enabled: true, target: { url: `http://127.0.0.1:${port}`, token: TOKEN } };
  const read = () => askKesherdStore("GET", "/store/file/stremio", undefined, dir, options);
  for (let i = 0; i < 100 && (await read()) === undefined; i++) await new Promise((r) => setTimeout(r, 50));
  const ours = new StremioTaste(join(dir, "ours", "stremio"));
  const theirs = new StremioTaste(join(dir, "stremio"), fetch, () => options);
  const csv = 'Date,Name,Year,Letterboxd URI,Rating\n2026-12-01,"אמלי, הסרט",2001,x,5\n2026-12-02,Heat,1995,y,4\n';
  const file = (side: "ours" | "theirs") => join(dir, side === "ours" ? "ours" : ".", "stremio", "stremio.json");
  // The first write makes the folder (the app's), the next one goes through kesherd.
  for (const step of [csv, `${csv}2026-12-03,Ran,1985,z,4.5\n`]) {
    assert.deepEqual(await theirs.importLetterboxd(step), await ours.importLetterboxd(step));
    assert.equal(await readFile(file("theirs"), "utf8"), await readFile(file("ours"), "utf8"));
  }
  assert.deepEqual(await theirs.load(), await ours.load());
  const answer = await read();
  assert.equal((JSON.parse(answer!.body) as { text: string }).text, await readFile(file("theirs"), "utf8"));
  if (process.platform !== "win32") assert.equal((await stat(file("theirs"))).mode & 0o777, 0o600);
});
