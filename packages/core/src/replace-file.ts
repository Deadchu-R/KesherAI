/**
 * The safe save and swapping a finished temporary file in (retrying on Windows' EPERM / EBUSY) and unique temporary names. The code is
 * in `@kesher/shared/replace-file`, shared with the downloads package and the desktop app; core code imports it here.
 */
export { replaceFile, uniqueTmp, writeFileSafe, writeFileSafeSync } from "@kesher/shared/replace-file";
