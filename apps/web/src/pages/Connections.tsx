import { useEffect, useState } from "react";
import { api } from "../api";
import { t } from "../i18n";
import { McpSection } from "../McpSection";
import { ClaudeExtensions } from "../ClaudeExtensions";
import { DevicesSection } from "../DevicesSection";
import { ClaudeCodeCard } from "../ClaudeCodeCard";
import { GitHubCard } from "../GitHubCard";
import { TrainTag } from "../privacy";
import { Select } from "../ui/Select";
import { LocalEngineCard } from "../LocalEngineCard";
import { AnswerLimit } from "../AnswerLimit";
import "./connections.page.css";
import { Card } from "../ui/Look";
import { Button } from "../ui/Button";

interface ProviderRow {
  id: string; type: string; name?: string; baseUrl?: string; location?: string;
  hasApiKey: boolean; healthy: boolean; autodetected: boolean;
}
interface Preset { config: { id: string; type: string; name?: string; baseUrl?: string; location?: string }; description: string; needsApiKey?: boolean }
interface ProviderType { type: string; displayName: string }
interface Plugin { id: string; name: string; version: string; status: string; error?: string }

/** Servers, cloud APIs and plugins — every place models can come from. */
export function ConnectionsPage() {
  const [providers, setProviders] = useState<ProviderRow[]>([]);
  const [presets, setPresets] = useState<Preset[]>([]);
  const [types, setTypes] = useState<ProviderType[]>([]);
  const [plugins, setPlugins] = useState<Plugin[]>([]);
  const [form, setForm] = useState({ id: "", type: "openai-compatible", name: "", baseUrl: "", apiKey: "" });
  const [error, setError] = useState("");

  const reload = () => {
    api<ProviderRow[]>("/api/providers").then(setProviders).catch((e: Error) => setError(e.message));
    api<Plugin[]>("/api/plugins").then(setPlugins).catch(() => undefined);
  };

  useEffect(() => {
    reload();
    api<Preset[]>("/api/providers/presets").then(setPresets).catch(() => undefined);
    api<ProviderType[]>("/api/providers/types").then(setTypes).catch(() => undefined);
  }, []);

  async function add(config: Record<string, string>) {
    setError("");
    const clean = Object.fromEntries(Object.entries(config).filter(([, v]) => v !== ""));
    try {
      await api("/api/providers", { method: "POST", body: clean });
      reload();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function remove(id: string) {
    await api(`/api/providers/${encodeURIComponent(id)}`, { method: "DELETE" });
    reload();
  }

  const fromPreset = (p: Preset) =>
    setForm({ id: p.config.id, type: p.config.type, name: p.config.name ?? "", baseUrl: p.config.baseUrl ?? "", apiKey: "" });

  return (
    <div className="page">
      <h1>{t("connections")}</h1>
      {error && <p className="error">{error}</p>}

      {/* Rows like the design (2026-11): a mark, the name and where it is, its state, and what to do. */}
      <div className="conn-grid">
        {providers.map((p) => (
          <div key={p.id} className="conn-row">
            <span className="conn-mark" aria-hidden="true">{(p.name ?? p.id).slice(0, 1).toUpperCase()}</span>
            <div className="conn-text">
              <strong>{p.name ?? p.id}</strong>
              <span className="muted small mono" dir="ltr">{p.baseUrl ?? p.type}</span>
              <span className="muted small">{p.location ?? "server"}{p.autodetected ? ` · ${t("autodetected")}` : ""}</span>
              <TrainTag connection={p.id} />
              {p.location === "cloud" && <AnswerLimit id={p.id} />}
            </div>
            <span className={`conn-state ${p.healthy ? "good" : "bad"}`}>{p.healthy ? t("connected") : t("offline")}</span>
            <Button size="small" onClick={() => void remove(p.id)}>{t("remove")}</Button>
          </div>
        ))}
      </div>

      <Card as="section" variant="card" style={{ display: "flex", flexDirection: "column", gap: "var(--sp-3)" }}>
        <h2>{t("presets")}</h2>
        <div className="row">
          {presets.map((p) => (
            <Button key={p.config.id} title={p.description} onClick={() => fromPreset(p)}>{p.config.name}</Button>
          ))}
        </div>
        <form
          style={{ display: "grid", gap: "var(--sp-3)", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))" }}
          onSubmit={(e) => {
            e.preventDefault();
            void add(form);
          }}
        >
          <label>{t("id")}<input required value={form.id} onChange={(e) => setForm({ ...form, id: e.target.value })} /></label>
          <label>
            {t("type")}
            <Select value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })}>
              {types.map((ty) => <option key={ty.type} value={ty.type}>{ty.displayName}</option>)}
            </Select>
          </label>
          <label>{t("name")}<input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
          <label>{t("baseUrl")}<input dir="ltr" value={form.baseUrl} onChange={(e) => setForm({ ...form, baseUrl: e.target.value })} /></label>
          <label>{t("apiKey")}<input type="password" autoComplete="off" value={form.apiKey} onChange={(e) => setForm({ ...form, apiKey: e.target.value })} /></label>
          <div style={{ alignSelf: "end" }}><Button variant="primary" type="submit">{t("add")}</Button></div>
        </form>
      </Card>

      <LocalEngineCard onAdded={reload} />

      <DevicesSection />

      <ClaudeCodeCard />
      <GitHubCard />

      <McpSection />
      <ClaudeExtensions />

      <Card as="section" variant="card">
        <h2>{t("plugins")}</h2>
        <div className="list">
          {plugins.map((p) => (
            <div key={p.id} className="row">
              <span className="grow">{p.name} <span className="muted mono">v{p.version}</span></span>
              <span className={`pill ${p.status === "active" ? "good" : p.status === "error" ? "bad" : ""}`} title={p.error}>{p.status}</span>
            </div>
          ))}
        </div>
      </Card>
    </div>
  );
}
