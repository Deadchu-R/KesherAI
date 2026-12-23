/** Golden cases for agent/tools_write.rs (K116): the real write_file and edit_file in a temporary folder. */
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CODE_TOOLS } from "../../../packages/agent/src/tools.js";
import { writeGolden } from "../golden.mjs";

/* eslint-disable @typescript-eslint/no-explicit-any */
async function main(): Promise<void> {
  const long = Array.from({ length: 320 }, (_, i) => `line ${i}`).join("\n");
  const files: Array<[string, string]> = [["a.txt", "one\ntwo\nthree\ntwo\n"], ["crlf.txt", "alpha\r\nbeta\r\ngamma\r\n"], ["code.py", "def f():\n    if x:\n        return 1\n    return 2\n"], ["long.txt", long], ["secret.env", "K=[key hidden]\n"]];
  const steps: Array<[string, Record<string, unknown>]> = [
    ["write_file", { path: "new/deep/n.txt", content: "hi\n" }], ["write_file", { path: "a.txt", content: "one\nTWO\n" }], ["write_file", { path: "long.txt", content: "short" }],
    ["write_file", { path: "x.txt", content: "p=[password hidden]" }], ["write_file", { path: "big.txt", content: "é".repeat(1500) }], ["write_file", { path: "../out.txt", content: "x" }],
    ["write_file", { path: "/etc/nope", content: "x" }], ["write_file", { path: "link/x.txt", content: "x" }], ["write_file", { path: "dangling", content: "x" }],
    ["edit_file", { path: "crlf.txt", old_text: "alpha\nbeta", new_text: "A\nB" }], ["edit_file", { path: "a.txt", old_text: "o", new_text: "0" }],
    ["edit_file", { path: "a.txt", old_text: "o", new_text: "$&", replace_all: true }], ["edit_file", { path: "code.py", old_text: "if x:\n    return 1", new_text: "if y:\n    return 3" }],
    ["edit_file", { path: "code.py", old_text: "  12  return 2", new_text: "  12  return 4" }], ["edit_file", { path: "code.py", old_text: "nothing here", new_text: "" }],
    ["edit_file", { path: "gone.txt", old_text: "a", new_text: "b" }], ["edit_file", { path: "a.txt", old_text: "", new_text: "b" }], ["edit_file", { path: "secret.env", old_text: "K=", new_text: "J=" }],
    ["edit_file", { path: "secret.env", old_text: "J=", new_text: "[email hidden]=" }],
  ];
  const root = await mkdtemp(join(tmpdir(), "kw-"));
  const outside = await mkdtemp(join(tmpdir(), "ko-"));
  for (const [name, text] of files) await writeFile(join(root, name), text);
  await mkdir(join(root, "new"));
  await symlink(outside, join(root, "link"));
  await symlink(join(outside, "later.txt"), join(root, "dangling"));
  const cases: unknown[] = [{ fn: "files", in: files, out: null }];
  for (const [name, input] of steps) {
    const tool = CODE_TOOLS.find((t) => t.spec.name === name)!;
    let out: unknown;
    try {
      const r = await tool.run(input, { workspace: root, extraRoots: [], signal: new AbortController().signal, recordChange: () => undefined } as any);
      out = { output: r.output, diff: r.diff, file: await readFile(join(root, input.path as string), "utf8") };
    } catch (err) {
      const message = (err as Error).message;
      // How an outside path is refused differs; that it is refused does not.
      out = { refused: /outside/.test(message) ? "outside" : message };
    }
    cases.push({ fn: name, in: input, out });
  }
  await rm(root, { recursive: true, force: true });
  await rm(outside, { recursive: true, force: true });
  writeGolden("agent-write", cases);
}
void main();
