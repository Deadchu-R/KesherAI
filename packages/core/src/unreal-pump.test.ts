import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, mkdir } from "node:fs/promises";
import { connect, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { INIT_PY, PUMP_PY, UnrealPump, installPump, pngComplete } from "./unreal-pump.js";

/** A tiny real PNG of w×h (grey), built by hand. */
function png(w: number, h: number): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    return Buffer.concat([len, Buffer.from(type, "latin1"), data, Buffer.alloc(4)]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  const rows = Buffer.alloc((w + 1) * h, 0x80);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}

/** A fake editor: connects, says hello, and answers each request with `answer`. */
async function editor(env: { KESHER_UE_BRIDGE_PORT: string }, token: string, answer: (m: { id: number; method: string; params: Record<string, unknown> }) => Promise<unknown>): Promise<Socket> {
  const s = connect(Number(env.KESHER_UE_BRIDGE_PORT), "127.0.0.1");
  await new Promise<void>((res) => s.once("connect", () => res()));
  s.write(`${JSON.stringify({ jsonrpc: "2.0", method: "hello", params: { token, version: "1", pid: 42, engine: "5.6.0" } })}\n`);
  let buf = "";
  s.setEncoding("utf8");
  s.on("data", (c: string) => {
    buf += c;
    let at: number;
    while ((at = buf.indexOf("\n")) >= 0) {
      const m = JSON.parse(buf.slice(0, at));
      buf = buf.slice(at + 1);
      void answer(m).then((result) => s.write(`${JSON.stringify({ jsonrpc: "2.0", id: m.id, result })}\n`), (e: Error) => s.write(`${JSON.stringify({ jsonrpc: "2.0", id: m.id, error: { code: -32000, message: e.message } })}\n`));
    }
  });
  return s;
}

const until = async (ok: () => boolean) => {
  for (let i = 0; i < 100 && !ok(); i++) await new Promise((r) => setTimeout(r, 10));
};

test("unreal pump: pngComplete needs the signature, IHDR and a final IEND", () => {
  const p = png(1280, 720);
  assert.deepEqual(pngComplete(p), { width: 1280, height: 720 });
  assert.equal(pngComplete(p.subarray(0, p.length - 6)), undefined, "a half-written file is not whole");
  assert.equal(pngComplete(Buffer.from("not a png at all, just some text that is long enough to pass the size")), undefined);
});

test("unreal pump: runs Python, saves levels and returns a screenshot only when the PNG is whole", async () => {
  const pump = new UnrealPump();
  const env = await pump.listen();
  const dir = await mkdtemp(join(tmpdir(), "kesher-uepump-"));
  const seen: string[] = [];
  const s = await editor(env, pump.token, async (m) => {
    seen.push(m.method);
    if (m.method === "exec_python") return { ok: true, output: `ran ${String(m.params.code)}\n` };
    if (m.method === "save_levels") return { ok: true, saved: ["/Game/Maps/Main"] };
    if (m.method === "screenshot") {
      await writeFile(String(m.params.path), png(Number(m.params.width), Number(m.params.height)));
      return { path: m.params.path, bytes: 0, width: m.params.width, height: m.params.height };
    }
    throw new Error(`Unknown method: ${m.method}`);
  });
  await until(() => pump.connected);
  assert.equal(pump.connected, true);
  assert.equal(pump.info?.pid, 42);
  assert.deepEqual(await pump.execPython("print(1)"), { ok: true, output: "ran print(1)\n" });
  assert.deepEqual(await pump.saveLevels(), { ok: true, saved: ["/Game/Maps/Main"] });
  const shot = await pump.screenshot(join(dir, "view.png"));
  assert.equal(shot.width, 1280);
  assert.equal(shot.height, 720);
  assert.equal(shot.bytes, shot.png.length);
  await assert.rejects(pump.call("nope"), /Unknown method/);
  assert.deepEqual(seen, ["exec_python", "save_levels", "screenshot", "nope"]);
  s.destroy();
  await until(() => !pump.connected);
  await assert.rejects(pump.call("ping"), /not connected/);
  pump.close();
});

test("unreal pump: a half-written screenshot is refused", async () => {
  const pump = new UnrealPump();
  const env = await pump.listen();
  const dir = await mkdtemp(join(tmpdir(), "kesher-uepump-"));
  const s = await editor(env, pump.token, async (m) => {
    const p = png(1280, 720);
    await writeFile(String(m.params.path), p.subarray(0, p.length - 12));
    return { path: m.params.path };
  });
  await until(() => pump.connected);
  await assert.rejects(pump.screenshot(join(dir, "half.png")), /not a whole PNG/);
  s.destroy();
  pump.close();
});

test("unreal pump: a connection with the wrong token is closed", async () => {
  const pump = new UnrealPump();
  const env = await pump.listen();
  const s = await editor(env, "wrong", async () => ({}));
  await new Promise<void>((res) => s.once("close", () => res()));
  assert.equal(pump.connected, false);
  pump.close();
});

test("unreal pump: installs the Python files and never changes a project's own init_unreal.py", async () => {
  const fresh = await mkdtemp(join(tmpdir(), "kesher-uepump-"));
  assert.equal(await installPump(fresh), "");
  assert.equal(await readFile(join(fresh, "Content", "Python", "kesher_pump.py"), "utf8"), PUMP_PY);
  assert.equal(await readFile(join(fresh, "Content", "Python", "init_unreal.py"), "utf8"), INIT_PY);
  assert.match(PUMP_PY, /register_slate_post_tick_callback/);
  assert.match(PUMP_PY, /take_high_res_screenshot/);
  assert.match(PUMP_PY, /save_dirty_packages/);

  const own = await mkdtemp(join(tmpdir(), "kesher-uepump-"));
  await mkdir(join(own, "Content", "Python"), { recursive: true });
  await writeFile(join(own, "Content", "Python", "init_unreal.py"), "print('mine')\n");
  assert.match(await installPump(own), /import kesher_pump/);
  assert.equal(await readFile(join(own, "Content", "Python", "init_unreal.py"), "utf8"), "print('mine')\n");
});
