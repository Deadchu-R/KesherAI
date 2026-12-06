import { useEffect, useState } from "react";
import { api } from "../api";
import { getLocale, he$ } from "../i18n";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** One computer of the account, as GET /api/devices shows it (packages/core/src/devices.ts DeviceView). */
interface Device {
  id: string;
  name: string;
  platform: string;
  gpu?: string;
  me: boolean;
  online: boolean;
  url?: string;
  models: number;
  lastSeen: string;
}
/** The answer of GET /api/devices. */
interface DevicesStatus {
  connected: boolean;
  devices: Device[];
  me: { id: string; name: string };
  error: string | null;
}
/** This computer's hardware, as GET /api/hardware reports it. */
interface Hardware {
  ramTotal: number;
  unifiedMemory: boolean;
  gpus: Array<{ name: string; vramTotal: number }>;
}

/**
 * How slow a link may answer, in ms, before one model's layers may not be split across it. Research
 * (docs/research/gemini/gemini-2026-12-01-kesherai-models-smart-split-of.md): a wired cable answers in under
 * 0.8 ms and Wi-Fi in 5–25 ms, and every layer sync over such a link drops the split below one token a second.
 */
const SLOW_MS = 5;

/**
 * The graphics memory a device's gpu string reports, in GB ("RTX 3090 (24 GB)").
 *
 * @param gpu - The device's gpu string; older computers send names only.
 * @returns The whole GB number in it, or null when it says nothing about memory.
 */
function vramGb(gpu?: string): number | null {
  const parts = gpu?.match(/\d+(?:\.\d+)?\s*GB/gi) ?? [];
  const total = parts.reduce((sum, s) => sum + (parseFloat(s) || 0), 0);
  return total > 0 ? Math.round(total) : null;
}

/**
 * Whether an address stays inside the home network (LAN) instead of going over the internet.
 *
 * @param url - The device's address, e.g. "http://192.168.1.20:4141/".
 * @returns True for home and link-local addresses.
 */
function atHome(url?: string): boolean {
  if (!url) return false;
  let host = "";
  try {
    host = new URL(url).hostname.replace(/[[\]]/g, "");
  } catch {
    return false;
  }
  if (host === "localhost" || host === "::1" || host.endsWith(".local")) return true;
  return (
    /^192\.168\./.test(host) ||
    /^10\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
    /^(fd|fe[89ab])/i.test(host)
  );
}

/** One peer's measured round trip in ms; null = it did not answer. */
type Links = Record<string, number | null>;

/**
 * The LAN cluster card in Settings: which home computers are connected, how much graphics memory they pool
 * together, how long each link takes to answer, and a clear warning that blocks splitting one model's layers
 * over a slow (Wi-Fi or internet) link — the whole task stays on one computer instead.
 */
export function LanClusterSection() {
  const [st, setSt] = useState<DevicesStatus | null>(null);
  const [hw, setHw] = useState<Hardware | null>(null);
  const [links, setLinks] = useState<Links>({});
  useEffect(() => {
    void api<DevicesStatus>("/api/devices").then(setSt, () => undefined);
    void api<Hardware>("/api/hardware").then(setHw, () => undefined);
  }, []);
  // Time a request to every online peer: how long the link takes to answer (an error = it did not answer).
  useEffect(() => {
    const peers = st?.devices.filter((d) => !d.me && d.online) ?? [];
    if (!peers.length) {
      setLinks({});
      return;
    }
    let alive = true;
    void Promise.all(
      peers.map(async (d): Promise<[string, number | null]> => {
        const url = d.url;
        if (!url) return [d.id, null];
        const t0 = performance.now();
        try {
          await fetch(url, { cache: "no-store", mode: "no-cors", signal: AbortSignal.timeout(4000) });
          return [d.id, Math.round((performance.now() - t0) * 10) / 10];
        } catch {
          return [d.id, null];
        }
      }),
    ).then((rows) => {
      if (alive) setLinks(Object.fromEntries(rows));
    });
    return () => {
      alive = false;
    };
  }, [st]);

  const others = (st?.devices ?? []).filter((d) => !d.me);
  const online = others.filter((d) => d.online);
  const localGb = hw
    ? Math.round(
        (hw.gpus.length
          ? hw.gpus.reduce((sum, g) => sum + g.vramTotal, 0)
          : hw.unifiedMemory
            ? hw.ramTotal
            : 0) / 1024 ** 3,
      )
    : null;
  const localGpu = hw?.gpus.length
    ? `${hw.gpus.map((g) => g.name.replace(/^NVIDIA (GeForce )?/i, "")).join(" + ")}${localGb ? ` (${localGb} GB)` : ""}`
    : hw?.unifiedMemory
      ? L(`זיכרון משותף ${localGb ?? "?"} GB`, `Unified memory ${localGb ?? "?"} GB`)
      : undefined;
  const knownRemote = online.map((d) => vramGb(d.gpu)).filter((x): x is number => x !== null);
  const unknownRemote = online.filter((d) => vramGb(d.gpu) === null);
  const pooled = localGb !== null ? localGb + knownRemote.reduce((a, b) => a + b, 0) : null;
  const measuring = online.length > 0 && Object.keys(links).length === 0;
  const slow = measuring
    ? []
    : online.filter((d) => {
        const rtt = links[d.id];
        return !atHome(d.url) || rtt == null || rtt >= SLOW_MS;
      });

  const rowOf = (d: Device, gpu?: string) => {
    const rtt = links[d.id];
    const home = atHome(d.url);
    const isSlow = !d.online || rtt == null || !home || rtt >= SLOW_MS;
    return (
      <li key={d.id}>
        <b>{d.name}</b>
        <span className="muted small">{gpu ? ` · ${gpu}` : d.platform ? ` · ${d.platform}` : ""}</span>
        {d.me ? (
          <span className="pill small good">{L("המחשב הזה", "This computer")}</span>
        ) : !d.online ? (
          <span className="pill small">{L("לא מחובר — לא נחשב", "Offline — not counted")}</span>
        ) : (
          <span className="row">
            <span className="pill small">{home ? L("בית (LAN)", "Home (LAN)") : L("דרך האינטרנט", "Over the internet")}</span>
            <span className={`pill small ${isSlow ? "warn" : "good"}`}>
              {rtt == null
                ? L("קצב לא נמדד", "Speed not measured")
                : L(`${rtt} ms`, `${rtt} ms`)}
            </span>
            <span className={`pill small ${isSlow ? "warn" : "good"}`}>
              {isSlow
                ? L("פיצול שכבות חסום", "Layer split blocked")
                : L("פיצול שכבות מותר", "Layer split allowed")}
            </span>
          </span>
        )}
      </li>
    );
  };

  return (
    <section className="card stack">
      <h2>{L("אשכול מחשבים ביתי (LAN)", "Home PC cluster (LAN)")}</h2>
      <p className="muted small">
        {L(
          "המחשבים בבית שמחוברים ל-KesherAI: זיכרון גרפי משותף, מהירות הקישור לכל מחשב, ומתי פיצול שכבות של מודל אחד אסור.",
          "The home computers connected to KesherAI: pooled graphics memory, the link speed to each one, and when splitting one model's layers across them is not allowed.",
        )}
      </p>
      {st?.error && <p className="error">{st.error}</p>}
      {st && (
        <>
          <div className="row">
            <span className="pill">
              {L(
                `מחוברים: ${online.length + 1} מתוך ${others.length + 1}`,
                `Connected: ${online.length + 1} of ${others.length + 1}`,
              )}
            </span>
            <span className={`pill ${pooled !== null ? "good" : "warn"}`}>
              {pooled !== null
                ? L(`זיכרון גרפי משותף: ${pooled} GB`, `Pooled VRAM: ${pooled} GB`)
                : L("זיכרון גרפי משותף: לא ידוע", "Pooled VRAM: unknown")}
            </span>
          </div>
          <ul>
            {rowOf({ id: st.me.id, name: st.me.name, platform: "", me: true, online: true, models: 0, lastSeen: "" }, localGpu)}
            {others.map((d) => rowOf(d, d.gpu))}
          </ul>
          {unknownRemote.length > 0 && (
            <p className="muted small">
              {L(
                unknownRemote.length === 1
                  ? "המחשב האחר לא דיווח כמות זיכרון, ולכן לא נכלל בסכום."
                  : `${unknownRemote.length} מחשבים לא דיווחו כמות זיכרון, ולכן לא נכללו בסכום.`,
                unknownRemote.length === 1
                  ? "The other computer did not report how much memory it has, so it is not in the sum."
                  : `${unknownRemote.length} computers did not report how much memory they have, so they are not in the sum.`,
              )}
            </p>
          )}
          {measuring && <p className="muted small">{L("בודק את מהירות הקישור…", "Measuring the link speed…")}</p>}
          {!measuring && slow.length > 0 && (
            <>
              <p className="pill warn" style={{ alignSelf: "flex-start" }}>
                ⚠ {L("פיצול שכבות חסום בקישור איטי", "Layer split blocked on a slow link")}
              </p>
              <p className="small">
                {L(
                  `הקישור ל-${slow.map((d) => d.name).join(", ")} איטי (${slow
                    .map((d) => (links[d.id] == null ? "—" : `${links[d.id]} ms`))
                    .join(", ")}) — פיצול של מודל אחד לשני מחשבים דורש סנכרון לכל שכבה, ועל קישור Wi-Fi או דרך האינטרנט, קצב כזה צונח מתחת לטוקן אחד בשנייה. KesherAI תפעיל כל משימה כולה על מחשב אחד עד שהחיבור יהיה קווי ומהיר.`,
                  `The link to ${slow.map((d) => d.name).join(", ")} is slow (${slow
                    .map((d) => (links[d.id] == null ? "—" : `${links[d.id]} ms`))
                    .join(", ")}) — splitting one model across two computers syncs every layer over that link, and at this speed on Wi-Fi or over the internet it drops below one token a second. KesherAI runs each whole task on one computer until the connection is wired and fast.`,
                )}
              </p>
            </>
          )}
          {!measuring && online.length > 0 && slow.length === 0 && (
            <p className="pill good" style={{ alignSelf: "flex-start" }}>
              ✓{" "}
              {L(
                "הקישורים קוויים ומהירים — פיצול שכבות לא חסום",
                "The links are wired and fast — layer splitting is not blocked",
              )}
            </p>
          )}
          {online.length === 0 && (
            <p className="muted small">
              {L(
                "אין עדיין מחשבים אחרים בבית שמחוברים. אפשר להוסיף אותם מהחשבון שלך.",
                "No other home computers are connected yet. You can add them from your account.",
              )}
            </p>
          )}
        </>
      )}
    </section>
  );
}
