/**
 * The Android app's own updates (the phone app, not the computer's KesherAI): the card on the Updates page and in the
 * phone settings, and the banner every page shows when a new phone app is out. Kept apart from UpdatesPage.tsx so the
 * banner (in the app shell, on the first paint) does not pull the whole Updates page into the first bundle.
 */
import { useEffect, useState } from "react";
import { getLocale, t } from "../i18n";
import { Button } from "../ui/Button";
import { Card } from "../ui/Look";

type PhoneUpdater = {
  check(o: { url: string }): Promise<{ available: boolean; currentName: string; latestName: string; apkUrl?: string; changes?: Array<{ subject: string; he?: string }> }>;
  install(o: { url: string; open?: boolean }): Promise<unknown>;
  addListener(event: "progress", cb: (p: { percent: number }) => void): Promise<{ remove: () => void }>;
};
const PHONE_VERSION_URL = "https://github.com/Deadchu-R/KesherAI/releases/download/android-latest/android-version.json";

/** Inside the Android app: the phone app's own updates, without leaving the computer's page. */
export function PhoneAppUpdates() {
  const up = (window as unknown as { Capacitor?: { Plugins?: { KesherUpdater?: PhoneUpdater } } }).Capacitor?.Plugins?.KesherUpdater;
  const [info, setInfo] = useState<Awaited<ReturnType<PhoneUpdater["check"]>> | null>(null);
  const [state, setState] = useState("");
  const [pct, setPct] = useState(-1);
  useEffect(() => {
    if (up) void up.check({ url: PHONE_VERSION_URL }).then(setInfo, () => undefined);
  }, []);
  if (!up) return null;
  const check = async () => {
    setState(t("checking"));
    try {
      setInfo(await up.check({ url: PHONE_VERSION_URL }));
      setState("");
    } catch (e) {
      setState((e as Error).message);
    }
  };
  const install = async () => {
    if (!info?.apkUrl) return;
    setPct(0);
    const sub = await up.addListener("progress", (p) => setPct(p.percent));
    try {
      await up.install({ url: info.apkUrl, open: true });
      setState(t("phoneUpdateInstalling"));
    } catch (e) {
      const m = (e as Error).message;
      setState(m === "needs-permission" ? t("phoneUpdatePermission") : m);
    } finally {
      sub.remove();
      setPct(-1);
    }
  };
  return (
    <Card as="section" variant="card" className="stack">
      <h2>{t("phoneAppUpdates")}</h2>
      <p className="mono">{info ? `v${info.currentName}` : ""}</p>
      <div className="row">
        <Button type="button" onClick={() => void check()} disabled={pct >= 0}>{t("checkUpdates")}</Button>
        {info?.available && <Button variant="primary" type="button" disabled={pct >= 0} onClick={() => void install()}>{pct >= 0 ? `${pct}%` : t("installUpdate")}</Button>}
      </div>
      {info && !info.available && <p className="pill good" style={{ alignSelf: "flex-start" }}>{t("upToDate")}</p>}
      {info?.available && <p>{t("phoneUpdateAvailable", { v: info.latestName })}</p>}
      {pct >= 0 && <div className="bar"><div style={{ width: `${pct}%` }} /></div>}
      {state && <p className="muted">{state}</p>}
    </Card>
  );
}

/**
 * Inside the Android app, on any page of the computer's interface: a line
 * saying a new phone app is out, which updates it right there (the
 * connection to the computer stays; Android asks to confirm the install).
 */
export function PhoneUpdateBanner() {
  const up = (window as unknown as { Capacitor?: { Plugins?: { KesherUpdater?: PhoneUpdater } } }).Capacitor?.Plugins?.KesherUpdater;
  const [info, setInfo] = useState<Awaited<ReturnType<PhoneUpdater["check"]>> | null>(null);
  const [pct, setPct] = useState(-1);
  const [msg, setMsg] = useState("");
  const [hidden, setHidden] = useState(() => {
    try {
      return sessionStorage.getItem("kesher-phone-update-later") === "1";
    } catch {
      return false;
    }
  });
  useEffect(() => {
    if (up && !hidden) void up.check({ url: PHONE_VERSION_URL }).then(setInfo, () => undefined);
  }, []);
  if (!up || hidden || !info?.available) return null;
  const he = getLocale() === "he";
  const install = async () => {
    if (!info.apkUrl) return;
    setPct(0);
    setMsg("");
    const sub = await up.addListener("progress", (p) => setPct(p.percent));
    try {
      await up.install({ url: info.apkUrl, open: true });
      setMsg(t("phoneUpdateInstalling"));
    } catch (e) {
      const m = (e as Error).message;
      setMsg(m === "needs-permission" ? t("phoneUpdatePermission") : m);
    } finally {
      sub.remove();
      setPct(-1);
    }
  };
  return (
    <div className="phone-update row">
      <span className="grow">📱 {he ? `גרסה חדשה לאפליקציה בטלפון: ${info.latestName}` : `A new phone app: ${info.latestName}`}{msg ? ` · ${msg}` : ""}</span>
      {pct >= 0 ? (
        <span className="phone-update-pct"><span className="bar"><span style={{ width: `${Math.max(0, pct)}%` }} /></span> {Math.max(0, pct)}%</span>
      ) : (
        <>
          <Button variant="primary" type="button" onClick={() => void install()}>{he ? "עדכן עכשיו" : "Update now"}</Button>
          <Button type="button" onClick={() => { setHidden(true); try { sessionStorage.setItem("kesher-phone-update-later", "1"); } catch { /* fine */ } }}>{he ? "אחר כך" : "Later"}</Button>
        </>
      )}
    </div>
  );
}
