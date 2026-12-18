import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { api, isRemote, withToken } from "./api";
import { getLocale, he$ } from "./i18n";
import { toast } from "./library";
import { NetworkSwitch, SandboxBadge, SandboxSetting, SignatureBadge } from "./PluginSandbox";
import type { AutoUpdateState } from "./plugin-updates-view";
import type { PluginSandboxInfo } from "./plugin-sandbox-view";
import type { ExtSignature } from "./mcpb-signature-view";
import { marketAddsLine, type MarketAdd } from "./market-adds-view";

/** The updates row lives in the surface's own chunk, so the chat bundle does not carry it. */
const CompatBody = lazy(() => import("./ConnectorCompat").then((m) => ({ default: m.CompatBody })));
const UpdatesSetting = lazy(() => import("./PluginUpdates").then((m) => ({ default: m.UpdatesSetting })));

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** One setting of an extension, as the server describes it (a secret one never has a value). */
export interface ExtField {
  key: string;
  type: "string" | "number" | "boolean" | "directory" | "file";
  title: string;
  description?: string;
  required: boolean;
  sensitive: boolean;
  multiple: boolean;
  value?: string | number | boolean | string[];
  has: boolean;
}

/** An installed Claude Desktop extension. */
export interface Ext {
  id: string;
  displayName: string;
  version: string;
  description: string;
  author?: string;
  type: string;
  runtimes: Record<string, string>;
  tools: Array<{ name: string; description: string }>;
  fields: ExtField[];
  ready: boolean;
  /** What starts on the PC (shown on the approval card). */
  runs: { command: string; args: string[] };
  /** The approval is for this exact bundle. */
  runHash: string;
  approved: boolean;
  /** Its server in the OS sandbox or not, and whether the network is open to it (older servers may not send it). */
  sandbox?: PluginSandboxInfo;
  /** The publisher signature of the file it came from; missing for a folder import or an older install. */
  signature?: ExtSignature;
}

/** The pre-install permission audit of a `.mcpb` file (`POST /api/extensions/audit`): nothing is installed yet. */
export interface ExtAudit {
  id: string;
  displayName: string;
  version: string;
  description: string;
  author?: string;
  type: string;
  tools: Array<{ name: string; description: string }>;
  /** The settings it will ask for (no values). */
  fields: Array<Omit<ExtField, "value" | "has">>;
  runs: { command: string; args: string[] };
  files: number;
  size: number;
  sandbox: PluginSandboxInfo;
  signature?: ExtSignature;
  /** The installed version this file replaces. */
  replaces?: string;
}

/** An installed Claude Code plugin. */
export interface Plug {
  name: string;
  version?: string;
  description?: string;
  author?: string;
  enabled: boolean;
  source: { kind: "folder" | "git" | "marketplace"; where: string; marketplace?: string };
  commit?: string;
  pinned: boolean;
  adds: {
    skills: Array<{ name: string; description: string }>;
    commands: Array<{ command: string; title: string; hint?: string }>;
    agents: Array<{ name: string; description: string }>;
    mcp: Array<{ name: string; transport: string; target: string }>;
    /** `type: "prompt"`: `command` is a question for the local model, not a program. */
    hooks: Array<{ event: string; matcher?: string; command: string; type?: "prompt"; timeoutMs: number; used: boolean }>;
  };
  hooks: "none" | "needs-approval" | "approved";
  hooksHash: string;
  /** The plugin's MCP servers stay off until approved on the same card as the hooks. */
  mcp: "none" | "needs-approval" | "approved";
  /** How its programs run: in the OS sandbox or not (always shown), and the network switch. */
  sandbox?: PluginSandboxInfo;
  /** The settings the plugin asks for (its `userConfig`); a secret is never sent back. */
  fields?: ExtField[];
  /** False while a required setting is empty. */
  ready?: boolean;
  mcpHash: string;
  /** The plugins it needs, each with its state (older servers send none). */
  dependencies?: Array<{ name: string; range: string; state: "ok" | "missing" | "disabled" | "version"; have?: string }>;
  warnings: string[];
}

/** A marketplace with its plugins. */
export interface Market {
  name: string;
  owner?: string;
  kind: "git" | "url";
  where: string;
  commit?: string;
  /** Entries the marketplace lists that KesherAI cannot fetch, with why (short English). */
  skipped?: Array<{ name: string; reason: string }>;
  plugins: Array<{ name: string; description: string; version?: string; installed: boolean; installedVersion?: string; update: boolean; pinnedTo?: string; source: { kind: string; url?: string; path?: string }; adds?: MarketAdd[] }>;
}

/**
 * Claude Desktop extensions (`.mcpb`) and Claude Code plugins, on the Connections page: install by picking or dropping a
 * file, fill in an extension's settings (secret ones are stored sealed and never shown again), switch a plugin on or off,
 * see what it adds (and approve its hooks once), and add marketplaces. Looking works from the phone; installing and
 * changing happen on the PC, which the page says there.
 */
export function ClaudeExtensions() {
  const remote = isRemote();
  const [exts, setExts] = useState<Ext[]>([]);
  const [plugins, setPlugins] = useState<Plug[]>([]);
  const [markets, setMarkets] = useState<Market[]>([]);
  const [busy, setBusy] = useState("");
  const [form, setForm] = useState<Ext | null>(null);
  const [pending, setPending] = useState<{ file: File; audit: ExtAudit } | null>(null);
  const [view, setView] = useState<Plug | null>(null);
  const [drag, setDrag] = useState(false);
  const [source, setSource] = useState("");
  const [sbx, setSbx] = useState<{ on: boolean; status?: { active: boolean; tool?: string; reason?: string } } | null>(null);
  const [upd, setUpd] = useState<AutoUpdateState | null>(null);
  const [market, setMarket] = useState("");
  const [checkOpen, setCheckOpen] = useState(false);
  const file = useRef<HTMLInputElement>(null);

  const load = async () => {
    const [e, p] = await Promise.all([api<{ extensions: Ext[] }>("/api/extensions"), api<{ plugins: Plug[]; marketplaces: Market[] }>("/api/claude-plugins")]).catch(() => [undefined, undefined] as const);
    if (e) setExts(e.extensions);
    void api<{ on: boolean; status?: { active: boolean; tool?: string; reason?: string } }>("/api/claude-plugins/sandbox").then(setSbx, () => undefined);
    void api<AutoUpdateState>("/api/claude-plugins/auto-update").then(setUpd, () => undefined);
    if (p) {
      setPlugins(p.plugins);
      setMarkets(p.marketplaces);
      setView((v) => (v ? (p.plugins.find((x) => x.name === v.name) ?? null) : v));
    }
  };
  useEffect(() => void load(), []);

  /** Runs an action with a busy label and a toast for its error. */
  const act = async (label: string, run: () => Promise<unknown>, done?: string) => {
    setBusy(label);
    try {
      await run();
      if (done) toast(done);
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setBusy("");
      await load();
    }
  };

  /** The pre-install permission audit: the server reads the picked or dropped file and says what it asks for; nothing is installed yet. */
  const audit = (f: File | undefined) => {
    if (!f) return;
    if (!/\.(mcpb|dxt)$/i.test(f.name)) return toast(L("זה לא קובץ .mcpb או .dxt.", "That is not a .mcpb or .dxt file."));
    void act("audit", async () => {
      const res = await fetch(withToken("/api/extensions/audit"), { method: "POST", headers: { "content-type": "application/x-mcpb" }, body: f });
      const j = (await res.json().catch(() => ({}))) as { audit?: ExtAudit; error?: string };
      if (!res.ok || !j.audit) throw new Error(j.error ?? L("לא הצלחנו לקרוא את הקובץ.", "Could not read the file."));
      setPending({ file: f, audit: j.audit });
    });
  };

  /** Sends the audited file as it is (the server checks it again before it unpacks anything). */
  const install = (f: File) => {
    setPending(null);
    void act("install", async () => {
      const res = await fetch(withToken("/api/extensions/install"), { method: "POST", headers: { "content-type": "application/x-mcpb" }, body: f });
      const j = (await res.json().catch(() => ({}))) as { extension?: Ext; error?: string };
      if (!res.ok || !j.extension) throw new Error(j.error ?? L("ההתקנה נכשלה.", "The install failed."));
      toast(j.extension.ready ? L(`${j.extension.displayName} הותקן: אשרו את מה שהוא מריץ כדי להפעיל.`, `${j.extension.displayName} installed: approve what it runs to turn it on.`) : L(`${j.extension.displayName} הותקן: מלאו את ההגדרות ואשרו כדי להפעיל.`, `${j.extension.displayName} installed: fill in its settings and approve it to turn it on.`));
      if (!j.extension.ready) setForm(j.extension);
    });
  };

  return (
    <section className="card stack claude-ext" aria-label={L("תוספים של Claude", "Claude extensions and plugins")}>
      <h2>{L("הרחבות ותוספים של Claude", "Claude extensions and plugins")}</h2>
      <p className="muted small">{L("הרחבות של Claude Desktop (.mcpb) ותוספים של Claude Code (כישורים, פקודות, סוכנים, hooks ושרתי MCP).", "Claude Desktop extensions (.mcpb) and Claude Code plugins (skills, commands, agents, hooks and MCP servers).")}</p>
      {remote && <p className="muted small" dir="auto">{L("אפשר לראות את הסטטוס מכאן. התקנה ושינוי נעשים במחשב.", "You can see the status here. Installing and changing happen on the PC.")}</p>}

      <details className="mcp-row" onToggle={(e) => setCheckOpen((e.currentTarget as HTMLDetailsElement).open)}>
        <summary><strong>{L("האם הכול עובד כאן?", "Does everything work here?")}</strong></summary>
        {checkOpen && <Suspense fallback={null}><CompatBody /></Suspense>}
      </details>

      <h3>{L("הרחבות (.mcpb)", "Extensions (.mcpb)")}</h3>
      {!remote && (
        <button type="button" className={`claude-drop${drag ? " on" : ""}`} disabled={busy === "audit" || busy === "install"} onClick={() => file.current?.click()} onDragOver={(e) => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)} onDrop={(e) => { e.preventDefault(); setDrag(false); audit(e.dataTransfer.files[0]); }}>
          {busy === "audit" ? L("בודק…", "Checking…") : busy === "install" ? L("מתקין…", "Installing…") : L("גררו קובץ .mcpb לכאן, או לחצו לבחירה", "Drop a .mcpb file here, or tap to pick one")}
        </button>
      )}
      <input ref={file} type="file" accept=".mcpb,.dxt" hidden onChange={(e) => { audit(e.target.files?.[0]); e.target.value = ""; }} />
      {exts.length === 0 && <p className="muted small">{L("עוד לא הותקנו הרחבות.", "No extensions installed yet.")}</p>}
      {exts.map((x) => (
        <div key={x.id} className="mcp-row">
          <div className="row">
            <strong className="grow" dir="auto">{x.displayName} <span className="muted small mono">v{x.version}</span></strong>
            <span className={`pill ${x.ready && x.approved ? "good" : "warn"}`}>{!x.approved ? L("ממתין לאישור", "Needs approval") : x.ready ? L("מוכן", "Ready") : L("חסרות הגדרות", "Needs settings")}</span>
          </div>
          <p className="muted small" dir="auto">{x.description}</p>
          <SignatureBadge sig={x.signature} />
          {x.sandbox && <SandboxBadge info={x.sandbox} kind="extension" />}
          {x.sandbox && <NetworkSwitch name={x.id} info={x.sandbox} url={`/api/extensions/${encodeURIComponent(x.id)}/network`} onChange={() => void load()} />}
          {!x.approved && (
            <div className="ext-approve stack">
              <p className="small" dir="auto">{L("ההרחבה מפעילה תוכנה במחשב. היא תרוץ רק אחרי שתאשרו בדיוק את זה (בלי המפתחות של KesherAI):", "This extension runs a program on this computer. It runs only after you approve exactly this (without KesherAI's keys):")}</p>
              <code className="mono small" dir="ltr">{[x.runs.command, ...x.runs.args].join(" ")}</code>
              {x.tools.length > 0 && <p className="muted small" dir="auto">{L("כלים שהיא מצהירה עליהם: ", "Tools it says it has: ")}{x.tools.map((t) => t.name).join(", ")}</p>}
              {remote ? <p className="muted small">{L("האישור נעשה במחשב.", "Approval happens on the PC.")}</p> : (
                <div className="row"><button type="button" className="primary" disabled={!!busy} onClick={() => void act("ok", () => api(`/api/extensions/${x.id}/approve`, { method: "POST", body: { approve: true, hash: x.runHash } }), L("אושר.", "Approved."))}>{L("אשר הרצה", "Approve running it")}</button></div>
              )}
            </div>
          )}
          {!remote && (
            <div className="row">
              {x.fields.length > 0 && <button type="button" className="claude-settings-btn" onClick={() => setForm(x)}>{L("הגדרות", "Settings")}</button>}
              {x.approved && <button type="button" disabled={!!busy} onClick={() => void act("ok", () => api(`/api/extensions/${x.id}/approve`, { method: "POST", body: { approve: false } }))}>{L("בטל אישור", "Withdraw approval")}</button>}
              <button type="button" disabled={!!busy} onClick={() => { if (confirm(L(`להסיר את ${x.displayName}?`, `Remove ${x.displayName}?`))) void act("rm", () => api(`/api/extensions/${x.id}`, { method: "DELETE" })); }}>{L("הסרה", "Remove")}</button>
            </div>
          )}
        </div>
      ))}

      <h3>{L("תוספים של Claude Code", "Claude Code plugins")}</h3>
      <SandboxSetting state={sbx} onChange={() => void load()} />
      <Suspense fallback={null}>
        <UpdatesSetting state={upd} onChange={() => void load()} />
      </Suspense>
      {plugins.length === 0 && <p className="muted small">{L("עוד לא הותקנו תוספים.", "No plugins installed yet.")}</p>}
      {plugins.map((p) => (
        <div key={p.name} className="mcp-row">
          <div className="row">
            <strong className="grow" dir="auto">{p.name} {p.version && <span className="muted small mono">v{p.version}</span>}</strong>
            {(p.hooks === "needs-approval" || p.mcp === "needs-approval") && <span className="pill warn">{p.hooks === "needs-approval" ? L("hooks מחכים לאישור", "Hooks need approval") : L("שרתי MCP מחכים לאישור", "MCP servers need approval")}</span>}
            <label className="row small">
              <input type="checkbox" checked={p.enabled} disabled={remote || !!busy} onChange={(e) => void act("en", () => api(`/api/claude-plugins/${p.name}/enable`, { method: "POST", body: { enabled: e.target.checked } }))} />
              {p.enabled ? L("פעיל", "On") : L("כבוי", "Off")}
            </label>
          </div>
          {p.description && <p className="muted small" dir="auto">{p.description}</p>}
          {p.sandbox && <SandboxBadge info={p.sandbox} />}
          {p.sandbox && <NetworkSwitch name={p.name} info={p.sandbox} onChange={() => void load()} />}
          <p className="muted small" dir="ltr">{p.source.where}{p.commit ? ` @ ${p.commit.slice(0, 7)}` : ""}{p.pinned ? ` · ${L("נעוץ", "pinned")}` : ""}</p>
          <div className="row">
            <button type="button" className="claude-adds-btn" onClick={() => setView(p)}>{L("מה התוסף מוסיף", "What it adds")}</button>
            {!remote && p.source.kind !== "folder" && !p.pinned && <button type="button" disabled={!!busy} onClick={() => void act("up", () => api(`/api/claude-plugins/${p.name}/update`, { method: "POST" }), L("נבדק עדכון.", "Checked for an update."))}>{L("עדכון", "Update")}</button>}
            {!remote && <button type="button" disabled={!!busy} onClick={() => { if (confirm(L(`להסיר את ${p.name}?`, `Remove ${p.name}?`))) void act("rm", () => api(`/api/claude-plugins/${p.name}`, { method: "DELETE" })); }}>{L("הסרה", "Remove")}</button>}
          </div>
        </div>
      ))}
      {!remote && (
        <form className="row" onSubmit={(e) => { e.preventDefault(); const s = source.trim(); if (s) void act("inst", () => api("/api/claude-plugins/install", { method: "POST", body: /^(https:\/\/|[\w.-]+\/[\w.-]+$)/.test(s) ? { git: s } : { folder: s } }), L("התוסף הותקן.", "Plugin installed.")).then(() => setSource("")); }}>
          <input className="grow" dir="ltr" value={source} placeholder={L("תיקייה במחשב, owner/repo או כתובת git (https)", "Folder on this PC, owner/repo or a git address (https)")} onChange={(e) => setSource(e.target.value)} />
          <button type="submit" className="primary" disabled={!source.trim() || !!busy}>{L("התקן תוסף", "Install plugin")}</button>
        </form>
      )}

      <h3>{L("חנויות תוספים", "Marketplaces")}</h3>
      {markets.map((m) => (
        <details key={m.name} className="mcp-row">
          <summary><strong>{m.name}</strong> <span className="muted small" dir="ltr">{m.where}{m.commit ? ` @ ${m.commit.slice(0, 7)}` : ""}</span></summary>
          {m.plugins.map((p) => (
            <div key={p.name} className="row claude-market-plugin">
              <span className="grow" dir="auto"><strong>{p.name}</strong> {p.version && <span className="muted small mono">v{p.version}</span>} {p.pinnedTo && <span className="pill" dir="ltr">{L("נעוץ", "pinned")} {p.pinnedTo}</span>}<br /><span className="muted small">{p.description}</span><MarketAdds adds={p.adds} /></span>
              {!remote && (p.installed ? (p.update ? <button type="button" disabled={!!busy} onClick={() => void act("up", () => api(`/api/claude-plugins/marketplaces/${m.name}/install`, { method: "POST", body: { plugin: p.name } }))}>{L("עדכון", "Update")}</button> : <span className="pill good">{L("מותקן", "Installed")}</span>) : <button type="button" disabled={!!busy} onClick={() => void act("inst", () => api(`/api/claude-plugins/marketplaces/${m.name}/install`, { method: "POST", body: { plugin: p.name } }), L("התוסף הותקן.", "Plugin installed."))}>{L("התקנה", "Install")}</button>)}
            </div>
          ))}
          {!!m.skipped?.length && (
            <p className="muted small" dir="auto" style={{ overflowWrap: "anywhere" }}>
              {L(`לא נתמכים כאן (${m.skipped.length}): `, `Not usable here (${m.skipped.length}): `)}
              {m.skipped.slice(0, 8).map((x) => `${x.name} (${x.reason})`).join("; ")}
            </p>
          )}
          {!remote && (
            <div className="row">
              <button type="button" disabled={!!busy} onClick={() => void act("mk", () => api(`/api/claude-plugins/marketplaces/${m.name}/refresh`, { method: "POST" }))}>{L("רענון", "Refresh")}</button>
              <button type="button" disabled={!!busy} onClick={() => void act("mk", () => api(`/api/claude-plugins/marketplaces/${m.name}`, { method: "DELETE" }))}>{L("הסרת החנות", "Remove marketplace")}</button>
            </div>
          )}
        </details>
      ))}
      {!remote && (
        <form className="row" onSubmit={(e) => { e.preventDefault(); const s = market.trim(); if (s) void act("mk", () => api("/api/claude-plugins/marketplaces", { method: "POST", body: { source: s } })).then(() => setMarket("")); }}>
          <input className="grow" dir="ltr" value={market} placeholder={L("owner/repo, כתובת git או marketplace.json", "owner/repo, a git address or a marketplace.json")} onChange={(e) => setMarket(e.target.value)} />
          <button type="submit" disabled={!market.trim() || !!busy}>{L("הוסף חנות", "Add marketplace")}</button>
        </form>
      )}
      <a className="small" href="#/claude-import">{L("ייבוא מ-Claude: הרחבות, תוספים, כישורים ופקודות שכבר יש לכם", "Import from Claude: the extensions, plugins, skills and commands you already have")}</a>

      {pending && <AuditCard audit={pending.audit} onCancel={() => setPending(null)} onInstall={() => install(pending.file)} />}
      {form && <ExtensionForm ext={form} url={`/api/extensions/${form.id}/config`} onClose={() => setForm(null)} onSaved={async () => { setForm(null); await load(); }} />}
      {view && <PluginView plugin={view} remote={remote} onClose={() => setView(null)} onChanged={load} />}
    </section>
  );
}

/**
 * The pre-install permission audit card: what the bundle runs, the tools it says it has, the settings it will ask for
 * (secret ones marked: they are stored sealed by the system's protection), its signature and sandbox. Installing writes
 * the files only; the program still waits for the approval on its row.
 */
function AuditCard({ audit: a, onCancel, onInstall }: { audit: ExtAudit; onCancel: () => void; onInstall: () => void }) {
  const kb = Math.max(1, Math.round(a.size / 1024));
  return (
    <div className="dialog-backdrop" role="presentation" onClick={onCancel}>
      <div className="dialog card stack ext-audit" role="dialog" aria-modal="true" aria-label={L("בדיקת הרשאות לפני התקנה", "Permission check before installing")} onClick={(e) => e.stopPropagation()}>
        <strong dir="auto">{L(`לפני התקנה: ${a.displayName}`, `Before installing: ${a.displayName}`)} <span className="muted small mono">v{a.version}</span></strong>
        {a.author && <span className="muted small" dir="auto">{L("מאת ", "By ")}{a.author}</span>}
        {a.replaces && <p className="small" dir="auto">{L(`מחליף את גרסה ${a.replaces}. ההגדרות נשמרות, וצריך לאשר שוב את ההרצה.`, `Replaces version ${a.replaces}. Its settings are kept; running it needs a new approval.`)}</p>}
        <p className="muted small" dir="auto">{a.description}</p>
        <SignatureBadge sig={a.signature} />
        <SandboxBadge info={a.sandbox} kind="extension" />
        <p className="small" dir="auto">{a.sandbox.network ? L("רשת: פתוחה (כמו בגרסה המותקנת).", "Network: open (as the installed version had it).") : L("רשת: סגורה עד שתפתחו אותה.", "Network: closed until you open it.")}</p>
        <p className="small" dir="auto">{L("התוכנה שתרוץ במחשב (רק אחרי שתאשרו):", "The program it runs on this computer (only after you approve it):")}</p>
        <code className="mono small" dir="ltr">{[a.runs.command, ...a.runs.args].join(" ")}</code>
        <p className="muted small" dir="auto">{L(`סוג: ${a.type} · ${a.files} קבצים · ${kb} KB`, `Type: ${a.type} · ${a.files} files · ${kb} KB`)}</p>
        {a.tools.length > 0 && <p className="muted small" dir="auto">{L("כלים שהיא מצהירה עליהם: ", "Tools it says it has: ")}{a.tools.map((t) => t.name).join(", ")}</p>}
        {a.fields.length > 0 && (
          <div className="stack">
            <span className="small" dir="auto">{L("הגדרות שהיא תבקש:", "Settings it will ask for:")}</span>
            <ul className="small">
              {a.fields.map((f) => (
                <li key={f.key} dir="auto">{f.title}{f.required ? " *" : ""}{f.sensitive ? ` · ${L("סודי: נשמר מוצפן", "secret: stored sealed")}` : ""}{f.type === "directory" ? ` · ${L("תיקייה שהיא תוכל לכתוב בה", "a folder it may write to")}` : f.type === "file" ? ` · ${L("קובץ שהיא תוכל לקרוא", "a file it may read")}` : ""}</li>
              ))}
            </ul>
          </div>
        )}
        <div className="row" style={{ justifyContent: "flex-end" }}>
          <button type="button" onClick={onCancel}>{L("ביטול", "Cancel")}</button>
          <button type="button" className="primary" onClick={onInstall}>{L("התקן", "Install")}</button>
        </div>
      </div>
    </div>
  );
}

/** The settings form of one extension: a field per `user_config` entry; a secret field is a password box that is never filled in. */
function ExtensionForm({ ext, url, onClose, onSaved }: { ext: { displayName: string; fields: ExtField[] }; url: string; onClose: () => void; onSaved: () => Promise<void> }) {
  const [vals, setVals] = useState<Record<string, string>>(() => Object.fromEntries(ext.fields.filter((f) => !f.sensitive && f.value !== undefined).map((f) => [f.key, Array.isArray(f.value) ? f.value.join("\n") : String(f.value)])));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    try {
      const values: Record<string, unknown> = {};
      for (const f of ext.fields) {
        const v = vals[f.key];
        if (v === undefined || (v === "" && f.sensitive)) continue;
        values[f.key] = f.multiple ? v.split(/\r?\n/).map((x) => x.trim()).filter(Boolean) : f.type === "boolean" ? v === "true" : v;
      }
      const r = await api<{ errors: Record<string, string> }>(url, { method: "PUT", body: { values } });
      setErrors(r.errors);
      if (!Object.keys(r.errors).length) await onSaved();
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const why = (e: string) => (e === "range" ? L("מחוץ לטווח", "Out of range") : e === "number" ? L("צריך מספר", "Needs a number") : L("חובה", "Required"));
  return (
    <div className="dialog-backdrop" role="presentation" onClick={onClose}>
      <form className="dialog card stack" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()} onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <strong dir="auto">{L(`הגדרות: ${ext.displayName}`, `Settings: ${ext.displayName}`)}</strong>
        <p className="muted small">{L("ערכים סודיים נשמרים מוצפנים ואינם מוצגים שוב.", "Secret values are stored sealed and are not shown again.")}</p>
        {ext.fields.map((f) => (
          <label key={f.key} className="stack">
            <span dir="auto">{f.title}{f.required ? " *" : ""}{f.sensitive && f.has ? ` · ${L("שמור", "saved")}` : ""}</span>
            {f.type === "boolean" ? (
              <input type="checkbox" checked={vals[f.key] === "true"} onChange={(e) => setVals({ ...vals, [f.key]: String(e.target.checked) })} />
            ) : f.multiple ? (
              <textarea dir="ltr" rows={3} value={vals[f.key] ?? ""} onChange={(e) => setVals({ ...vals, [f.key]: e.target.value })} />
            ) : (
              <input dir="ltr" type={f.sensitive ? "password" : f.type === "number" ? "number" : "text"} autoComplete="off" placeholder={f.sensitive && f.has ? "••••" : ""} value={vals[f.key] ?? ""} onChange={(e) => setVals({ ...vals, [f.key]: e.target.value })} />
            )}
            {f.description && <span className="muted small" dir="auto">{f.description}</span>}
            {errors[f.key] && <span className="error small">{why(errors[f.key]!)}</span>}
          </label>
        ))}
        <div className="row" style={{ justifyContent: "flex-end" }}>
          <button type="button" onClick={onClose}>{L("ביטול", "Cancel")}</button>
          <button type="submit" className="primary" disabled={busy}>{L("שמירה", "Save")}</button>
        </div>
      </form>
    </div>
  );
}

/** "What this plugin adds": every part, and the exact hook commands with the one-time approval. */
function PluginView({ plugin: p, remote, onClose, onChanged }: { plugin: Plug; remote: boolean; onClose: () => void; onChanged: () => Promise<void> }) {
  const [settings, setSettings] = useState(false);
  const hooks = p.adds.hooks;
  const used = hooks.filter((h) => h.used);
  const needs = (used.length > 0 && p.hooks === "needs-approval") || p.mcp === "needs-approval";
  const approved = !needs && ((used.length > 0 && p.hooks === "approved") || p.mcp === "approved");
  const call = async (body: { approve: boolean; hash?: string; mcpHash?: string }) => {
    try {
      await api(`/api/claude-plugins/${p.name}/hooks`, { method: "POST", body });
      await onChanged();
    } catch (e) {
      toast((e as Error).message);
    }
  };
  const part = (title: string, rows: Array<[string, string]>) => rows.length > 0 && (
    <div className="stack">
      <strong>{title} · {rows.length}</strong>
      <ul className="list small">{rows.map(([a, b]) => <li key={a} dir="auto"><code dir="ltr">{a}</code> <span className="muted">{b}</span></li>)}</ul>
    </div>
  );
  return (
    <div className="dialog-backdrop" role="presentation" onClick={onClose}>
      <div className="dialog card stack claude-adds" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
        <strong dir="auto">{L(`מה ${p.name} מוסיף`, `What ${p.name} adds`)}</strong>
        {part(L("כישורים", "Skills"), p.adds.skills.map((s) => [s.name, s.description]))}
        {part(L("פקודות", "Commands"), p.adds.commands.map((c) => [`/${c.command}${c.hint ? ` ${c.hint}` : ""}`, c.title]))}
        {part(L("סוכנים", "Agents"), p.adds.agents.map((a) => [`@${a.name}`, a.description]))}
        {(hooks.length > 0 || p.adds.mcp.length > 0) && (
          <div className="stack claude-hooks">
            {p.adds.mcp.length > 0 && (
              <>
                <strong>{L("שרתי MCP", "MCP servers")} · {p.adds.mcp.length}</strong>
                <p className="small" dir="auto">{L("שרת MCP הוא תוכנה שרצה במחשב (או כתובת שמתחברים אליה). הוא יופעל רק אחרי שתאשרו בדיוק את השרתים האלה.", "An MCP server is a program that runs on this computer (or an address it connects to). It starts only after you approve exactly these servers.")}</p>
                <ul className="list">
                  {p.adds.mcp.map((m) => (
                    <li key={m.name}>
                      <span className="pill">{m.name}</span> <span className="muted small">{m.transport}</span>
                      <code className="small mcp-found-cmd" dir="ltr">{m.target}</code>
                    </li>
                  ))}
                </ul>
              </>
            )}
            {hooks.length > 0 && (
              <>
                <strong>{L("Hooks", "Hooks")} · {hooks.length}</strong>
                <p className="small" dir="auto">{L("Hook הוא פקודה שרצה במחשב בזמן עבודה בצ'אט. הוא ירוץ רק אחרי שתאשרו בדיוק את הפקודות האלה.", "A hook is a command that runs on this computer while you chat. It runs only after you approve exactly these commands.")}</p>
                {hooks.some((h) => h.type === "prompt") && <p className="small" dir="auto">{L("Hook מסוג שאלה שואל את המודל המקומי במחשב אם לאפשר את הצעד, ויכול רק לעצור אותו. שום דבר לא יוצא מהמחשב.", "A question hook asks the local model on this computer whether to allow the step; it can only stop it. Nothing leaves the computer.")}</p>}
                <ul className="list">
                  {hooks.map((h, i) => (
                    <li key={i}>
                      <span className="pill">{h.event}{h.matcher ? ` · ${h.matcher}` : ""}</span> {h.type === "prompt" && <span className="pill">{L("שאלה למודל", "Question for the model")}</span>} <span className="muted small">{h.used ? `${Math.round(h.timeoutMs / 1000)}s` : L("לא בשימוש ב-KesherAI", "not used by KesherAI")}</span>
                      <code className="small mcp-found-cmd" dir={h.type === "prompt" ? "auto" : "ltr"}>{h.command}</code>
                    </li>
                  ))}
                </ul>
              </>
            )}
            {approved && <div className="row"><span className="pill good">{L("אושרו", "Approved")}</span>{!remote && <button type="button" onClick={() => void call({ approve: false })}>{L("בטל אישור", "Withdraw approval")}</button>}</div>}
            {needs && (remote ? <p className="muted small">{L("האישור נעשה במחשב.", "Approval happens on the PC.")}</p> : <div className="row"><button type="button" className="primary" onClick={() => void call({ approve: true, ...(used.length > 0 ? { hash: p.hooksHash } : {}), ...(p.mcp !== "none" ? { mcpHash: p.mcpHash } : {}) })}>{L("אשר הרצה של מה שמופיע כאן", "Approve running what is shown here")}</button></div>)}
          </div>
        )}
        {!!p.fields?.length && (
          <div className="row">
            <span className={`pill ${p.ready ? "good" : "warn"}`}>{p.ready ? L("ההגדרות מלאות", "Settings filled in") : L("חסרות הגדרות", "Needs settings")}</span>
            {!remote && <button type="button" className="claude-settings-btn" onClick={() => setSettings(true)}>{L("הגדרות", "Settings")}</button>}
          </div>
        )}
        {settings && p.fields && <ExtensionForm ext={{ displayName: p.name, fields: p.fields }} url={`/api/claude-plugins/${p.name}/config`} onClose={() => setSettings(false)} onSaved={async () => { setSettings(false); await onChanged(); }} />}
        {!!p.dependencies?.some((d) => d.state !== "ok") && (
          <ul className="list small" dir="auto" style={{ overflowWrap: "anywhere" }}>
            {p.dependencies.filter((d) => d.state !== "ok").map((d) => (
              <li key={d.name}>
                <span className="pill warn">{d.state === "missing" ? L("חסר", "Missing") : d.state === "disabled" ? L("כבוי", "Off") : L("גרסה לא מתאימה", "Wrong version")}</span> {L("דורש את התוסף", "Needs plugin")} <strong dir="ltr">{d.name}</strong>
                {d.range && <span className="muted mono" dir="ltr"> {d.range}{d.have ? ` (${d.have})` : ""}</span>}
              </li>
            ))}
          </ul>
        )}
        {p.warnings.length > 0 && <ul className="list small muted">{p.warnings.map((w) => <li key={w} dir="ltr">{w}</li>)}</ul>}
        {!remote && <label className="row small"><input type="checkbox" checked={p.pinned} onChange={(e) => void api(`/api/claude-plugins/${p.name}/pin`, { method: "POST", body: { pinned: e.target.checked } }).then(onChanged)} />{L("נעץ בגרסה הזו (בלי עדכונים)", "Pin to this version (no updates)")}</label>}
        <div className="row" style={{ justifyContent: "flex-end" }}><button type="button" onClick={onClose}>{L("סגירה", "Close")}</button></div>
      </div>
    </div>
  );
}

/**
 * The line under a marketplace plugin that says what its entry defines by itself (Claude's `strict: false` entries),
 * so the user sees hooks and servers before installing. Nothing when the entry defines nothing; same on the phone.
 *
 * @param adds - The plugin's `adds` from `GET /api/claude-plugins`.
 */
function MarketAdds({ adds }: { adds?: MarketAdd[] }) {
  const line = marketAddsLine(adds, getLocale() === "he");
  if (!line) return null;
  return (
    <span className="claude-market-adds muted small" dir="auto">
      {line.text}
      {line.needsApproval && <span className="pill">{L("הוקים ושרתים מחכים לאישור", "Hooks and servers wait for approval")}</span>}
    </span>
  );
}
