import { useState } from "react";
import { api } from "../api";
import { getLocale, he$ } from "../i18n";
import { findFact, type MemoryTopicView } from "./chat-inline";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** The card's states: saved (done), working (loading), edit box open, fact already gone (empty), a call failed (error), removed. */
type ChipState = "kept" | "busy" | "editing" | "gone" | "error" | "undone";

/**
 * "Saved to memory" card under the answer when the model kept a fact (its `remember` tool), like Claude's "Saved memory":
 * the fact, a link to the Memory page, and one-tap Undo (deletes just that fact, found again by its text, so it works
 * after a reload and from the phone) and Edit (changes the text in place). All four states show words, not colour alone:
 * loading ("Working…"), empty (the fact is no longer in memory), error (with a retry) and done. Max 560 px, 44 px buttons,
 * `dir="auto"` text so Hebrew and English both read right.
 *
 * @param props.note - The fact as the call gave it.
 * @param props.topic - The topic the call named, if any.
 */
export function MemoryChip({ note, topic }: { note: string; topic?: string }) {
  const [state, setState] = useState<ChipState>("kept");
  const [text, setText] = useState(note);
  const [shown, setShown] = useState(note);
  const [last, setLast] = useState<"undo" | "edit">("undo");
  const [err, setErr] = useState("");
  /** Finds the fact again by its shown text and deletes it (undo) or rewrites it (edit); a missing fact is the "empty" state. */
  const run = async (kind: "undo" | "edit", next: string) => {
    setLast(kind);
    setState("busy");
    try {
      const d = await api<{ topics: MemoryTopicView[] }>("/api/memory");
      const at = findFact(d.topics, shown, topic);
      if (!at) { setState("gone"); return; }
      await api(`/api/memory/topics/${encodeURIComponent(at.topicId)}/facts/${at.index}`, { method: "PUT", body: { text: next } });
      if (kind === "edit") setShown(next);
      setState(kind === "undo" ? "undone" : "kept");
    } catch (e) {
      setErr((e as Error).message);
      setState("error");
    }
  };
  const retry = () => void run(last, last === "edit" ? text.trim() : "");
  const title =
    state === "undone" ? L("הוסר מהזיכרון", "Removed from memory")
    : state === "busy" ? L("מעדכן…", "Working…")
    : state === "gone" ? L("העובדה כבר לא בזיכרון", "No longer in memory")
    : state === "error" ? L("לא הצליח", "Did not work")
    : L("נשמר בזיכרון", "Saved to memory");
  return (
    <div className={`memory-chip${state === "undone" || state === "gone" ? " undone" : ""}`} role="status" aria-busy={state === "busy"}>
      <span aria-hidden>🧠</span>
      <span className="grow memory-chip-text" dir="auto">
        <strong>{title}</strong>
        {(state === "kept" || state === "busy") && <span className="muted"> · {shown}</span>}
        {state === "error" && err && <span className="muted"> · {err}</span>}
      </span>
      {state === "editing" && (
        <form className="memory-chip-edit row wrap" onSubmit={(e) => { e.preventDefault(); if (text.trim()) void run("edit", text.trim()); }}>
          <input className="grow" dir="auto" value={text} maxLength={300} autoFocus aria-label={L("עריכת העובדה", "Edit the fact")} onChange={(e) => setText(e.target.value)} />
          <button type="submit" className="primary chip-text" disabled={!text.trim()}>{L("שמירה", "Save")}</button>
          <button type="button" className="ghost chip-text" onClick={() => { setText(shown); setState("kept"); }}>{L("ביטול", "Cancel")}</button>
        </form>
      )}
      {(state === "kept" || state === "busy") && (
        <>
          <a className="chip-text" href="#/memory">{L("ניהול", "Manage")}</a>
          <button type="button" className="chip-text" disabled={state === "busy"} onClick={() => { setText(shown); setState("editing"); }}>✎ {L("עריכה", "Edit")}</button>
          <button type="button" className="chip-text" disabled={state === "busy"} onClick={() => void run("undo", "")}>↶ {L("ביטול", "Undo")}</button>
        </>
      )}
      {state === "error" && (
        <>
          <button type="button" className="chip-text" onClick={retry}>{L("נסה שוב", "Try again")}</button>
          <button type="button" className="chip-text" onClick={() => setState("kept")}>{L("סגור", "Dismiss")}</button>
        </>
      )}
      {state === "gone" && <a className="chip-text" href="#/memory">{L("ניהול", "Manage")}</a>}
    </div>
  );
}
