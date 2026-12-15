import { useCallback, useEffect, useRef, useState } from "react";
import { getLocale, he$ } from "../i18n";
import { STEP_COPY, WEAR_STEPS, cleanAddress, cleanCode, diagnosticsText, typingAddress, installStatusLine, isLocalAddress, pick, problemText, versionLine, versionRows, type WearState } from "./wear-install";
import { copyText } from "../clipboard";
import { ACTION_COPY, DEBUG_OFF_REMINDER, actionSends, diagnose, installAction, type RecoveryAction } from "./wear-diagnose";
import { SavedWatches } from "./SavedWatches";
import { loadWatches, rememberWatch, type SavedWatch } from "./wear-saved";
import "./wear-install.css";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** The phone app's native side (apps/android/plugins/notify/.../wearinstall/WearInstallPlugin.java). */
interface WearInstallPlugin {
  state(): Promise<WearState>;
  check(): Promise<WearState>;
  next(): Promise<WearState>;
  back(): Promise<WearState>;
  retry(): Promise<WearState>;
  restart(): Promise<WearState>;
  skipPairing(): Promise<WearState>;
  discover(o: { on: boolean }): Promise<WearState>;
  pair(o: { code: string; address?: string }): Promise<WearState>;
  install(o: { address?: string }): Promise<WearState>;
  /** Capacitor answers with a promise or, on the legacy plugin proxy, with the handle itself. */
  addListener(e: "state", f: (s: WearState) => void): Promise<{ remove: () => void }> | { remove: () => void };
}

const plugin = (): WearInstallPlugin | undefined =>
  (window as unknown as { Capacitor?: { Plugins?: { KesherWearInstall?: WearInstallPlugin } } }).Capacitor?.Plugins?.KesherWearInstall;

/**
 * Settings → Watch: installs (and later updates) the KesherAI Wear OS app from the phone, with no computer.
 * One step per screen: the step strip on top highlights where the user is; each step has what to do, plain warnings,
 * a "done" check where the phone can see it, and Back / Try again. On the computer (or an old phone build) it says
 * where to find it instead.
 */
export function WearInstallSection() {
  const he = getLocale() === "he";
  const p = plugin();
  const [s, setS] = useState<WearState | null>(null);
  const [code, setCode] = useState("");
  const [pairAt, setPairAt] = useState("");
  const [connectAt, setConnectAt] = useState("");
  const [showDetail, setShowDetail] = useState(false);
  const [copied, setCopied] = useState(false);
  // Watches installed on before (phone-private storage); with any, the screen opens on them and the guide is one tap away.
  const [watches, setWatches] = useState<SavedWatch[]>(() => (p ? loadWatches(window.localStorage) : []));
  const [guide, setGuide] = useState(false);
  const usedAt = useRef("");
  const codeBox = useRef<HTMLInputElement>(null);

  const run = useCallback((f: () => Promise<WearState>) => {
    void f().then(setS, () => undefined);
  }, []);

  useEffect(() => {
    if (!p) return;
    let remove: (() => void) | undefined;
    void Promise.resolve(p.addListener("state", (next) => setS((old) => (old && old.revision > next.revision ? old : next))))
      .then((h) => { remove = h?.remove?.bind(h); }, () => undefined);
    run(() => p.check());
    // Look for the watch's wireless debugging on the Wi-Fi while this screen is open.
    void p.discover({ on: true }).catch(() => undefined);
    return () => {
      remove?.();
      void p.discover({ on: false }).catch(() => undefined);
    };
  }, [p, run]);

  // Fill the address fields when the phone finds the watch (the user can still edit them).
  useEffect(() => { if (s?.pairAddress && !pairAt) setPairAt(s.pairAddress); }, [s?.pairAddress, pairAt]);
  useEffect(() => { if (s?.connectAddress && !connectAt) setConnectAt(s.connectAddress); }, [s?.connectAddress, connectAt]);

  // Remember the watch once a guided install succeeded (only then), with the address that worked.
  useEffect(() => {
    if (s?.installed && s.status === "DONE" && usedAt.current) {
      setWatches(rememberWatch(window.localStorage, { name: s.watchName, address: usedAt.current, now: Date.now() }));
      usedAt.current = "";
    }
  }, [s?.installed, s?.status, s?.watchName]);

  if (!p) {
    return (
      <div className="card wear-install">
        <h3>{L("התקנה בשעון", "Install on watch")}</h3>
        <p className="muted" dir="auto">
          {L("את אפליקציית השעון מתקינים מאפליקציית KesherAI בטלפון אנדרואיד: הגדרות > שעון. בלי מחשב ובלי חנות.",
            "The watch app is installed from the KesherAI app on an Android phone: Settings > Watch. No computer and no store needed.")}
        </p>
        <p className="muted small" dir="auto">{L("שעונים: Wear OS 3 ומעלה. הדרך הישנה מהמחשב (adb) עדיין ב-docs/WEAR_INSTALL.md.", "Watches: Wear OS 3 or newer. The older way from a computer (adb) is still in docs/WEAR_INSTALL.md.")}</p>
      </div>
    );
  }
  if (!s) return <div className="card wear-install"><p className="muted">{L("טוען…", "Loading…")}</p></div>;

  if (watches.length > 0 && !guide) {
    return (
      <SavedWatches p={p} s={s} watches={watches} store={window.localStorage} onChange={setWatches}
        onGuide={(address) => { if (address) setConnectAt(address); setGuide(true); }} />
    );
  }

  /** Runs one recovery button: clears the error, then does what the diagnosis asked for. */
  const recover = (a: RecoveryAction) => {
    if (a === "newCode") { setCode(""); codeBox.current?.focus(); }
    if (a === "fixAddress") { if (s.step === "PAIR") setPairAt(""); else setConnectAt(""); }
    if (a === "restart") setCode("");
    run(async () => {
      let st = await p.retry();
      if (a === "checkNetwork") st = await p.check();
      if (a === "restart") st = await p.restart();
      for (let i = 0; a === "pairAgain" && i < 3 && st.step !== "PAIR" && st.canBack; i++) st = await p.back();
      return st;
    });
  };

  const copy = STEP_COPY[s.step];
  const action = installAction(s);
  const why = diagnose(s, he);
  const startInstall = () => { usedAt.current = cleanAddress(connectAt); run(() => p.install({ address: cleanAddress(connectAt) })); };
  const index = WEAR_STEPS.indexOf(s.step);
  const working = s.status === "WORKING";
  const done = s.status === "DONE";

  return (
    <div className="card wear-install" dir={he ? "rtl" : "ltr"}>
      <h3>{L("התקנה בשעון", "Install on watch")}</h3>
      {watches.length > 0 && <button className="wear-link" onClick={() => setGuide(false)}>{L("חזרה לשעונים שלי", "Back to my watches")}</button>}
      {!s.phoneSupported && <p className="wear-problem" role="alert">{problemText("OLD_PHONE", he)}</p>}

      <ol className="wear-steps" aria-label={L("שלבים", "Steps")}>
        {WEAR_STEPS.map((step, i) => (
          <li key={step} className={i === index ? "current" : i < index ? "past" : ""} aria-current={i === index ? "step" : undefined}
            title={pick(STEP_COPY[step].title, he)}>
            {i < index ? "✓" : i + 1}
          </li>
        ))}
      </ol>
      <p className="muted small">{L(`שלב ${index + 1} מתוך ${WEAR_STEPS.length}`, `Step ${index + 1} of ${WEAR_STEPS.length}`)}</p>
      <h4 className="wear-title" dir="auto">{pick(copy.title, he)}</h4>

      <ol className="wear-how" dir="auto">
        {copy.how.map((w, i) => <li key={i}>{pick(w, he)}</li>)}
      </ol>

      {s.step === "WATCH" && (
        <p className={`wear-check ${s.watchName ? "ok" : ""}`} dir="auto">
          {s.watchName
            ? L(`נמצא: ${s.watchName}`, `Found: ${s.watchName}`) + (s.watchAppFound ? L(" (KesherAI כבר בשעון; אפשר לעדכן)", " (KesherAI is already on it; you can update)") : "")
            : s.watchChecked ? L("לא נמצא שעון מצומד. אפשר להמשיך אם השעון הוא Wear OS 3 ומעלה.", "No paired watch found. You can go on if the watch runs Wear OS 3 or newer.") : L("מחפש…", "Looking…")}
        </p>
      )}
      {s.step === "NETWORK" && (
        <p className={`wear-check ${s.phoneOnWifi ? "ok" : ""}`} dir="auto">
          {s.phoneOnWifi ? L("הטלפון מחובר ל-Wi-Fi.", "This phone is on Wi-Fi.") : L("הטלפון לא מחובר ל-Wi-Fi.", "This phone is not on Wi-Fi.")}
        </p>
      )}
      {(s.step === "NETWORK" || s.step === "WIRELESS") && s.networkHint && s.networkHint !== "OK" && s.networkHint !== "NO_WIFI" && s.networkHintText && (
        <p className="wear-check" dir="auto">{L(s.networkHintText.he, s.networkHintText.en)}</p>
      )}
      {s.step === "WIRELESS" && (
        <p className={`wear-check ${s.connectAddress ? "ok" : ""}`} dir="auto">
          {s.connectAddress ? L(`השעון נמצא ברשת: ${s.connectAddress}`, `Found the watch on the Wi-Fi: ${s.connectAddress}`) : L("מחפש את השעון ברשת… (אפשר להמשיך גם בלי)", "Looking for the watch on the Wi-Fi… (you can go on without it)")}
        </p>
      )}

      {s.step === "PAIR" && (
        <div className="wear-form">
          <label dir="auto">{L("קוד הצימוד (6 ספרות)", "Pairing code (6 digits)")}
            <input ref={codeBox} className="wear-code" inputMode="numeric" autoComplete="one-time-code" maxLength={8} value={code}
              onChange={(e) => setCode(cleanCode(e.target.value))} placeholder="123456" disabled={working} />
          </label>
          <label dir="auto">{L("כתובת הצימוד (IP:פורט)", "Pairing address (IP:port)")}
            <input dir="ltr" inputMode="text" autoCapitalize="off" autoCorrect="off" spellCheck={false} value={pairAt} onChange={(e) => setPairAt(typingAddress(e.target.value))} placeholder="192.168.1.50:37123" disabled={working} />
          </label>
          {pairAt && !isLocalAddress(pairAt) && <p className="wear-problem small" dir="auto">{L("זו לא נראית כתובת ברשת הביתית (למשל 192.168.1.50:37123).", "That does not look like a home-network address (like 192.168.1.50:37123).")}</p>}
          <button className="primary wear-big" disabled={working || code.length !== 6 || !isLocalAddress(pairAt)}
            onClick={() => run(() => p.pair({ code, address: cleanAddress(pairAt) }))}>
            {working ? L("מצמד…", "Pairing…") : L("צימוד", "Pair")}
          </button>
          <button className="wear-link" disabled={working} onClick={() => run(() => p.skipPairing())}>
            {L("כבר צימדתי בעבר / בשעון שלי יש רק \"Debug over Wi-Fi\"", "Already paired before / my watch only has \"Debug over Wi-Fi\"")}
          </button>
        </div>
      )}

      {s.step === "INSTALL" && (
        <div className="wear-form">
          <p className={action === "upToDate" ? "wear-check ok" : "muted"} dir="auto">
            {action === "upToDate" ? `${pick(ACTION_COPY.upToDate, he)}: ` : ""}{versionLine(s, he)}
          </p>
          <VersionTable s={s} he={he} />
          <label dir="auto">{L("כתובת השעון (IP:פורט)", "Watch address (IP:port)")}
            <input dir="ltr" inputMode="text" autoCapitalize="off" autoCorrect="off" spellCheck={false} value={connectAt} onChange={(e) => setConnectAt(typingAddress(e.target.value))} placeholder="192.168.1.50:41235" disabled={working} />
          </label>
          {working && (
            <div className="wear-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={s.percent}>
              <span style={{ width: `${s.percent}%` }} />
            </div>
          )}
          {working && <p className="muted small" dir="auto" aria-live="polite">{installStatusLine(s, he)}</p>}
          {s.askOnWatch && <p className="wear-check ask" role="alert" dir="auto">{L("בשעון: להקיש \"Allow\" (ולסמן \"Always allow\").", "On the watch: tap \"Allow\" (and tick \"Always allow\").")}</p>}
          {done && <p className="wear-check ok" dir="auto">{installStatusLine({ ...s, installed: true }, he)}</p>}
          {!done && (actionSends(action) || working) && (
            <button className="primary wear-big" disabled={working || !isLocalAddress(connectAt)} onClick={startInstall}>
              {working ? L("מתקין…", "Installing…") : pick(ACTION_COPY[action], he)}
            </button>
          )}
          {!done && !working && action === "upToDate" && (
            <>
              <button className="primary wear-big" disabled>{pick(ACTION_COPY.upToDate, he)}</button>
              <button className="wear-link" disabled={!isLocalAddress(connectAt)} onClick={startInstall}>{L("להתקין שוב בכל זאת", "Install again anyway")}</button>
            </>
          )}
        </div>
      )}

      {why && (
        <div className="wear-problem" role="alert" dir="auto">
          <p>{why.cause}</p>
          {why.hint && <p className="small">{why.hint}</p>}
          {why.recovery.length > 0 && (
            <div className="wear-nav">
              {why.recovery.map((r, i) => (
                <button key={r.action} className={i === 0 ? "primary wear-big" : "wear-big"} onClick={() => recover(r.action)}>{pick(r.label, he)}</button>
              ))}
            </div>
          )}
          {s.detail && (
            <button className="wear-link" onClick={() => setShowDetail(!showDetail)}>{showDetail ? L("להסתיר פרטים", "Hide details") : L("פרטים", "Details")}</button>
          )}
          {showDetail && s.detail && <pre className="wear-detail" dir="ltr">{s.detail}</pre>}
          <button className="wear-link" onClick={() => { void copyText(diagnosticsText(s)).then((ok) => setCopied(ok), () => undefined); }}>
            {copied ? L("הועתק", "Copied") : L("להעתיק אבחון (בלי כתובות)", "Copy diagnostics (no addresses)")}
          </button>
        </div>
      )}

      {s.step === "FINISH" && <VersionTable s={s} he={he} />}
      {s.step === "FINISH" && (
        <div className="wear-check ask wear-reminder" role="status" dir="auto">
          <p>{pick(DEBUG_OFF_REMINDER.title, he)}</p>
          <ol className="wear-how">{DEBUG_OFF_REMINDER.steps.map((w, i) => <li key={i}>{pick(w, he)}</li>)}</ol>
          <p className="small">{pick(DEBUG_OFF_REMINDER.why, he)}</p>
        </div>
      )}

      {copy.warn.length > 0 && (
        <ul className="wear-warn" dir="auto">
          {copy.warn.map((w, i) => <li key={i}>⚠ {pick(w, he)}</li>)}
        </ul>
      )}

      <div className="wear-nav">
        <button className="wear-big" disabled={!s.canBack} onClick={() => run(() => p.back())}>{L("חזרה", "Back")}</button>
        {(s.step === "WATCH" || s.step === "NETWORK") && !working && (
          <button className="wear-big" onClick={() => run(() => p.check())}>{L("לבדוק שוב", "Check again")}</button>
        )}
        {s.step === "FINISH"
          ? <button className="primary wear-big" onClick={() => { setCode(""); run(() => p.restart()); }}>{L("להתקין שוב / לעדכן", "Install again / update")}</button>
          : <button className="primary wear-big" disabled={!s.canNext} onClick={() => run(() => p.next())}>
              {s.step === "DEVELOPER" || s.step === "WIRELESS" ? L("עשיתי, הבא", "Done, next") : L("הבא", "Next")}
            </button>}
      </div>
    </div>
  );
}

/** The bundled-vs-watch version comparison (and the version checked after an install). */
function VersionTable({ s, he }: { s: WearState; he: boolean }) {
  return (
    <dl className="wear-versions" dir="auto" aria-label={L("גרסאות", "Versions")}>
      {versionRows(s, he).map((r) => (
        <div key={r.label}><dt>{r.label}</dt><dd dir="ltr">{r.value}</dd></div>
      ))}
    </dl>
  );
}
