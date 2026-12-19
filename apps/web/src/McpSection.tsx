import { useEffect, useState } from "react";
import { api, isRemote } from "./api";
import { getLocale, t, he$ } from "./i18n";
import { toast } from "./library";
import { signInConnector } from "./chat/ConnectorSignInCard";
import { McpSignInCard } from "./chat/McpSignInCard";
import { asleepBadge, checkConnectorUrl, connectorId, signInLine, type SignInInfo } from "./chat/connector-sign-in";
import { unrealMcpGateText, type UnrealMcpGate } from "./unreal-mcp-view";
import { clipboardWrite } from "./clipboard";
import { startPolling } from "./poll";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

interface Tool { name: string; description?: string; annotations?: { readOnlyHint?: boolean; title?: string }; _meta?: { ui?: { resourceUri?: string } } }
interface Server {
  id: string; name: string; transport: "stdio" | "http"; command?: string; args?: string[]; url?: string;
  env?: Record<string, string>; headers?: Record<string, string>; enabled: boolean; preset?: string; disabledTools?: string[];
  signedIn: boolean; signIn?: SignInInfo; oauth?: { clientId: string; scope?: string }; hasClientSecret?: boolean;
  /** `asleep`: a packaged program offered from its last start, woken by the first call (core mcp.ts). */
  status: { state: "off" | "connecting" | "ready" | "needs-sign-in" | "error"; error?: string; tools: Tool[]; server?: string; needsScope?: string; asleep?: boolean; pinChanged?: { added: string[]; removed: string[]; approvedAt: number } };
}
interface Field { key: string; label: string; secret?: boolean; target: string; help?: string; prefix?: string }
interface Preset { id: string; name: string; he: string; en: string; transport: "stdio" | "http"; url?: string; command?: string; args?: string[]; fields?: Field[]; signIn?: boolean; needs?: string; link?: string }

const STATE_CLASS: Record<Server["status"]["state"], string> = { ready: "good", error: "bad", "needs-sign-in": "warn", connecting: "", off: "" };

/** The small "asleep" pill beside a packaged program's state (no badge when it runs). */
function asleep(status: Server["status"]) {
  const b = asleepBadge(status, getLocale() === "he");
  return b ? <span className="pill" title={b.hint} aria-label={b.hint}>💤 {b.text}</span> : null;
}

/**
 * A connector whose tool list changed since the user approved it (its SHA-256 pin, core mcp-pin.ts): its tools are
 * blocked until approved again here. Approving starts nothing new, but only the computer may do it.
 *
 * @param props - The server id, what changed, whether this is the phone, and what to do after approving.
 */
function PinChanged({ id, change, remote, onDone }: { id: string; change: { added: string[]; removed: string[] }; remote: boolean; onDone: () => unknown }) {
  const names = (xs: string[]) => xs.slice(0, 8).join(", ") + (xs.length > 8 ? "…" : "");
  return (
    <div className="stack small" role="alert">
      <p className="error">{L("רשימת הכלים של המחבר השתנתה מאז שאישרתם אותה, ולכן הכלים שלו חסומים.", "This connector's tool list changed since you approved it, so its tools are blocked.")}</p>
      {change.added.length > 0 && <span dir="ltr" className="mono">+ {names(change.added)}</span>}
      {change.removed.length > 0 && <span dir="ltr" className="mono">− {names(change.removed)}</span>}
      {!change.added.length && !change.removed.length && <span className="muted">{L("תיאור של כלי או הקלט שלו השתנה.", "A tool's description or input changed.")}</span>}
      {remote ? <span className="muted">{L("אפשר לאשר רק במחשב.", "Approve it on the computer.")}</span> : (
        <div className="row wrap">
          <button type="button" onClick={() => void api(`/api/mcp/servers/${encodeURIComponent(id)}/approve-tools`, { method: "POST" }).then(onDone, (e: Error) => toast(e.message))}>{L("בדקתי, לאשר את הכלים", "I checked: approve the tools")}</button>
        </div>
      )}
    </div>
  );
}

/**
 * Connections → MCP: tools from other apps (Notion, GitHub, Jira, Unity…)
 * that every chat and agent can use. One click for well-known services,
 * a form for any other server, or paste a Claude Desktop / Cursor config.
 */
export function McpSection() {
  const [servers, setServers] = useState<Server[]>([]);
  const [presets, setPresets] = useState<Preset[]>([]);
  const [adding, setAdding] = useState<Preset | "custom" | "import" | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [gh, setGh] = useState<{ configured: boolean; connected: boolean; login: string | null } | null>(null);
  const [ghDialog, setGhDialog] = useState(false);
  const [gate, setGate] = useState<UnrealMcpGate | null>(null);
  useEffect(() => void api<{ configured: boolean; connected: boolean; login: string | null }>("/api/github").then(setGh, () => undefined), []);
  // GE-7 version gate: which Unreal engines on this computer are 5.8+ (the engine's own MCP server).
  useEffect(() => void api<UnrealMcpGate>("/api/unreal/mcp-gate").then(setGate, () => undefined), []);
  const load = () => api<{ servers: Server[]; presets: Preset[] }>("/api/mcp").then((r) => { setServers(r.servers); setPresets(r.presets); }, () => undefined);
  /** Adds the official GitHub MCP server with the account signed in above (Settings › Connections › GitHub). */
  const addGitHub = async () => {
    const preset = presets.find((x) => x.id === "github");
    if (preset) await api("/api/mcp/servers", { method: "PUT", body: { id: "github", name: "GitHub", preset: "github", transport: "http", url: preset.url, headers: {}, enabled: true } }).catch((e: Error) => toast(e.message));
    setGh(await api("/api/github"));
    await load();
  };
  useEffect(() => {
    void load();
    const id = startPolling(load, 3000, { whenHidden: "pause", skipFirst: true });
    return id;
  }, []);

  const remote = isRemote();
  /** On the PC: the system browser. On the phone: the PC's browser, shown here to drive (the answer stays on the PC). */
  const signIn = (id: string) => signInConnector(id, remote);
  const save = async (s: Partial<Server> & { id: string }) => {
    const { status: _s, signedIn: _i, signIn: _si, hasClientSecret: _h, ...cfg } = s as Server;
    await api("/api/mcp/servers", { method: "PUT", body: cfg }).catch((e: Error) => toast(e.message));
    await load();
  };
  const unused = presets.filter((p) => !servers.some((s) => s.preset === p.id || s.id === p.id));

  return (
    <section className="card stack">
      <h2>{t("mcpTitle")}</h2>
      <p className="muted small">{t("mcpIntro")}</p>

      {servers.length > 0 && (
        <div className="mcp-list">
          {servers.map((s) => (
            <div key={s.id} className="mcp-row">
              <div className="row">
                <strong className="grow">{s.name}</strong>
                <span className={`pill ${STATE_CLASS[s.status.state]}`} title={s.status.error}>{t(`mcpState_${s.status.state.replace(/-/g, "_")}` as "mcpState_ready", { n: String(s.status.tools.length) })}</span>
                {asleep(s.status)}
              </div>
              <span className="mono muted small" dir="ltr">{s.transport === "http" ? s.url : [s.command, ...(s.args ?? [])].join(" ")}</span>
              {s.signIn && <span className="muted small mcp-signin-line" dir="auto">{signInLine(s.signIn, getLocale() === "he")}</span>}
              {s.transport === "http" && (s.status.state === "needs-sign-in" || s.status.needsScope !== undefined) && <McpSignInCard server={s} remote={remote} inRow onDone={() => void load()} />}
              {s.status.error && <p className="error small">{s.status.error}</p>}
              {s.status.pinChanged && <PinChanged id={s.id} change={s.status.pinChanged} remote={remote} onDone={load} />}
              {s.status.error && /needs (Node\.js|uv)/.test(s.status.error) && <InstallRuntime tool={/needs uv/.test(s.status.error) ? "uv" : "node"} onDone={load} />}
              <div className="row wrap">
                <label className="row small"><input type="checkbox" checked={s.enabled} onChange={(e) => void save({ ...s, enabled: e.target.checked })} />{t("mcpOn")}</label>
                {s.status.tools.length > 0 && <button type="button" className="link-btn" onClick={() => setOpen(open === s.id ? null : s.id)}>{open === s.id ? t("mcpHideTools") : t("mcpShowTools")}</button>}
                <span className="grow" />
                <button type="button" onClick={() => void api(`/api/mcp/servers/${s.id}/reconnect`, { method: "POST" }).then(load)}>{t("mcpReconnect")}</button>
                {s.signedIn && <button type="button" onClick={() => void api<{ tokens?: string }>(`/api/mcp/servers/${s.id}/sign-out`, { method: "POST" }).then((r) => { toast(r.tokens === "revoked" ? L("התנתקתם, והשירות ביטל את ההרשאה.", "Signed out, and the service cancelled the access.") : L("התנתקתם. השירות לא מציע ביטול מרחוק, אז ההרשאה נשכחה רק כאן.", "Signed out. The service has no remote revoke, so the access was only forgotten here.")); return load(); })}>{t("mcpSignOut")}</button>}
                <button type="button" onClick={() => void api(`/api/mcp/servers/${s.id}`, { method: "DELETE" }).then(load)}>{t("remove")}</button>
              </div>
              {open === s.id && (
                <ul className="mcp-tools">
                  {s.status.tools.map((tool) => {
                    const off = s.disabledTools?.includes(tool.name);
                    return (
                      <li key={tool.name}>
                        <label className="row">
                          <input type="checkbox" checked={!off} onChange={() => void save({ ...s, disabledTools: off ? (s.disabledTools ?? []).filter((x) => x !== tool.name) : [...(s.disabledTools ?? []), tool.name] })} />
                          <span className="mono">{tool.name}</span>
                          {tool.annotations?.readOnlyHint && <span className="pill">{t("mcpReadOnly")}</span>}
                          {tool._meta?.ui?.resourceUri && <span className="pill">{t("mcpHasView")}</span>}
                        </label>
                        {tool.description && <p className="muted small">{tool.description.slice(0, 200)}</p>}
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          ))}
        </div>
      )}

      {unused.length > 0 && (
        <div className="mcp-presets">
          {unused.map((p) => (
            <button key={p.id} type="button" className="mcp-preset" onClick={() => (p.id === "github" && gh?.connected ? void addGitHub() : p.id === "github" && gh?.configured ? setGhDialog(true) : setAdding(p))} title={getLocale() === "he" ? p.he : p.en}>
              <strong>{p.name}</strong>
              <span className="muted small">{getLocale() === "he" ? p.he : p.en}</span>
            </button>
          ))}
        </div>
      )}
      <div className="row">
        <button type="button" className="mcp-add-url" onClick={() => setAdding("custom")}>{L("הוסף מחבר לפי כתובת", "Add a connector by URL")}</button>
        <button type="button" onClick={() => setAdding("import")}>{t("mcpImport")}</button>
      </div>
      {gate && (() => {
        const txt = unrealMcpGateText(gate, getLocale() === "he");
        return (
          <div className="stack small" style={{ marginTop: 8 }}>
            <b>{txt.title}</b>
            <span className="muted">{txt.message}</span>
            {gate.engines.length > 0 && (
              <div className="row wrap">
                {gate.engines.map((e) => (
                  <span key={`${e.version}-${e.kind}`} className={"small" + (e.mcp ? "" : " muted")}>
                    {e.mcp ? "✅" : "▫️"} {e.version}
                    {e.kind === "source" ? L(" (מקור)", " (source)") : ""}
                  </span>
                ))}
              </div>
            )}
          </div>
        );
      })()}
      <FoundInOtherApps onAdded={load} />
      <GoogleApps />

      {ghDialog && (
        <GitHubDialog
          onClose={() => setGhDialog(false)}
          onDone={async () => {
            setGhDialog(false);
            await addGitHub();
          }}
        />
      )}
      {adding && (
        <AddDialog
          what={adding}
          onClose={() => setAdding(null)}
          onDone={async (id, signInNow) => {
            setAdding(null);
            await load();
            if (signInNow === true) void signIn(id);
            // Added by URL: connect once, and sign in right away when the connector asks for it (like Claude).
            if (signInNow === "if-asked") {
              const st = await api<{ state: string }>(`/api/mcp/servers/${encodeURIComponent(id)}/reconnect`, { method: "POST" }).catch(() => undefined);
              await load();
              if (st?.state === "needs-sign-in") void signIn(id);
            }
          }}
        />
      )}
    </section>
  );
}

function AddDialog({ what, onClose, onDone }: { what: Preset | "custom" | "import"; onClose: () => void; onDone: (id: string, signIn: boolean | "if-asked") => Promise<void> }) {
  const preset = typeof what === "object" ? what : undefined;
  const [vals, setVals] = useState<Record<string, string>>({});
  const [custom, setCustom] = useState({ id: "", name: "", transport: "http" as "http" | "stdio", url: "", command: "", args: "", token: "", clientId: "", clientSecret: "" });
  const [json, setJson] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const submit = async () => {
    setBusy(true);
    setError("");
    try {
      if (what === "import") {
        const { added } = await api<{ added: string[] }>("/api/mcp/import", { method: "POST", body: { json } });
        toast(t("mcpImported", { n: String(added.length) }));
        await onDone(added[0] ?? "", false);
        return;
      }
      let cfg: Record<string, unknown>;
      if (preset) {
        const env: Record<string, string> = {};
        const headers: Record<string, string> = {};
        const args = [...(preset.args ?? [])];
        for (const f of preset.fields ?? []) {
          const v = vals[f.key]?.trim() ?? "";
          if (!v) throw new Error(t("mcpFill", { field: f.label }));
          if (f.target === "arg") args.push(v);
          else if (f.target.startsWith("env:")) env[f.target.slice(4)] = v;
          else headers[f.target.slice(7)] = (f.prefix ?? "") + v;
        }
        cfg = { id: preset.id, name: preset.name, preset: preset.id, transport: preset.transport, enabled: true, ...(preset.transport === "http" ? { url: preset.url, headers } : { command: preset.command, args, env }) };
      } else {
        let url = "";
        if (custom.transport === "http") {
          const checked = checkConnectorUrl(custom.url);
          if ("error" in checked) throw new Error(checked.error === "insecure" ? L("הכתובת צריכה להיות https (http רק למחשב הזה).", "The address must be https (http only for this computer).") : L("זו לא כתובת תקינה.", "That is not a valid address."));
          url = checked.url;
        }
        const id = connectorId(custom.id || custom.name || (url ? new URL(url).hostname : ""));
        cfg = custom.transport === "http"
          ? { id, name: custom.name || id, transport: "http", url, headers: custom.token ? { Authorization: `Bearer ${custom.token}` } : {}, enabled: true, ...(custom.clientId.trim() ? { oauth: { clientId: custom.clientId.trim(), ...(custom.clientSecret ? { clientSecret: custom.clientSecret } : {}) } } : {}) }
          : { id, name: custom.name || id, transport: "stdio", command: custom.command, args: custom.args.match(/"[^"]*"|\S+/g)?.map((a) => a.replace(/^"|"$/g, "")) ?? [], env: {}, enabled: true };
      }
      await api("/api/mcp/servers", { method: "PUT", body: cfg });
      await onDone(String(cfg.id), preset ? !!preset.signIn : custom.transport === "http" && !custom.token ? "if-asked" : false);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="dialog-backdrop" role="presentation" onClick={onClose}>
      <form className="dialog card stack" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()} onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <strong>{preset ? t("mcpAddNamed", { name: preset.name }) : what === "import" ? t("mcpImport") : L("הוסף מחבר לפי כתובת", "Add a connector by URL")}</strong>
        {preset && <p className="muted small">{getLocale() === "he" ? preset.he : preset.en}</p>}
        {preset?.signIn && <p className="small">{t("mcpWillSignIn")}</p>}
        {preset?.needs && <p className="muted small">{t(preset.needs === "uv" ? "mcpNeedsUv" : "mcpNeedsNode")}</p>}
        {preset?.fields?.map((f) => (
          <label key={f.key} className="stack">
            <span>{f.label}{f.help && <> · <a href={f.help} target="_blank" rel="noreferrer">{t("mcpWhere")}</a></>}</span>
            <input dir="ltr" type={f.secret ? "password" : "text"} autoComplete="off" value={vals[f.key] ?? ""} onChange={(e) => setVals({ ...vals, [f.key]: e.target.value })} />
          </label>
        ))}
        {preset?.link && <a className="small" href={preset.link} target="_blank" rel="noreferrer">{t("mcpDocs")}</a>}
        {what === "custom" && (
          <>
            {isRemote() && <p className="muted small" dir="auto">{L("הבקשה נשלחת למחשב. ההתחברות תיפתח שם, בדפדפן של המחשב.", "The request goes to the PC. Signing in opens there, in the PC's browser.")}</p>}
            <div className="row">
              <label className="row small"><input type="radio" checked={custom.transport === "http"} onChange={() => setCustom({ ...custom, transport: "http" })} />{t("mcpOnline")}</label>
              {!isRemote() && <label className="row small"><input type="radio" checked={custom.transport === "stdio"} onChange={() => setCustom({ ...custom, transport: "stdio" })} />{t("mcpProgram")}</label>}
            </div>
            <label className="stack"><span>{t("name")}</span><input required value={custom.name} onChange={(e) => setCustom({ ...custom, name: e.target.value })} /></label>
            {custom.transport === "http" ? (
              <>
                <label className="stack"><span>{t("mcpUrl")}</span><input dir="ltr" required placeholder="https://…/mcp" value={custom.url} onChange={(e) => setCustom({ ...custom, url: e.target.value })} /></label>
                <p className="muted small" dir="auto">{L("אם השירות מבקש התחברות, KesherAI יפתח את דף ההתחברות שלו (OAuth) — בלי סיסמה ב-KesherAI.", "If the service asks you to sign in, KesherAI opens its sign-in page (OAuth) — no password in KesherAI.")}</p>
                <details className="stack">
                  <summary className="small">{L("הגדרות מתקדמות", "Advanced settings")}</summary>
                  <label className="stack"><span>{L("מזהה לקוח OAuth (לא חובה)", "OAuth Client ID (optional)")}</span><input dir="ltr" autoComplete="off" value={custom.clientId} onChange={(e) => setCustom({ ...custom, clientId: e.target.value })} /></label>
                  <label className="stack"><span>{L("סוד לקוח OAuth (לא חובה)", "OAuth Client Secret (optional)")}</span><input dir="ltr" type="password" autoComplete="off" value={custom.clientSecret} onChange={(e) => setCustom({ ...custom, clientSecret: e.target.value })} /></label>
                  <span className="muted small" dir="auto">{L("כתובת החזרה לרישום: http://127.0.0.1/callback (כל פורט).", "Redirect to register: http://127.0.0.1/callback (any port).")}</span>
                  <label className="stack"><span>{t("mcpToken")}</span><input dir="ltr" type="password" autoComplete="off" value={custom.token} onChange={(e) => setCustom({ ...custom, token: e.target.value })} /></label>
                </details>
              </>
            ) : (
              <>
                <label className="stack"><span>{t("mcpCommand")}</span><input dir="ltr" required placeholder="npx" value={custom.command} onChange={(e) => setCustom({ ...custom, command: e.target.value })} /></label>
                <label className="stack"><span>{t("mcpArgs")}</span><input dir="ltr" placeholder="-y @scope/server" value={custom.args} onChange={(e) => setCustom({ ...custom, args: e.target.value })} /></label>
              </>
            )}
          </>
        )}
        {what === "import" && (
          <label className="stack">
            <span className="muted small">{t("mcpImportHelp")}</span>
            <textarea dir="ltr" rows={8} className="mono" value={json} onChange={(e) => setJson(e.target.value)} placeholder={'{ "mcpServers": { … } }'} />
          </label>
        )}
        {error && <p className="error small">{error}</p>}
        <div className="row" style={{ justifyContent: "flex-end" }}>
          <button type="button" onClick={onClose}>{t("cancel")}</button>
          <button type="submit" className="primary" disabled={busy}>{preset?.signIn ? t("mcpAddAndSignIn") : t("add")}</button>
        </div>
      </form>
    </div>
  );
}

interface GoogleStatus { configured: boolean; connected: boolean; email: string | null; services: string[] }

/** Gmail and Google Calendar: connected with Google's own sign-in and consent page, like Drive. */
function GoogleApps() {
  const [g, setG] = useState<GoogleStatus | null>(null);
  const [waiting, setWaiting] = useState<string | null>(null);
  const load = () => api<GoogleStatus>("/api/google").then(setG, () => setG(null));
  useEffect(() => void load(), []);
  useEffect(() => {
    if (!waiting) return;
    const id = startPolling(() => void api<GoogleStatus>("/api/google").then((s) => { setG(s); if (s.services.includes(waiting)) setWaiting(null); }), 2000, { whenHidden: "pause", skipFirst: true });
    return id;
  }, [waiting]);
  if (!g) return null;
  const connect = async (service: string) => {
    try {
      const { url } = await api<{ url: string }>("/api/google/connect", { method: "POST", body: { services: [service] } });
      window.open(url, "_blank", "noopener");
      setWaiting(service);
    } catch (e) {
      toast((e as Error).message);
    }
  };
  const apps = [
    { id: "gmail", name: "Gmail", text: t("mcpGmail") },
    { id: "calendar", name: "Google Calendar", text: t("mcpCalendar") },
    { id: "drive", name: "Google Drive", text: t("mcpDrive") },
  ];
  return (
    <div className="mcp-presets">
      {apps.map((a) => {
        const on = g.services.includes(a.id);
        return (
          <div key={a.id} className="mcp-preset card-like">
            <strong>{a.name}{on && <span className="pill good" style={{ marginInlineStart: "var(--sp-2)" }}>{t("connected")}</span>}</strong>
            <span className="muted small">{a.text}</span>
            {on ? (
              <span className="muted small">{g.email}</span>
            ) : g.configured ? (
              <button type="button" className="primary" onClick={() => void connect(a.id)}>{waiting === a.id ? t("driveWaiting") : t("mcpGoogleConnect")}</button>
            ) : (
              <span className="muted small">{t("mcpGoogleNoClient")} <a href="#/settings/accounts">{t("settings")}</a></span>
            )}
          </div>
        );
      })}
    </div>
  );
}

/** "Connect with GitHub": shows the code to approve on github.com and waits for it. */
function GitHubDialog({ onClose, onDone }: { onClose: () => void; onDone: () => Promise<void> }) {
  const [code, setCode] = useState<{ userCode: string; verificationUri: string } | null>(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [clientId, setClientId] = useState("");
  useEffect(() => {
    let stop = false;
    setError("");
    setCode(null);
    void api<{ userCode: string; verificationUri: string }>("/api/github/connect", { method: "POST" }).then(
      (c) => {
        setCode(c);
        const tick = async () => {
          if (stop) return;
          const st = await api<{ connected: boolean; pending: { state: string; error?: string } | null }>("/api/github").catch(() => null);
          if (st?.connected && st.pending?.state === "done") return void onDone();
          if (st?.pending && st.pending.state !== "waiting") return setError(st.pending.state === "expired" ? t("ghExpired") : (st.pending.error ?? t("ghDenied")));
          setTimeout(() => void tick(), 2500);
        };
        void tick();
      },
      (e: Error) => setError(e.message),
    );
    return () => {
      stop = true;
    };
  }, [attempt]);
  const openGitHub = async () => {
    if (!code) return;
    await clipboardWrite(code.userCode).catch(() => undefined);
    window.open(code.verificationUri, "_blank", "noopener");
  };
  return (
    <div className="dialog-backdrop" role="presentation" onClick={() => { void api("/api/github/cancel", { method: "POST" }); onClose(); }}>
      <div className="dialog card stack" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
        <strong>{t("ghTitle")}</strong>
        <p className="muted small">{t("ghIntro")}</p>
        {code ? (
          <>
            <p className="gh-code" dir="ltr">{code.userCode}</p>
            <button type="button" className="primary" onClick={() => void openGitHub()}>{t("ghOpen")}</button>
            <p className="muted small">{t("ghWaiting")}</p>
          </>
        ) : !error ? (
          <p className="muted small">…</p>
        ) : null}
        {error && <p className="error small">{error}</p>}
        {error && (
          <form className="stack" onSubmit={(e) => { e.preventDefault(); void api("/api/github/client", { method: "PUT", body: { clientId } }).then(() => setAttempt((n) => n + 1)); }}>
            <label className="stack"><span className="small">{t("ghClientId")}</span><input dir="ltr" placeholder="Ov23li…" value={clientId} onChange={(e) => setClientId(e.target.value)} /></label>
            <button type="submit" className="primary" disabled={!clientId.trim()} style={{ alignSelf: "flex-start" }}>{t("ghRetry")}</button>
          </form>
        )}
        <div className="row" style={{ justifyContent: "flex-end" }}>
          <button type="button" onClick={() => { void api("/api/github/cancel", { method: "POST" }); onClose(); }}>{t("cancel")}</button>
        </div>
      </div>
    </div>
  );
}

/** Installs Node.js or uv into KesherAI's own folder (no admin rights), then the servers reconnect. */
function InstallRuntime({ tool, onDone }: { tool: "node" | "uv"; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const name = tool === "node" ? "Node.js" : "uv";
  useEffect(() => {
    if (!busy) return;
    const id = setInterval(() => void api<Record<string, { installed: boolean; busy: boolean; error?: string }>>("/api/runtimes").then((st) => {
      const r = st[tool];
      if (r?.error) { setBusy(false); setError(r.error); }
      else if (r?.installed && !r.busy) { setBusy(false); onDone(); }
    }), 2000);
    return () => clearInterval(id);
  }, [busy]);
  return (
    <div className="row small">
      <button type="button" className="primary" disabled={busy} onClick={() => { setError(""); setBusy(true); void api(`/api/runtimes/${tool}/install`, { method: "POST" }).catch((e: Error) => { setBusy(false); setError(e.message); }); }}>
        {busy ? t("rtInstalling", { name }) : t("rtInstall", { name })}
      </button>
      <span className="muted">{t("rtNote")}</span>
      {error && <span className="error">{error}</span>}
    </div>
  );
}

interface Found { app: string; name: string; transport: "stdio" | "http"; command?: string; args?: string[]; url?: string; envNames: string[]; headerNames: string[]; have: boolean }

/**
 * MCP servers other apps on this computer already set up (Claude Desktop,
 * Claude Code, Cursor, VS Code, Windsurf, Gemini CLI, Jan), to add in one
 * click: shown with their command, added turned off, keys copied only when
 * ticked. Computer only (the list is not offered to the phone).
 */
function FoundInOtherApps({ onAdded }: { onAdded: () => Promise<void> }) {
  const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);
  const [found, setFound] = useState<Found[]>([]);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [secrets, setSecrets] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void api<{ found: Found[] }>("/api/mcp/found").then((r) => setFound(r.found.filter((f) => !f.have)), () => setFound([]));
  }, []);
  if (!found.length) return null;
  const key = (f: Found) => `${f.app}\u0000${f.name}`;
  const anyKeys = found.some((f) => picked.has(key(f)) && (f.envNames.length || f.headerNames.length));
  const add = async () => {
    setBusy(true);
    try {
      const items = found.filter((f) => picked.has(key(f))).map((f) => ({ app: f.app, name: f.name, withSecrets: secrets }));
      const r = await api<{ added: string[] }>("/api/mcp/found/import", { method: "POST", body: { items } });
      toast(L(`נוספו ${r.added.length} שרתים, כבויים: הדליקו כל אחד אחרי שבדקתם את הפקודה שלו.`, `Added ${r.added.length} servers, turned off: turn each on after checking its command.`));
      setFound((fs) => fs.filter((f) => !picked.has(key(f))));
      setPicked(new Set());
      await onAdded();
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <details className="card mcp-found">
      <summary>{L(`נמצאו ${found.length} שרתי MCP באפליקציות אחרות במחשב`, `${found.length} MCP servers found in other apps on this computer`)}</summary>
      <p className="muted small">{L("הקבצים שלהן רק נקראים. השרתים נוספים כבויים, כי קובץ הגדרות יכול להפעיל כל תוכנה: בדקו את הפקודה והדליקו.", "Their files are only read. Servers are added turned off, since a config file can start any program: check the command, then turn it on.")}</p>
      <ul className="list">
        {found.map((f) => (
          <li key={key(f)}>
            <label className="row mcp-found-item">
              <input type="checkbox" checked={picked.has(key(f))} onChange={(e) => setPicked((p) => { const n = new Set(p); if (e.target.checked) n.add(key(f)); else n.delete(key(f)); return n; })} />
              <span className="grow">
                <strong>{f.name}</strong> <span className="pill">{f.app}</span>
                <code className="small mcp-found-cmd" dir="ltr">{f.url ?? [f.command, ...(f.args ?? [])].join(" ")}</code>
                {(f.envNames.length > 0 || f.headerNames.length > 0) && <span className="muted small" dir="ltr">{L("מפתחות: ", "Keys: ")}{[...f.envNames, ...f.headerNames].join(", ")}</span>}
              </span>
            </label>
          </li>
        ))}
      </ul>
      {anyKeys && (
        <label className="row small">
          <input type="checkbox" checked={secrets} onChange={(e) => setSecrets(e.target.checked)} />
          {L("להעתיק גם את ערכי המפתחות (בלי זה תמלאו אותם כאן)", "Copy the keys' values too (otherwise you fill them in here)")}
        </label>
      )}
      <div className="row"><button type="button" className="primary" disabled={!picked.size || busy} onClick={() => void add()}>{L(`הוסף ${picked.size || ""}`, `Add ${picked.size || ""}`)}</button></div>
    </details>
  );
}
