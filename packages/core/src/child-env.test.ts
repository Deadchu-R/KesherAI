import { test } from "node:test";
import assert from "node:assert/strict";
import { builtInNode, childEnv } from "./child-env.js";

test("childEnv keeps what a program needs and drops keys and tokens", () => {
  const env = childEnv({ PATH: "/bin", Path: "C:\\x", SystemRoot: "C:\\Windows", HOME: "/h", ANTHROPIC_API_KEY: "k", GITHUB_TOKEN: "t", AWS_SECRET_ACCESS_KEY: "a", SSH_AUTH_SOCK: "/s", NODE_OPTIONS: "--require x" });
  assert.deepEqual(Object.keys(env).sort(), ["HOME", "PATH", "Path", "SystemRoot"]);
});

test("childEnv adds the package's own values on top", () => {
  assert.deepEqual(childEnv({ PATH: "/bin", API_KEY: "mine" }, { API_KEY: "its", CLAUDE_PLUGIN_ROOT: "/p" }), { PATH: "/bin", API_KEY: "its", CLAUDE_PLUGIN_ROOT: "/p" });
});

test("builtInNode leaves other commands and plain Node alone", () => {
  const env: Record<string, string> = {};
  assert.equal(builtInNode("python", env), "python");
  if (!process.versions.electron) assert.equal(builtInNode("node", env), "node");
  assert.equal(env.ELECTRON_RUN_AS_NODE, undefined);
});
