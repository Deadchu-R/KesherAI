import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { connect } from "node:net";
import { LineReader, UnityLink, isLoopback, tokenMatches } from "./unity-link.js";

/** A fake socket: what the link writes is kept; `say` sends a line as Unity would. */
class FakeSocket extends EventEmitter {
  written: string[] = [];
  destroyed = false;
  constructor(public remoteAddress = "127.0.0.1") {
    super();
  }
  setEncoding() {
    return this;
  }
  write(s: string) {
    this.written.push(s);
    return true;
  }
  destroy() {
    this.destroyed = true;
    this.emit("close");
    return this;
  }
  say(obj: unknown) {
    this.emit("data", `${JSON.stringify(obj)}\n`);
  }
}

test("framing: split and joined chunks, too-long lines refused", () => {
  const lines: string[] = [];
  const r = new LineReader((l) => lines.push(l));
  r.push('{"a":1}\r\n{"b"');
  r.push(':2}\n\n');
  assert.deepEqual(lines, ['{"a":1}', '{"b":2}']);
  assert.throws(() => r.push("x".repeat(1024 * 1024 + 10)), /too long/);
  assert.ok(isLoopback("127.0.0.1") && isLoopback("::1") && isLoopback("::ffff:127.0.0.1"));
  assert.ok(!isLoopback("192.168.1.5") && !isLoopback(undefined));
  assert.ok(tokenMatches("abc", "abc") && !tokenMatches("abc", "abd") && !tokenMatches("abc", "ab") && !tokenMatches("abc", 5));
});

test("token check: wrong token, no hello, or a remote address is dropped", () => {
  const link = new UnityLink();
  const remote = new FakeSocket("10.0.0.2");
  link.accept(remote as never);
  assert.ok(remote.destroyed);
  const bad = new FakeSocket();
  link.accept(bad as never);
  bad.say({ type: "hello", token: "nope", project: "/p" });
  assert.ok(bad.destroyed);
  const noHello = new FakeSocket();
  link.accept(noHello as never);
  noHello.say({ type: "state", state: "ready" });
  assert.ok(noHello.destroyed);
  assert.equal(link.connected("/p"), false);
});

test("state pushes resolve waits; commands get their answers; a reload rejects what was pending", async () => {
  const link = new UnityLink();
  const s = new FakeSocket();
  link.accept(s as never);
  s.say({ type: "hello", token: link.token, project: "/proj/Game" });
  assert.equal(link.connected("/proj/Game/"), true);
  s.say({ type: "state", state: "compiling" });
  const wait = link.waitReady("/proj/Game", { timeoutMs: 2000 });
  s.say({ type: "state", state: "ready", errors: [{ file: "Assets/A.cs", line: 1, column: 2, severity: "error", code: "CS1002", message: "; expected" }] });
  const r = await wait;
  assert.equal(r.state, "ready");
  assert.equal(r.errors[0]!.code, "CS1002");
  // "after": the next ready, not the one already seen.
  const n = link.status("/proj/Game").readies;
  const next = link.waitReady("/proj/Game", { after: n, timeoutMs: 2000 });
  const answer = link.send<string>("/proj/Game", "save_scene", { path: "Assets/Scenes/Main.unity" });
  const sent = JSON.parse(s.written.at(-1)!) as { id: number; cmd: string; type: string; path: string };
  assert.equal(sent.cmd, "save_scene");
  assert.equal(sent.type, "cmd");
  s.say({ type: "result", id: sent.id, ok: true, result: "Saved." });
  assert.equal(await answer, "Saved.");
  s.say({ type: "state", state: "ready" });
  assert.equal((await next).state, "ready");
  const failing = link.send("/proj/Game", "screenshot");
  const id = (JSON.parse(s.written.at(-1)!) as { id: number }).id;
  s.say({ type: "result", id, ok: false, error: "No camera." });
  await assert.rejects(failing, /No camera/);
  const lost = link.send("/proj/Game", "refresh");
  s.destroy();
  await assert.rejects(lost, /closed the connection/);
  await assert.rejects(link.send("/proj/Game", "refresh"), /not connected/);
  const timedOut = await link.waitReady("/proj/Other", { timeoutMs: 50 });
  assert.equal(timedOut.state, "timeout");
});

test("real loopback socket: hello then a state push", async () => {
  const link = new UnityLink();
  const port = await link.start();
  assert.ok(port > 0);
  const c = connect(port, "127.0.0.1");
  await new Promise((ok) => c.once("connect", ok));
  c.write(`${JSON.stringify({ type: "hello", token: link.token, project: "/x/P" })}\n${JSON.stringify({ type: "state", state: "ready" })}\n`);
  const r = await link.waitReady("/x/P", { timeoutMs: 2000 });
  assert.equal(r.via, "link");
  c.destroy();
  await link.stop();
});

test("a second editor takes over: what the first one was asked is refused at once", async () => {
  const link = new UnityLink();
  const first = new FakeSocket();
  link.accept(first as never);
  first.say({ type: "hello", token: link.token, project: "/proj/Two" });
  const asked = link.send("/proj/Two", "refresh", {}, 60_000);
  const second = new FakeSocket();
  link.accept(second as never);
  second.say({ type: "hello", token: link.token, project: "/proj/Two" });
  await assert.rejects(asked, /closed the connection/);
});
