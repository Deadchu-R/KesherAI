/**
 * What the desktop app asks before it frees a window that stayed hidden (apps/desktop idle-window.ts): does this page
 * hold anything a reload would lose? `window.kesherHold()` answers "" when not, else one word why. When in doubt it
 * holds: keeping a window costs only memory.
 */

/** The pages a reload rebuilds from the server; editors, players, recorders and forms are not on the list. */
const REBUILDS = /^(#\/?|#\/c\/[\w-]+(\/h\/[\w-]+)?|#\/tasks|#\/task-inbox(\/[^?]*)?|#\/runs(\/[^?]*)?|#\/archived|#\/research(\/[^?]*)?)?(\?.*)?$/;

/** Elements whose state lives only in the page. */
const OPEN = 'iframe, canvas, video, audio, .xterm, [role="dialog"], [role="alertdialog"], dialog[open], .q-opt[aria-checked="true"]';

/** Boxes of free text; a draft, and the files attached to it (lines in the box), live here. */
const BOXES = 'textarea, [contenteditable]:not([contenteditable="false"])';

/**
 * Whether a page is one that a reload rebuilds.
 *
 * @param hash - `location.hash`.
 */
export function safeToRebuild(hash: string): boolean {
  return REBUILDS.test(hash);
}

interface Field {
  type?: string;
  value?: string;
  textContent?: string | null;
  isConnected?: boolean;
}

type Track = { readyState: string };
type Capture = (...args: unknown[]) => Promise<{ getTracks(): Track[] }>;

/**
 * Starts keeping count (microphone, camera and screen streams, requests that write, fields typed into) and puts
 * `kesherHold` on the window. Call it once, before the page starts its work.
 *
 * @param win - The page's window.
 */
export function installPageHold(win: Window): void {
  const tracks = new Set<Track>();
  const typed = new Set<Field>();
  let writes = 0;

  const media = win.navigator.mediaDevices as unknown as Record<string, Capture | undefined> | undefined;
  for (const name of ["getUserMedia", "getDisplayMedia"]) {
    const real = media?.[name];
    if (!media || !real) continue;
    media[name] = async (...args) => {
      const stream = await real.apply(media, args);
      for (const t of stream.getTracks()) tracks.add(t);
      return stream;
    };
  }

  const send = win.fetch;
  win.fetch = (input, init) => {
    const method = (init?.method ?? (typeof input === "object" && "method" in input ? input.method : "GET")).toUpperCase();
    const answer = send.call(win, input, init);
    if (method === "GET" || method === "HEAD") return answer;
    writes++;
    const done = () => void writes--;
    void Promise.resolve(answer).then(done, done);
    return answer;
  };

  win.document.addEventListener(
    "input",
    (e) => {
      const field = e.target as unknown as Field;
      if (!["checkbox", "radio", "range"].includes(field.type ?? "")) typed.add(field);
    },
    true,
  );

  const filled = (f: Field) => !!(f.value ?? f.textContent ?? "").trim();
  (win as unknown as { kesherHold(): string }).kesherHold = () => {
    if (!safeToRebuild(win.location.hash)) return "page";
    for (const t of tracks) if (t.readyState === "ended") tracks.delete(t);
    if (tracks.size) return "media";
    if (writes > 0) return "saving";
    for (const f of typed) if (!f.isConnected) typed.delete(f);
    if ([...typed].some(filled) || Array.from(win.document.querySelectorAll(BOXES) as unknown as ArrayLike<Field>).some(filled)) return "typed";
    if (win.speechSynthesis?.speaking || win.document.querySelectorAll(OPEN).length) return "open";
    return "";
  };
}
