import { useEffect, useRef, useState } from "react";
import { getLocale, he$ } from "../i18n";
import { debugOffLine, diagnose } from "./wear-diagnose";
import { cleanAddress, isLocalAddress, problemText, typingAddress, type WearProblem, type WearState } from "./wear-install";
import { SAVED_COPY, connectSaved, forgetWatch, rememberWatch, seenText, type AttemptResult, type KeyValue, type SavedWatch } from "./wear-saved";
import "./wear-install.css";
import { Card } from "../ui/Look";
import { Button } from "../ui/Button";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);
const W = (w: readonly [string, string]) => L(w[0], w[1]);

/** The plugin calls this card uses (all exist already in WearInstallPlugin.java). */
export interface WearCalls {
  check(): Promise<WearState>;
  next(): Promise<WearState>;
  restart(): Promise<WearState>;
  skipPairing(): Promise<WearState>;
  discover(o: { on: boolean }): Promise<WearState>;
  install(o: { address?: string }): Promise<WearState>;
}

/** How long one install may take, and how long the Wi-Fi search may take, before giving up. */
const INSTALL_MS = 180_000;
const SEARCH_MS = 8_000;

interface Props {
  p: WearCalls;
  /** The plugin's latest state (the parent listens to its events). */
  s: WearState | null;
  watches: SavedWatch[];
  store: KeyValue;
  onChange(list: SavedWatch[]): void;
  /** Opens the full guide (pairing code, first install); an address pre-fills the install step. */
  onGuide(address?: string): void;
}

/**
 * Settings → Watch, top: "Your watch: <name>" with Connect / Forget for every watch the phone installed on. Connect
 * tries the saved address, looks for the watch on the Wi-Fi when it moved, and asks for the address by hand only
 * when both fail; the pairing code is asked again only when the watch says it does not know this phone.
 */
export function SavedWatches({ p, s, watches, store, onChange, onGuide }: Props) {
  const he = getLocale() === "he";
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<{ id: string; text: string; bad?: boolean } | null>(null);
  const [manual, setManual] = useState<{ id: string; at: string } | null>(null);
  const [forgetting, setForgetting] = useState<string | null>(null);

  // Latest plugin state, and whoever waits for it to reach some point (an install ending, an address found).
  const latest = useRef<WearState | null>(s);
  const waiters = useRef<Array<{ test: (x: WearState) => boolean; done: (x: WearState | null) => void }>>([]);
  useEffect(() => {
    latest.current = s;
    if (!s) return;
    waiters.current = waiters.current.filter((w) => {
      if (!w.test(s)) return true;
      w.done(s);
      return false;
    });
  }, [s]);
  const until = (test: (x: WearState) => boolean, ms: number): Promise<WearState | null> =>
    new Promise((resolve) => {
      if (latest.current && test(latest.current)) return resolve(latest.current);
      const w = { test, done: (x: WearState | null) => { clearTimeout(t); resolve(x); } };
      const t = setTimeout(() => { waiters.current = waiters.current.filter((y) => y !== w); resolve(null); }, ms);
      waiters.current.push(w);
    });

  /** Walks the plugin's flow to the install step (the watch is already paired: the pairing step is skipped). */
  const enterInstall = async (): Promise<WearState> => {
    let st = await p.restart();
    st = await p.check();
    for (let i = 0; i < 6 && st.step !== "INSTALL"; i++) st = st.step === "PAIR" ? await p.skipPairing() : await p.next();
    return st;
  };

  const attempt = async (address: string): Promise<AttemptResult> => {
    try {
      const at = await enterInstall();
      if (at.step !== "INSTALL") return { ok: false, problem: at.problem ?? "NOT_ON_WIFI" };
      const first = await p.install({ address });
      const end = first.status === "WORKING" ? await until((x) => x.status === "DONE" || x.status === "ERROR", INSTALL_MS) : first;
      if (end?.status === "DONE") return { ok: true };
      return { ok: false, problem: end?.problem ?? "DROPPED" };
    } catch {
      return { ok: false, problem: "DROPPED" };
    }
  };

  const rediscover = async (tried: readonly string[]): Promise<string | undefined> => {
    setNote({ id: busy ?? "", text: W(SAVED_COPY.searching) });
    try { await p.discover({ on: true }); } catch { return undefined; }
    const hit = await until((x) => !!x.connectAddress && !tried.includes(x.connectAddress), SEARCH_MS);
    return hit?.connectAddress || undefined;
  };

  const connect = async (w: SavedWatch, address: string) => {
    setBusy(w.id);
    setManual(null);
    setNote({ id: w.id, text: W(SAVED_COPY.trying) });
    const out = await connectSaved(address, { attempt, rediscover });
    setBusy(null);
    if (out.kind === "ok") {
      onChange(rememberWatch(store, { name: latest.current?.watchName ?? w.name, address: out.address, now: Date.now() }));
      setNote({ id: w.id, text: `${W(out.changed ? SAVED_COPY.doneMoved : SAVED_COPY.done)} ${debugOffLine(he)}` });
    } else if (out.kind === "manual") {
      setNote({ id: w.id, text: W(SAVED_COPY.manual), bad: true });
      setManual({ id: w.id, at: address });
    } else if (out.kind === "repair") {
      setNote(null);
      onGuide(address);
    } else {
      const why = diagnose({ status: "ERROR", problem: out.problem as WearProblem, networkHint: latest.current?.networkHint, networkHintText: latest.current?.networkHintText, detail: latest.current?.detail }, he);
      setNote({ id: w.id, text: why ? [why.cause, why.hint].filter(Boolean).join(" ") : problemText(out.problem as WearProblem, he), bad: true });
    }
  };

  return (
    <Card variant="card" className="wear-install" dir={he ? "rtl" : "ltr"}>
      <h3>{watches.length > 1 ? W(SAVED_COPY.titleMany) : W(SAVED_COPY.title)}</h3>
      {watches.map((w) => (
        <div key={w.id} className="wear-saved">
          <p className="wear-saved-name" dir="auto"><strong>{watches.length > 1 ? w.name : `${W(SAVED_COPY.title)}: ${w.name}`}</strong></p>
          <p className="muted small" dir="auto">{seenText(w.lastSeen, Date.now(), he)}</p>
          {busy === w.id && s && s.status === "WORKING" && s.percent > 0 && (
            <div className="wear-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={s.percent}><span style={{ width: `${s.percent}%` }} /></div>
          )}
          {note?.id === w.id && <p className={note.bad ? "wear-problem" : "wear-check ok"} role={note.bad ? "alert" : "status"} dir="auto">{note.text}</p>}
          {s?.askOnWatch && busy === w.id && <p className="wear-check ask" role="alert" dir="auto">{L("בשעון: להקיש \"Allow\" (ולסמן \"Always allow\").", "On the watch: tap \"Allow\" (and tick \"Always allow\").")}</p>}
          {manual?.id === w.id && (
            <div className="wear-form">
              <label dir="auto">{W(SAVED_COPY.addressLabel)}
                <input dir="ltr" inputMode="text" autoCapitalize="off" autoCorrect="off" spellCheck={false} value={manual.at}
                  onChange={(e) => setManual({ id: w.id, at: typingAddress(e.target.value) })} placeholder="192.168.1.50:41235" />
              </label>
              <Button variant="primary" className="wear-big" disabled={!isLocalAddress(manual.at)} onClick={() => void connect(w, cleanAddress(manual.at))}>{W(SAVED_COPY.tryAddress)}</Button>
            </div>
          )}
          {forgetting === w.id ? (
            <div className="wear-form">
              <p dir="auto">{W(SAVED_COPY.forgetAsk)}</p>
              <div className="wear-nav">
                <Button className="wear-big" onClick={() => setForgetting(null)}>{W(SAVED_COPY.cancel)}</Button>
                <Button className="wear-big" onClick={() => { onChange(forgetWatch(store, w.id)); setForgetting(null); setNote(null); }}>{W(SAVED_COPY.forgetYes)}</Button>
              </div>
            </div>
          ) : (
            <div className="wear-nav">
              <Button variant="primary" className="wear-big" disabled={busy !== null} onClick={() => void connect(w, w.address)}>{busy === w.id ? W(SAVED_COPY.trying) : W(SAVED_COPY.connect)}</Button>
              <Button className="wear-big" disabled={busy !== null} onClick={() => setForgetting(w.id)}>{W(SAVED_COPY.forget)}</Button>
            </div>
          )}
        </div>
      ))}
      <Button className="wear-link" disabled={busy !== null} onClick={() => onGuide()}>{W(SAVED_COPY.another)}</Button>
    </Card>
  );
}
