/**
 * The temporary folder of an identity test run, which "/R" stands for in the cases and the fixtures. On Windows the
 * folder is put in with `/` (a `\` would break the JSON files it is written into), and what comes out, joined with
 * `\` and possibly escaped as JSON one or more times, is turned back into "/R/...". On POSIX it only swaps the name.
 */
export function identityPaths(nativeRoot: string): { root: string; real: (text: string) => string; plain: (text: string) => string } {
  const root = nativeRoot.replaceAll("\\", "/");
  const real = (text: string) => text.replaceAll("/R/", `${root}/`);
  const literal = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const plain = (text: string): string => {
    let out = text;
    // Each level of JSON escaping doubles the backslashes; a path keeps one level all the way through.
    for (const width of nativeRoot.includes("\\") ? [8, 4, 2, 1] : []) {
      const separator = "\\".repeat(width);
      const sep = `${literal(separator)}(?!\\\\)`;
      const path = new RegExp(`${literal(nativeRoot.replaceAll("\\", separator))}((?:(?:${sep}|/)[^\\\\/"\\r\\n,]+)*)`, "g");
      out = out.replace(path, (_, tail: string) => `/R${tail.replaceAll(separator, "/")}`);
    }
    return out.replaceAll(root, "/R");
  };
  return { root, real, plain };
}
