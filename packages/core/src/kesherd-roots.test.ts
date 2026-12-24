import assert from "node:assert/strict";
import { join, parse } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import { kesherdRoots, type RootsServices } from "./kesherd-roots.js";

test("kesherd's roots are the app's projects, chats and model folders, never the data folder itself", () => {
  const at = (name: string) => join(parse(tmpdir()).root, "t", name);
  const s = {
    config: { modelFolders: [{ folder: at("gguf"), source: "x" }], unity: { projects: [at("unity")] }, selfWorkDir: "relative" },
    paths: { root: at("data"), library: at("data/library"), assets: at("data/assets"), models: at("data/models") },
    library: { listProjects: () => [{ workspace: at("proj") }], listConversations: () => [{ workspace: at("chat"), worktree: { repo: at("repo"), path: at("tree") } }] },
  } as unknown as RootsServices;
  const { roots, sessions } = kesherdRoots(s, [at("game")], at("home"));
  for (const dir of ["gguf", "unity", "proj", "chat", "repo", "tree", "game"]) assert.ok(roots.includes(at(dir)), dir);
  assert.ok(roots.includes(join(at("data"), "outputs")));
  assert.ok(!roots.includes(at("data")) && !roots.includes(at("home")) && !roots.includes("relative"));
  assert.deepEqual(sessions, [join(at("home"), ".claude", "projects")]);
});
