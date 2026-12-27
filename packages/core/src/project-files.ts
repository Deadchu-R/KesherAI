/** The {@link HasFile} of a project folder on this computer. */
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { HasFile } from "@kesher/shared";

/**
 * @param dir - The project folder; unset when none is picked.
 * @returns Whether that folder has a file; never, without a folder.
 */
export function projectFiles(dir: string | undefined): HasFile {
  return (path) => !!dir && existsSync(join(dir, path));
}
