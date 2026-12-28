/**
 * Golden cases for kesher-tools/src/tools_build.rs (K116): the real build_executable against a made-up `python3`,
 * `python` and `sudo` first on the PATH (no real Python, apt or PyInstaller is run). Unix only; run it on Linux.
 */
import { chmod, mkdtemp, mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildExecutableTool } from "../../../packages/agent/src/build.js";
import { writeGolden } from "../golden.mjs";

/* eslint-disable @typescript-eslint/no-explicit-any */
/** One script for the three names. FAKE_MODE says what is missing or fails; FAKE_DIR holds the log and markers. */
const FAKE = `#!/bin/sh
printf '%s|' "\${0##*/}" "$(pwd -P)" "$@" >>"$FAKE_DIR/log"
echo >>"$FAKE_DIR/log"
if [ "\${0##*/}" = sudo ]; then
  if [ "$FAKE_MODE" = installs-python ]; then : >"$FAKE_DIR/python"; exit 0; fi
  echo "E: no such package"; exit 100
fi
case "$FAKE_MODE" in
  no-python|installs-python) if [ ! -f "$FAKE_DIR/python" ]; then echo "Python 2.7.18"; exit 0; fi ;;
esac
if [ "$1" = --version ]; then echo "Python 3.12.0"; exit 0; fi
if [ "$2" = pip ]; then
  if [ "$FAKE_MODE" = pip-fails ]; then i=0; while [ $i -lt 45 ]; do echo "pip line $i"; i=$((i+1)); done; exit 1; fi
  exit 0
fi
if [ "$3" = --version ]; then
  case "$FAKE_MODE" in no-installer|pip-fails) exit 1 ;; esac
  echo 6.0; exit 0
fi
if [ "$FAKE_MODE" = build-fails ]; then echo "SyntaxError: bad"; exit 2; fi
name=
while [ $# -gt 0 ]; do if [ "$1" = --name ]; then name=$2; fi; shift; done
if [ "$FAKE_MODE" != no-file ]; then mkdir -p dist; : >"dist/$name"; fi
echo built
`;

/** Names with characters a shell reads specially; each must reach the program as written. */
const ODD = ["a $(echo marker).py", "b `echo marker`.py", "c $HOME.py", "d 'one' two.py", 'e "three".py', "f;g&h.py"];

async function main(): Promise<void> {
  const steps: Array<[string, Record<string, unknown>]> = [
    ["ok", { entry: "calc.py" }], ["ok", { entry: "sub/My Tool.py", windowed: false }], ["ok", { entry: "calc.py", name: "  Big Calc! " }],
    ["ok", { entry: "calc.py", name: "!!!" }], ["ok", { entry: "calc.py", name: null, windowed: null }], ["ok", { entry: "UP.PY" }],
    ["ok", { entry: "חשבון.py" }], ["ok", { entry: "calc.py", name: 7 }],
    ...ODD.map((entry): [string, Record<string, unknown>] => ["ok", { entry, windowed: false }]),
    ["ok", {}], ["ok", { entry: "main.js" }], ["ok", { entry: "gone.py" }], ["ok", { entry: "../out.py" }], ["ok", { entry: "/etc/x.py" }],
    ["no-installer", { entry: "calc.py" }], ["pip-fails", { entry: "calc.py" }], ["build-fails", { entry: "calc.py" }],
    ["no-file", { entry: "calc.py", name: "other" }], ["installs-python", { entry: "calc.py" }], ["no-python", { entry: "calc.py" }],
  ];
  const base = await realpath(await mkdtemp(join(tmpdir(), "kb-")));
  const bin = join(base, "bin");
  await mkdir(bin);
  for (const name of ["python3", "python", "sudo"]) {
    await writeFile(join(bin, name), FAKE);
    await chmod(join(bin, name), 0o755);
  }
  process.env.PATH = `${bin}:${process.env.PATH}`;
  const cases: unknown[] = [{ fn: "fake", in: null, out: FAKE }, { fn: "spec", in: null, out: buildExecutableTool.spec }];
  for (const [at, [mode, input]] of steps.entries()) {
    const root = join(base, `p${at}`);
    const state = join(base, `s${at}`);
    await mkdir(join(root, "sub"), { recursive: true });
    await mkdir(state);
    for (const file of ["calc.py", "UP.PY", "חשבון.py", "sub/My Tool.py", ...ODD]) await writeFile(join(root, file), "print(1)\n");
    Object.assign(process.env, { FAKE_MODE: mode, FAKE_DIR: state });
    const card = { command: buildExecutableTool.commandOf!(input), preview: await buildExecutableTool.preview!(input, {} as any) };
    const plain = (s: string) => s.replaceAll(root, "$DIR");
    let out: Record<string, unknown>;
    try {
      const done = (await buildExecutableTool.run(input, { workspace: root, signal: new AbortController().signal } as any)) as any;
      out = { output: done.output, files: done.files };
    } catch (err) {
      const message = plain((err as Error).message);
      out = { refused: message.includes("outside the project folder") ? "outside" : message };
    }
    const log = plain(await readFile(join(state, "log"), "utf8").catch(() => ""));
    cases.push({ fn: "run", in: { mode, input }, out: { card, ...out, log } });
  }
  await rm(base, { recursive: true, force: true });
  writeGolden("agent-build", cases);
}

await main();
