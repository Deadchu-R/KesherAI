/**
 * Mount helper for embedding Univer Sheets/Docs in the in-chat artifact viewer.
 * The Univer library is loaded by the caller (a lazy import) and passed in as a
 * `UniverFactory`, so this file has no dependency and the lifecycle can be tested.
 * Everything a mount adds (DOM nodes, listeners, the Univer instance) is tracked
 * and removed by `dispose()`.
 */

/** The part of an element this helper uses. */
export interface EmbedElement {
  dir: string;
  className: string;
  dataset: Record<string, string | undefined>;
  appendChild(child: EmbedElement): unknown;
  remove(): void;
  addEventListener(type: string, fn: (e: unknown) => void): void;
  removeEventListener(type: string, fn: (e: unknown) => void): void;
}

/** The part of document this helper uses. */
export interface EmbedDocument {
  createElement(tag: string): EmbedElement;
}

/** A running Univer instance. */
export interface UniverHandle {
  dispose(): void;
}

/** Which Univer app to show. */
export type UniverKind = "sheet" | "doc";

/** Builds a Univer instance inside `container`. */
export type UniverFactory = (container: EmbedElement, opts: { kind: UniverKind; dark: boolean; rtl: boolean; data?: unknown }) => UniverHandle;

/** Options for one mount. */
export interface UniverMountOptions {
  kind: UniverKind;
  /** The saved workbook or document snapshot, if any. */
  data?: unknown;
  /** Dark theme; follows the app theme. */
  dark?: boolean;
  /** Right-to-left (Hebrew). */
  rtl?: boolean;
}

/** A mounted viewer. */
export interface UniverMount {
  /** The element Univer draws into. */
  readonly root: EmbedElement;
  /** Adds a listener that `dispose()` removes. */
  listen(target: Pick<EmbedElement, "addEventListener" | "removeEventListener">, type: string, fn: (e: unknown) => void): void;
  /** Stops Univer, removes all listeners and the DOM node. Safe to call twice. */
  dispose(): void;
}

/**
 * Mounts a Univer sheet or doc into `host` with RTL and dark styling applied.
 * @param doc - The document used to create the root element.
 * @param host - The artifact viewer element that gets the root.
 * @param make - Builds the Univer instance (the lazy-loaded library).
 * @param opts - Which app, its data, and the dark / RTL flags.
 * @returns The mount; call `dispose()` when the viewer unmounts.
 */
export function mountUniver(doc: EmbedDocument, host: EmbedElement, make: UniverFactory, opts: UniverMountOptions): UniverMount {
  const dark = opts.dark === true;
  const rtl = opts.rtl === true;
  const root = doc.createElement("div");
  root.className = `univer-embed univer-${opts.kind}${dark ? " univer-dark" : ""}`;
  root.dir = rtl ? "rtl" : "ltr";
  root.dataset.theme = dark ? "dark" : "light";
  host.appendChild(root);
  const listeners: Array<() => void> = [];
  let handle: UniverHandle | null = null;
  let done = false;
  try {
    handle = make(root, { kind: opts.kind, dark, rtl, data: opts.data });
  } catch (err) {
    root.remove();
    throw err;
  }
  return {
    root,
    listen(target, type, fn) {
      if (done) return;
      target.addEventListener(type, fn);
      listeners.push(() => target.removeEventListener(type, fn));
    },
    dispose() {
      if (done) return;
      done = true;
      for (const off of listeners.splice(0)) off();
      try { handle?.dispose(); } finally { handle = null; root.remove(); }
    },
  };
}
