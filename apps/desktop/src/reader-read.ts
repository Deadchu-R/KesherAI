/**
 * How the Gemini research reader (packages/core/src/gemini-reader.ts) reads a Gemini page in KesherAI's browser pane:
 * the in-page script that picks the conversation on screen (and a Deep Research report's document panel), and the read
 * in parts that sends a big page back a piece at a time. No Electron here, so it is tested on its own.
 */

/**
 * The research reader's text of a Gemini page, as an in-page function's source: only the conversation on screen. Gemini's
 * single-page app can keep an earlier chat's turns in the page (laid out but off screen or see-through), so the whole
 * page's text mixed two chats. Its turns are its `user-query` and `model-response` elements (the page's own structure,
 * not CSS classes); only those that are visible and inside the conversation box that is on screen are read, each under
 * the label the reader parses ("You said" / "Gemini said"). A page without them (the home page, a changed layout): the
 * main landmark's visible text, as before.
 *
 * A Deep Research report shows in its own document panel, not in the turns: the panel is found by structure (a custom
 * element named for it, or the box around its "Share & Export" control that holds no turn) and its text follows the
 * conversation after the line "[Research document]" (core's RESEARCH_DOC). The conversation is cut at 60,000 characters,
 * the document at 150,000 (core's MAX_TEXT and MAX_DOC_TEXT).
 */
export const READER_SCOPED_TEXT = `() => {
  const clean = (t) => (t || "").replace(/\\n{3,}/g, "\\n\\n").trim();
  // A turn's own hidden label ("You said", "Gemini said") is left out: each turn gets one label below.
  const body = (t) => clean(t).split("\\n").filter((l) => !/^(?:you said|אמרת|gemini said|gemini אמר)$/i.test(l.trim())).join("\\n");
  const seen = (el) => {
    if (el.checkVisibility && !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  const onScreen = (el) => {
    const r = el.getBoundingClientRect();
    return r.right > 0 && r.bottom > 0 && r.left < innerWidth && r.top < innerHeight;
  };
  const box = (el) => el.closest("chat-window, infinite-scroller, [role=main], main") || document.body;
  const turns = [...document.querySelectorAll("user-query, model-response")].filter(seen);
  const boxes = [...new Set(turns.map(box))].filter((b) => seen(b) && onScreen(b));
  const mine = turns.filter((t) => boxes.includes(box(t)));
  const label = (el) => (el.getAttribute("aria-label") || el.innerText || "").replace(/\\s+/g, " ").trim();
  const panels = [...document.querySelectorAll("*")].filter((e) => e.tagName.includes("-") && /immersive|deep-research|research-doc/i.test(e.tagName) && !e.querySelector("user-query, model-response") && seen(e));
  for (const b of document.querySelectorAll("button, [role=button]")) {
    if (b.closest("user-query, model-response") || !seen(b) || !/^(?:share (?:&|and) export|export|שיתוף וייצוא|ייצוא)$/i.test(label(b))) continue;
    let best;
    for (let el = b.parentElement; el && el !== document.body && !el.querySelector("user-query, model-response"); el = el.parentElement) if ((el.innerText || "").length > 500) best = el;
    if (best) panels.push(best);
  }
  const doc = panels.reduce((a, b) => (a && (a.innerText || "").length >= (b.innerText || "").length ? a : b), undefined);
  const tail = doc ? "\\n\\n[Research document]\\n" + clean(doc.innerText).slice(0, 150000) : "";
  if (!mine.length) return clean((document.querySelector("main") || document.body).innerText).slice(0, 60000) + tail;
  return mine.map((t) => (t.tagName === "USER-QUERY" ? "You said\\n" : "Gemini said\\n") + body(t.innerText)).join("\\n\\n").slice(0, 60000) + tail;
}`;

/** The size of one part of the reader's text sent back from the page (a big page is read in parts, never all at once). */
export const READER_CHUNK = 40_000;

/**
 * Reads a Gemini page for the reader in parts: the page works out its text once ({@link READER_SCOPED_TEXT}) and keeps it
 * in the helpers' isolated world, then sends it back {@link READER_CHUNK} characters at a time; the controls are read
 * last, without the whole page's layout text (`readPage({ text: false })`).
 *
 * @param run - Runs one expression in the page's helpers world (the pane's `inPage`) and answers its value.
 * @returns The page read: its controls, its address and the scoped text.
 */
export async function readInParts(run: (code: string) => Promise<unknown>): Promise<Record<string, unknown>> {
  const size = Number(await run(`(globalThis.__kesherReaderText = String((${READER_SCOPED_TEXT})())).length`)) || 0;
  const parts: string[] = [];
  for (let at = 0; at < size; at += READER_CHUNK) parts.push(String(await run(`String(globalThis.__kesherReaderText || "").slice(${at}, ${at + READER_CHUNK})`)));
  const page = (await run(`(delete globalThis.__kesherReaderText, Object.assign(readPage({ text: false }), { url: location.href }))`)) as Record<string, unknown>;
  return { ...page, text: parts.join("") };
}
