import { test } from "node:test";
import assert from "node:assert/strict";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { childEnv } from "./child-env.js";

const INPUTS: Array<{ from: Record<string, string>; extra: Record<string, string> }> = [
  { from: {}, extra: {} },
  { from: { PATH: "/bin", Path: "C:\\x", SystemRoot: "C:\\Windows", HOME: "/h", ANTHROPIC_API_KEY: "k", GITHUB_TOKEN: "t", AWS_SECRET_ACCESS_KEY: "a", SSH_AUTH_SOCK: "/s", NODE_OPTIONS: "--require x" }, extra: {} },
  { from: { PATH: "/bin", API_KEY: "mine" }, extra: { API_KEY: "its", CLAUDE_PLUGIN_ROOT: "/p" } },
  { from: { "programfiles(x86)": "C:\\P", xdg_data_home: "/d", PATHS: "no", XPATH: "no", "": "no", "שלום": "no", LANG: "he_IL.UTF-8" }, extra: { LANG: "en" } },
  { from: { TERM: "", KESHERD_TOKEN: "made-up", OPENAI_API_KEY: "made-up" }, extra: { "שם": "ערך" } },
];

test("childEnv: the cases the Rust port is compared with", () => {
  const cases = INPUTS.map((c) => ({ ...c, out: childEnv(c.from, c.extra) }));
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("child_env", cases);
  assert.deepEqual(readGolden("child_env").map((c) => JSON.stringify(c)), cases.map((c) => JSON.stringify(c)));
});
