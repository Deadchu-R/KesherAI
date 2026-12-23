/**
 * Golden lines for kesherd's command host (agent/shell_host.rs): what `runShell` answers for harmless `sh` commands
 * and what `waitsForInput` says of some endings. Run it on Linux or macOS.
 */
import { runShell, waitsForInput } from "../../../packages/agent/src/shell.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const run = async (command: string, timeoutMs = 20_000, inputWaitMs = 30_000) => {
  const out = await runShell(command, "/", timeoutMs, new AbortController().signal, undefined, { KESHER_X: "from the project" }, undefined, inputWaitMs);
  cases.push({ command, timeoutMs, inputWaitMs, out });
};
await run("printf 'a\\nb'");
await run("echo שלום 1>&2; exit 3");
await run('echo "$CI $FORCE_COLOR $GIT_AUTHOR_NAME <$GIT_COMMITTER_EMAIL> $KESHER_X"; pwd');
await run("read x || echo no keyboard");
await run("kill -9 $$");
await run("echo start; exec sleep 5", 500);
await run("printf 'Continue? [y/n] '; exec sleep 9", 20_000, 600);
await run("sleep 9 & echo left behind");

for (const text of ["Continue? [Y/n]", "Overwrite (yes/no) ?\n\n", "Password:", "Enter passphrase for key:", "passwords:", "Press any key to continue . . .", "press entering", "Enter the new date:", "Entered: 3", "Type. Then:", "select> ", "Compiling:", "really?\r\ndone", "", "x".repeat(201) + "?", "מה?"])
  cases.push({ text, waits: waitsForInput(text) });
writeGolden("shell", cases);
