/**
 * Text boxes take their direction from what is typed in them. A box without a `dir` follows the page: in the Hebrew
 * interface an English path or prompt is laid out right-to-left and its punctuation jumps ("src/app.ts." shows as
 * ".src/app.ts"); in the English one a Hebrew sentence does the same. When a text box gets focus or input and has no
 * `dir` of its own, it gets `dir="auto"` (the browser then follows the first letter, and an empty box follows the page).
 */

/** Input types that hold free text; buttons, numbers, dates and checkboxes keep their direction. */
const TEXT_TYPES = new Set(["", "text", "search", "url", "email"]);

/** What `needsAutoDir` looks at: the tag, the input type, the `dir` attribute and contenteditable. */
export interface DirTarget { tagName: string; type?: string; dir?: string | null; editable?: boolean }

/**
 * True when the element is a text box (textarea, a text input, an editable area) with no direction of its own.
 *
 * @param el - The tag name, input type, current `dir` attribute and whether it is contenteditable.
 * @returns Whether to give it `dir="auto"`.
 */
export function needsAutoDir(el: DirTarget): boolean {
  if (el.dir) return false;
  const tag = el.tagName.toLowerCase();
  if (tag === "textarea") return true;
  if (tag === "input") return TEXT_TYPES.has((el.type ?? "").toLowerCase());
  return !!el.editable;
}

/** Listens on the whole page (focus and input) and gives text boxes without a `dir` the `dir="auto"`. Call once. */
export function startAutoDir(doc: Document = document): void {
  const mark = (e: Event) => {
    const el = e.target as HTMLElement | null;
    if (!el || typeof el.getAttribute !== "function") return;
    const target: DirTarget = { tagName: el.tagName, type: el.getAttribute("type") ?? "", dir: el.getAttribute("dir"), editable: el.isContentEditable };
    if (needsAutoDir(target)) el.setAttribute("dir", "auto");
  };
  doc.addEventListener("focusin", mark, true);
  doc.addEventListener("input", mark, true);
}
