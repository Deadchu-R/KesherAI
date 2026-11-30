import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventEmitter } from "node:events";
import { UnrealLink, READY_FILE, type LinkMessage, type UnrealCompileMessage } from "./unreal-link.js";

/** A fake socket the bridge can accept: emits data/close, records writes. */
class FakeSocket extends EventEmitter {
  remoteAddress = "127.0.0.1";
  encoding = "";
  destroyed = false;
  readonly writes: string[] = [];

  setEncoding(enc: string): void {
    this.encoding = enc;
  }

  write(chunk: string): boolean {
    this.writes.push(chunk);
    return true;
  }

  destroy(): void {
    this.destroyed = true;
    this.emit("close");
  }

  /** Simulate the editor sending a line (or many at once). */
  sendLine(line: string): void {
    this.emit("data", `${line}\n`);
  }
}

test("accepts a hello with the right token and tracks state pushes", async () => {
  const link = new UnrealLink();
  try {
    const sock = new FakeSocket();
    link.accept(sock as never);
    sock.sendLine(JSON.stringify({ type: "hello", token: link.token, project: "/tmp/Proj" }));
    assert.equal(link.connected("/tmp/Proj"), true);
    sock.sendLine(JSON.stringify({ type: "state", state: "compiling" }));
    assert.equal(link.status("/tmp/Proj").state, "compiling");
    const errs: UnrealCompileMessage[] = [{ message: "missing ;", file: "Foo.cpp", line: 12, severity: "error" }];
    sock.sendLine(JSON.stringify({ type: "state", state: "ready", errors: errs }));
    const st = link.status("/tmp/Proj");
    assert.equal(st.state, "ready");
    assert.equal(st.errors.length, 1);
    assert.equal(st.errors[0].message, "missing ;");
    assert.equal(st.readies, 1);
  } finally {
    await link.stop();
  }
});

test("rejects a hello with the wrong token or non-loopback address", async () => {
  const link = new UnrealLink();
  try {
    const badToken = new FakeSocket();
    badToken.remoteAddress = "127.0.0.1";
    link.accept(badToken as never);
    badToken.sendLine(JSON.stringify({ type: "hello", token: "not-the-token", project: "/tmp/X" }));
    // Give the timeout a tick to fire.
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(badToken.destroyed, true);
    assert.equal(link.connected("/tmp/X"), false);

    const remote = new FakeSocket();
    remote.remoteAddress = "192.168.1.5";
    link.accept(remote as never);
    assert.equal(remote.destroyed, true);
  } finally {
    await link.stop();
  }
});

test("waitReady resolves on the next ready push and returns errors", async () => {
  const link = new UnrealLink();
  try {
    const sock = new FakeSocket();
    link.accept(sock as never);
    sock.sendLine(JSON.stringify({ type: "hello", token: link.token, project: "/tmp/Wait" }));
    const wait = link.waitReady("/tmp/Wait", { timeoutMs: 2000 });
    sock.sendLine(JSON.stringify({ type: "state", state: "ready", errors: [{ message: "ok" }] }));
    const r = await wait;
    assert.equal(r.state, "ready");
    assert.equal(r.via, "link");
    assert.equal(r.errors.length, 1);
  } finally {
    await link.stop();
  }
});

test("waitReady falls back to the ready file when no socket is connected", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-uelink-"));
  await mkdir(join(dir, "Saved", "Kesher"), { recursive: true });
  const at = Date.now();
  await writeFile(join(dir, READY_FILE), JSON.stringify({ state: "ready", errors: [{ message: "from-file" }], at }));
  const link = new UnrealLink();
  try {
    const r = await link.waitReady(dir, { timeoutMs: 2000, since: at - 1000 });
    assert.equal(r.state, "ready");
    assert.equal(r.via, "file");
    assert.equal(r.errors[0]?.message, "from-file");
  } finally {
    await link.stop();
  }
});

test("send delivers a command and resolves/rejects on result", async () => {
  const link = new UnrealLink();
  try {
    const sock = new FakeSocket();
    link.accept(sock as never);
    sock.sendLine(JSON.stringify({ type: "hello", token: link.token, project: "/tmp/Cmd" }));
    const p = link.send<{ shot: string }>("/tmp/Cmd", "screenshot", { view: "game" }, 2000);
    assert.equal(sock.writes.length, 1);
    const sent = JSON.parse(sock.writes[0]) as { type: string; id: number; cmd: string; view: string };
    assert.equal(sent.type, "cmd");
    assert.equal(sent.cmd, "screenshot");
    assert.equal(sent.view, "game");
    sock.sendLine(JSON.stringify({ type: "result", id: sent.id, ok: true, result: { shot: "abc.png" } }));
    const res = await p;
    assert.equal(res.shot, "abc.png");

    const fail = link.send("/tmp/Cmd", "refresh", {}, 2000);
    const fSent = JSON.parse(sock.writes[1]) as { id: number };
    sock.sendLine(JSON.stringify({ type: "result", id: fSent.id, ok: false, error: "editor busy" }));
    await assert.rejects(fail, /editor busy/);
  } finally {
    await link.stop();
  }
});

test("send rejects when no editor is connected", async () => {
  const link = new UnrealLink();
  try {
    await assert.rejects(link.send("/tmp/None", "screenshot"), /not connected/);
  } finally {
    await link.stop();
  }
});