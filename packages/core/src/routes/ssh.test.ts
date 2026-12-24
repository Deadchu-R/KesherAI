import { test } from "node:test";
import assert from "node:assert/strict";
import { sshLogin, sshfsPath } from "./ssh.js";
import { sshTarget } from "@kesher/agent";

test("SSH: logins checked, and the SSHFS-Win path round-trips to where commands run", () => {
  assert.deepEqual(sshLogin("dana@192.168.1.20", 2222), { login: "dana@192.168.1.20", port: 2222 });
  assert.equal(sshLogin("dana@box;rm -rf /"), undefined);
  assert.equal(sshLogin("box"), undefined);
  assert.equal(sshLogin("-oX@box"), undefined);
  assert.equal(sshLogin("dana@-box"), undefined);
  assert.equal(sshLogin("a@b", 70000), undefined);
  const abs = sshfsPath("dana@box", 2222, "/home/dana/game");
  assert.equal(abs, "\\\\sshfs.kr\\dana@box!2222\\home\\dana\\game");
  assert.deepEqual(sshTarget(abs), { user: "dana", host: "box", port: 2222, dir: "/home/dana/game", fromRoot: true });
  const home = sshfsPath("me@box", 22, "~/game");
  assert.equal(home, "\\\\sshfs.k\\me@box\\game");
  assert.deepEqual(sshTarget(home), { user: "me", host: "box", port: 22, dir: "game", fromRoot: false });
});
