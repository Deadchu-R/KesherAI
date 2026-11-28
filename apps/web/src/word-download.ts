import { withToken } from "./api";
import { wordExportPath } from "./word-file";

/**
 * Downloads a KesherAI document as a real Word file: the server writes it (headings, lists, tables, pictures,
 * right-to-left), so the file is the same from the computer and the phone, and nothing is built in the page.
 *
 * @param id - The document's id.
 * @param ver - The older version being viewed ("v3" is 3); none: the current one.
 */
export function downloadDocx(id: string, ver?: number | null): void {
  const a = document.createElement("a");
  a.href = withToken(wordExportPath(id, ver));
  a.download = "";
  a.click();
}
