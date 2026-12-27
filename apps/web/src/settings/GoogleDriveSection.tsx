import { useEffect, useState } from "react";
import { api } from "../api";
import { getLocale, he$, t } from "../i18n";
import { LoadState } from "../ui/LoadState";
import { Button } from "../ui/Button.js";
import { Card } from "../ui/Look";
import { Select } from "../ui/Select";

interface GoogleStatus { configured: boolean; connected: boolean; email: string | null; lastSync: string | null; lastError: string | null; customClient: boolean; folder?: { id: string; name: string } | null }

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** Which Drive folder saved files and design batches go to: one KesherAI can add files to, or a new one. */
function DriveFolderPick({ current, onChange }: { current: { id: string; name: string } | null; onChange: () => void }) {
  const [folders, setFolders] = useState<Array<{ id: string; name: string }>>([]);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const load = () => void api<{ folders: Array<{ id: string; name: string }> }>("/api/google/folders").then((r) => { setFolders(r.folders); setError(""); }).catch((e: Error) => setError(e.message));
  useEffect(load, []);
  const choose = (body: { id?: string; name?: string }) => {
    setBusy(true);
    setError("");
    void api("/api/google/folder", { method: "PUT", body })
      .then(() => { setName(""); load(); onChange(); })
      .catch((e: Error) => setError(e.message))
      .finally(() => setBusy(false));
  };
  const listed = current && !folders.some((f) => f.id === current.id) ? [current, ...folders] : folders;
  return (
    <div className="stack">
      <label>
        {L("תיקייה לקבצים ששומרים ולסבבי עיצוב", "Folder for saved files and design batches")}
        <Select className="ksel-field" value={current?.id ?? ""} disabled={busy} onChange={(e) => choose(e.target.value ? { id: e.target.value } : {})}>
          <option value="">{L("ברירת המחדל של KesherAI", "KesherAI's default")}</option>
          {listed.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
        </Select>
      </label>
      <form className="row" style={{ flexWrap: "wrap" }} onSubmit={(e) => { e.preventDefault(); choose({ name }); }}>
        <input dir="auto" value={name} maxLength={100} placeholder="KesherAI" aria-label={L("שם לתיקייה חדשה", "New folder name")} onChange={(e) => setName(e.target.value)} />
        <Button type="submit" disabled={busy || !name.trim()}>{L("צור ובחר", "Create and use")}</Button>
      </form>
      <p className="muted small">{L("מוצגות רק תיקיות ש-KesherAI יצר. הסנכרון נשאר בתיקייה KesherAI.", "Only folders KesherAI made are listed. Sync stays in the KesherAI folder.")}</p>
      {error && <p className="error">{error}</p>}
    </div>
  );
}

/** "Connect Google Drive": the folder the chats are mirrored to, with the app’s OAuth or your own client. */
export function GoogleDriveSection() {
  const [g, setG] = useState<GoogleStatus | null>(null);
  const [failed, setFailed] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [client, setClient] = useState({ clientId: "", clientSecret: "" });
  const [msg, setMsg] = useState("");
  const [error, setError] = useState("");
  const load = () => void api<GoogleStatus>("/api/google").then((s) => { setG(s); setFailed(false); }).catch(() => setFailed(true));
  useEffect(load, []);
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => {
      void api<GoogleStatus>("/api/google").then((s) => {
        setG(s);
        if (s.connected) setWaiting(false);
      });
    }, 2000);
    return () => clearInterval(timer);
  }, [waiting]);
  if (!g) return <Card as="section" variant="card" className="stack"><h2>Google Drive</h2><LoadState failed={failed} what="Google Drive" onRetry={load} /></Card>;

  const connect = async () => {
    setError("");
    try {
      const { url } = await api<{ url: string }>("/api/google/connect", { method: "POST" });
      window.open(url, "_blank", "noopener");
      setWaiting(true);
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const syncNow = async () => {
    setError("");
    setMsg("");
    try {
      const r = await api<{ downloaded: number; uploaded: number }>("/api/google/sync", { method: "POST" });
      setMsg(t("driveSynced", { down: r.downloaded, up: r.uploaded }));
      load();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  return (
    <Card as="section" variant="card" className="stack">
      <h2>Google Drive</h2>
      <p className="muted">{t("driveHint")}</p>
      {g.connected ? (
        <>
          <p>{t("driveConnected", { email: g.email ?? "" })}{g.lastSync ? ` · ${t("driveLastSync", { time: new Date(g.lastSync).toLocaleString() })}` : ""}</p>
          {g.lastError && <p className="error">{g.lastError}</p>}
          <DriveFolderPick current={g.folder ?? null} onChange={load} />
          <div className="row">
            <Button variant="primary" type="button" onClick={() => void syncNow()}>{t("driveSyncNow")}</Button>
            <Button type="button" onClick={() => void api("/api/google/disconnect", { method: "POST" }).then(load)}>{t("driveDisconnect")}</Button>
          </div>
        </>
      ) : g.configured ? (
        <div className="row">
          <Button variant="primary" type="button" onClick={() => void connect()}>{t("driveConnect")}</Button>
          {waiting && <span className="muted">{t("driveWaiting")}</span>}
        </div>
      ) : (
        <form className="stack" onSubmit={(e) => { e.preventDefault(); setError(""); void api("/api/google/client", { method: "PUT", body: client }).then(load).catch((err: Error) => setError(err.message)); }}>
          <p>{t("driveNeedsClient")} <a href="https://github.com/Deadchu-R/KesherAI/blob/main/docs/GOOGLE_DRIVE.md" target="_blank" rel="noreferrer">docs/GOOGLE_DRIVE.md</a></p>
          <label>Client ID<input dir="ltr" value={client.clientId} onChange={(e) => setClient({ ...client, clientId: e.target.value })} /></label>
          <label>Client secret<input dir="ltr" type="password" value={client.clientSecret} onChange={(e) => setClient({ ...client, clientSecret: e.target.value })} /></label>
          <button type="submit" className="primary" disabled={!client.clientId} style={{ alignSelf: "flex-start" }}>{t("save")}</button>
        </form>
      )}
      {msg && <p className="pill good" style={{ alignSelf: "flex-start" }}>{msg}</p>}
      {error && <p className="error">{error}</p>}
    </Card>
  );
}
