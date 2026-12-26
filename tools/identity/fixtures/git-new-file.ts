/** Golden fixtures of which paths parseStatus lists as new, for port/git.rs (K93). Made up. */
import { parseStatus } from "../../../packages/core/src/git-panel.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const status = ['## main...origin/main [ahead 1]', "?? new.txt", "?? dir/deep/x", '?? "sp ace.txt"', '?? "q\\"uote"', '?? "back\\\\slash"', " M changed.txt", "A  added.txt", "R  old -> moved", "?? a -> b", "??", "?? שלום.txt"].join("\n");
for (const path of ["new.txt", "dir/deep/x", "dir", "sp ace.txt", '"sp ace.txt"', 'q"uote', "back\\slash", "changed.txt", "added.txt", "moved", "a", "b", "", "שלום.txt", "../new.txt"])
  cases.push({ fn: "listed", in: { status, path }, out: parseStatus(status).files.some((f) => f.state === "?" && f.path === path) });
writeGolden("git-new-file", cases);
