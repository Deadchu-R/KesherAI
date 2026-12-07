/**
 * Loaded with `--import` into the server process (and so into its worker threads and Node child processes, which
 * inherit the flags) when the shell starts it with "update in parts" (server-child.ts): registers the module
 * resolution of parts-hooks.ts for the parts folder named in `KESHER_PARTS_CORE`. Without that variable it does
 * nothing, so the installed code runs as always.
 */
import { register } from "node:module";
import { isAbsolute } from "node:path";
import { patchRequire } from "./parts-hooks.js";

const coreRoot = process.env.KESHER_PARTS_CORE;
if (coreRoot && isAbsolute(coreRoot)) {
  register(new URL("./parts-hooks.js", import.meta.url), { data: { coreRoot } });
  patchRequire(coreRoot);
}
