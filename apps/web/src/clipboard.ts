/**
 * One place for "Copy" buttons. `navigator.clipboard.writeText` silently does
 * nothing in remote (the phone app or the hub page showing the PC's UI): the page
 * is not a secure context, sits in a frame without clipboard-write permission, or
 * runs in an Android WebView. So we try, in order:
 *   1. the Capacitor Clipboard plugin (phone app, when it is installed),
 *   2. `navigator.clipboard.writeText`,
 *   3. a hidden textarea + `document.execCommand("copy")`.
 * When all fail, a small sheet opens with the text pre-selected so it can be copied by hand.
 */

/** One way to put text on the clipboard; resolves true only on real success. */
export type CopyStep = (text: string) => Promise<boolean>;

/**
 * Runs the steps in order and stops at the first that really copies.
 *
 * @param text - The text to copy.
 * @param steps - The methods to try, in order (a step that throws counts as failed).
 * @returns Whether any step succeeded.
 */
export async function copyWithSteps(text: string, steps: CopyStep[]): Promise<boolean> {
  for (const step of steps) {
    try {
      if (await step(text)) return true;
    } catch {
      /* try the next one */
    }
  }
  return false;
}

type CapClipboard = { write?: (o: { string: string }) => Promise<unknown> };

/** Step 1: the Capacitor Clipboard plugin, only inside the phone app. */
const capacitorStep: CopyStep = async (text) => {
  const cap = (globalThis as { Capacitor?: { Plugins?: { Clipboard?: CapClipboard } } }).Capacitor;
  const plugin = cap?.Plugins?.Clipboard;
  if (!plugin?.write) return false;
  await plugin.write({ string: text });
  return true;
};

/** Step 2: the web Clipboard API (needs a secure context and permission). */
const webStep: CopyStep = async (text) => {
  if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) return false;
  await navigator.clipboard.writeText(text);
  return true;
};

/** Step 3: a temporary textarea selected inside the user's tap, copied with execCommand. */
const execCommandStep: CopyStep = async (text) => {
  if (typeof document === "undefined" || !document.body) return false;
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.cssText = "position:fixed;top:0;inset-inline-start:0;width:1px;height:1px;opacity:0;";
  document.body.appendChild(area);
  const active = document.activeElement as HTMLElement | null;
  try {
    area.focus();
    area.select();
    area.setSelectionRange(0, text.length);
    return document.execCommand("copy");
  } finally {
    area.remove();
    active?.focus?.();
  }
};

/** The default order of methods. */
export const COPY_STEPS: CopyStep[] = [capacitorStep, webStep, execCommandStep];

type SheetListener = (text: string | null) => void;
const sheetListeners = new Set<SheetListener>();

/**
 * Lets the sheet component listen for "copy by hand" requests.
 *
 * @param l - Called with the text to show (null closes).
 * @returns Unsubscribe.
 */
export function onCopySheet(l: SheetListener): () => void {
  sheetListeners.add(l);
  return () => void sheetListeners.delete(l);
}

/**
 * Copies text. On failure opens the manual-copy sheet (unless `sheet` is false).
 *
 * @param text - The text to copy.
 * @param sheet - Whether to open the manual-copy sheet when every method failed.
 * @returns True only when the text really reached the clipboard.
 */
export async function copyText(text: string, sheet = true): Promise<boolean> {
  const ok = await copyWithSteps(text, COPY_STEPS);
  if (!ok && sheet) sheetListeners.forEach((l) => l(text));
  return ok;
}

/**
 * Drop-in for `navigator.clipboard.writeText`: resolves on success, rejects on
 * failure (after the manual-copy sheet opened), so existing `.then(ok, fail)` code keeps its meaning.
 *
 * @param text - The text to copy.
 */
export async function clipboardWrite(text: string): Promise<void> {
  if (!(await copyText(text))) throw new Error("copy failed");
}
