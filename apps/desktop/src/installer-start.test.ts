import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { spawn } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { InstallerStarter, type InstallerChild } from "./installer-start.js";

/** A starter with a fake spawn: each started child is kept; `fail` makes the next starts end in an error. */
function fake(o: { fail?: "event" | "throw" } = {}) {
  const spawned: Array<{ file: string; args: string[]; child: EventEmitter }> = [];
  const logs: string[] = [];
  const told: string[] = [];
  const starter = new InstallerStarter({
    spawn: (file, args) => {
      if (o.fail === "throw") throw new Error("EACCES");
      const child = Object.assign(new EventEmitter(), { pid: o.fail ? undefined : 7, unref: () => undefined });
      spawned.push({ file, args, child });
      queueMicrotask(() => (o.fail ? child.emit("error", new Error("ENOENT")) : child.emit("spawn")));
      return child as unknown as InstallerChild;
    },
    log: (l) => logs.push(l),
    tell: (r) => told.push(r),
  });
  return { starter, spawned, logs, told };
}

test("update now, not downloaded before: the installer starts once and quitting starts nothing more", async () => {
  const f = fake();
  await f.starter.start("new.exe", ["/S"]);
  f.starter.startOnQuit(["/S"], () => assert.fail("nothing is staged"));
  assert.equal(f.spawned.length, 1);
});

test("update now with the version already downloaded: the quit that follows does not start it a second time", async () => {
  const f = fake();
  f.starter.stage({ file: "new.exe", version: "1.1.0" });
  const { exited } = await f.starter.start("new.exe", ["/S", "--force-run"]);
  f.starter.startOnQuit(["/S"], () => assert.fail("must not run again"));
  assert.deepEqual(f.spawned.map((s) => s.args), [["/S", "--force-run"]]);
  await assert.rejects(f.starter.start("new.exe", []), /already/);
  f.spawned[0]!.child.emit("exit", 2);
  assert.equal(await exited, 2);
});

for (const fail of ["event", "throw"] as const) {
  test(`a start that fails (${fail}) is logged, shown, rejected, and the downloaded installer is kept`, async () => {
    const f = fake({ fail });
    f.starter.stage({ file: "new.exe" });
    await assert.rejects(f.starter.start("new.exe", ["/S"]), /could not start/);
    assert.equal(f.told.length, 1);
    assert.match(f.logs.join("\n"), /could not start: (ENOENT|EACCES)/);
    assert.equal(f.starter.staged?.file, "new.exe");
  });
}

test("install on quit: started with the note first; a failure is logged and shown", async () => {
  const ok = fake();
  ok.starter.stage({ file: "new.exe", version: "1.1.0" });
  const before: string[] = [];
  ok.starter.startOnQuit(["/S"], (s) => before.push(`${s.file} ${s.version} ${ok.spawned.length}`));
  assert.deepEqual(before, ["new.exe 1.1.0 0"]);
  assert.equal(ok.spawned.length, 1);

  for (const fail of ["event", "throw"] as const) {
    const bad = fake({ fail });
    bad.starter.stage({ file: "new.exe" });
    bad.starter.startOnQuit(["/S"], () => undefined);
    await new Promise((r) => setImmediate(r));
    assert.equal(bad.told.length, 1);
    assert.match(bad.logs.join("\n"), /could not start/);
  }
});

test("with a real spawn, a missing installer file rejects instead of passing as started", async () => {
  const told: string[] = [];
  const starter = new InstallerStarter({ spawn: (file, args) => spawn(file, args, { stdio: "ignore" }), log: () => undefined, tell: (r) => told.push(r) });
  await assert.rejects(starter.start(join(tmpdir(), "kesher-no-such-installer.exe"), []), /could not start/);
  assert.equal(told.length, 1);
});
