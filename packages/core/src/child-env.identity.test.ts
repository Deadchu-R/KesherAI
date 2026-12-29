import { test } from "node:test";
import assert from "node:assert/strict";
import { builtInNode, childEnv } from "./child-env.js";
// @ts-expect-error plain JavaScript helper without types
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";

const NAMES = ["PATH", "Path", "pathext", "SystemRoot", "ProgramFiles(x86)", "PROGRAMFILES(X86)", "ProgramFiles", "HOME", "LANG", "LC_ALL", "LC_MESSAGES", "TZ", "TERM", "XDG_CACHE_HOME", "XDG_STATE_HOME", "NUMBER_OF_PROCESSORS", "ANTHROPIC_API_KEY", "GITHUB_TOKEN", "SSH_AUTH_SOCK", "NODE_OPTIONS", "PATHX", "XPATH", " PATH", "PATH ", "PATH\n", "ſhell", "ſystemroot", "uſer", "\u212Aey", "משתמש", "שם", "", "OS", "Os", "USER_X"];

const cases: unknown[] = [];
for (const name of NAMES) cases.push({ function: "childEnv", in: { from: { [name]: "v-" + name.length }, extra: {} }, out: childEnv({ [name]: "v-" + name.length }, {}) });
const mixed = { ANTHROPIC_API_KEY: "k1", PATH: "/bin", Path: "C:\\x", HOME: "/h", GITHUB_TOKEN: "t1", SystemRoot: "C:\\Windows", TERM: "xterm", שם: "ערך", LANG: "he_IL.UTF-8" };
const extras: Array<Record<string, string>> = [
  {},
  { API_KEY: "its", CLAUDE_PLUGIN_ROOT: "/p" },
  { PATH: "/other", NEW_ONE: "1" },
  { HOME: "", שם: "ערך" },
  { ANTHROPIC_API_KEY: "mine" },
];
for (const extra of extras) cases.push({ function: "childEnv", in: { from: mixed, extra }, out: childEnv(mixed, extra) });
cases.push({ function: "childEnv", in: { from: {}, extra: {} }, out: childEnv({}, {}) });
cases.push({ function: "childEnv", in: { from: { PATH: "/bin", API_KEY: "mine" }, extra: { API_KEY: "its", CLAUDE_PLUGIN_ROOT: "/p" } }, out: childEnv({ PATH: "/bin", API_KEY: "mine" }, { API_KEY: "its", CLAUDE_PLUGIN_ROOT: "/p" }) });
for (const command of ["node", "python", "Node", "node ", "", "נוד"]) {
  const env = { PATH: "/bin", A: "1" };
  const out = builtInNode(command, env);
  cases.push({ function: "builtInNode", in: { command, env: { PATH: "/bin", A: "1" }, electron: false }, out: { command: out, env } });
}

test("child_env: the cases the Rust port reads are what the TypeScript gives", () => {
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("child_env", cases);
  assert.deepEqual(readGolden("child_env").map((c: unknown) => JSON.stringify(c)), cases.map((c) => JSON.stringify(c)));
});
