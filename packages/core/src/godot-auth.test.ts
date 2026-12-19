import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtemp, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkHello, godotDataDir, godotTokenPath, helloAuth, welcomeProof, writeGodotToken } from "./godot-auth.js";
import { GodotBridge } from "./godot-bridge.js";
import { GODOT_ADDON } from "./godot-addon.js";

/** A stand-in for the editor's WebSocket: what KesherAI sends, and whether it closed it. */
class FakeSocket extends EventEmitter {
  sent: Record<string, unknown>[] = [];
  closed?: number;
  send(text: string) { this.sent.push(JSON.parse(text) as Record<string, unknown>); }
  close(code?: number) { this.closed = code ?? 1000; this.emit("close"); }
  say(msg: Record<string, unknown>) { this.emit("message", Buffer.from(JSON.stringify(msg))); }
}

const NONCE = "ab".repeat(32);

test("godot-auth: the data folder as Godot's OS.get_data_dir() sees it, per system", () => {
  assert.equal(godotDataDir("win32", { APPDATA: "X:/Roaming" }, "/h"), "X:/Roaming");
  assert.equal(godotDataDir("darwin", {}, "/h"), join("/h", "Library", "Application Support"));
  assert.equal(godotDataDir("linux", { XDG_DATA_HOME: "/x" }, "/h"), "/x");
  assert.equal(godotDataDir("linux", {}, "/h"), join("/h", ".local", "share"));
  assert.equal(godotTokenPath("linux", {}, "/h"), join("/h", ".local", "share", "KesherAI", "godot_bridge_token"));
});

test("godot-auth: a fresh 32-byte token, owner-only file; the hello proof checks, anything else does not", async () => {
  const path = join(await mkdtemp(join(tmpdir(), "gtok-")), "KesherAI", "godot_bridge_token");
  const token = await writeGodotToken(path);
  assert.match(token, /^[0-9a-f]{64}$/);
  assert.equal(await readFile(path, "utf8"), token);
  if (process.platform !== "win32") assert.equal((await stat(path)).mode & 0o777, 0o600);
  assert.notEqual(await writeGodotToken(path), token);
  assert.equal(checkHello(token, NONCE, helloAuth(token, NONCE)), true);
  assert.equal(checkHello(token, NONCE, helloAuth("other", NONCE)), false);
  assert.equal(checkHello(token, "short", helloAuth(token, "short")), false);
  assert.equal(checkHello(token, NONCE, undefined), false);
  assert.equal(checkHello("", NONCE, helloAuth("", NONCE)), false);
  assert.notEqual(welcomeProof(token, NONCE), helloAuth(token, NONCE));
});

test("godot bridge: an editor without the token's proof is closed and gets no command; with it, a welcome proof first", async () => {
  const dir = await mkdtemp(join(tmpdir(), "gbr-"));
  const b = new GodotBridge(dir, join(dir, "KesherAI", "godot_bridge_token"));
  const token = (await b.ensureToken())!;
  assert.equal(await b.ensureToken(), token, "one token per session");
  // An old addon (no nonce): refused, with the reason.
  const old = new FakeSocket();
  b.attach(old as never);
  old.say({ event: "hello", project: "P" });
  assert.equal(old.closed, 4001);
  assert.equal(b.status().connected, false);
  assert.match(b.status().refused ?? "", /old KesherAI Bridge addon/);
  // A wrong proof: refused.
  const wrong = new FakeSocket();
  b.attach(wrong as never);
  wrong.say({ event: "hello", nonce: NONCE, auth: helloAuth("guess", NONCE) });
  assert.equal(wrong.closed, 4001);
  assert.equal(wrong.sent.length, 0);
  // The right proof: welcome with KesherAI's proof, then commands.
  const ok = new FakeSocket();
  b.attach(ok as never);
  ok.say({ event: "hello", nonce: NONCE, auth: helloAuth(token, NONCE), project: "P" });
  assert.equal(ok.closed, undefined);
  assert.deepEqual(ok.sent[0], { event: "welcome", proof: welcomeProof(token, NONCE) });
  assert.equal(b.status().connected, true);
  assert.equal(b.status().refused, undefined);
  const r = b.request("tree");
  const cmd = ok.sent[1]!;
  assert.equal(cmd.cmd, "tree");
  ok.say({ id: cmd.id, ok: true, result: { name: "root" } });
  assert.deepEqual(await r, { name: "root" });
  // The same hello again (a replay): refused.
  const again = new FakeSocket();
  b.attach(again as never);
  again.say({ event: "hello", nonce: NONCE, auth: helloAuth(token, NONCE) });
  assert.equal(again.closed, 4001);
  // No token path: every editor is refused.
  const none = new GodotBridge(dir);
  const s = new FakeSocket();
  none.attach(s as never);
  s.say({ event: "hello", nonce: NONCE, auth: helloAuth(token, NONCE) });
  assert.equal(s.closed, 4001);
});

test("godot addon: it reads the token, signs its hello and runs nothing before KesherAI's welcome proof", () => {
  const gd = GODOT_ADDON["kesher_bridge.gd"]!;
  assert.match(gd, /OS\.get_data_dir\(\)\.path_join\(TOKEN_FILE\)/);
  assert.match(gd, /"auth": _hmac\("godot-hello:" \+ _nonce\)/);
  assert.match(gd, /if not _trusted:[\s\S]*_hmac\("kesher-welcome:" \+ _nonce\)[\s\S]*_trusted = true[\s\S]*return\n\tif not msg\.has\("id"\)/);
  assert.match(gd, /const URL := "ws:\/\/127\.0\.0\.1:/, "it dials out to this computer only; it listens on nothing");
  assert.doesNotMatch(gd, /TCPServer|listen\(/);
});
