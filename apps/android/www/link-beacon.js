/* global crypto, fetch, TextEncoder, TextDecoder, atob, AbortSignal, URL */
/**
 * The phone's half of finding the computer again (packages/shared/src/link-beacon.ts has the full story and the
 * computer's half; link-beacon.test.ts checks the two agree). When the saved addresses do not answer, the phone
 * reads the computer's new address, encrypted with its own key, under a topic only that key can name: on the paired
 * hub first, else on ntfy.sh.
 */
(function () {
  const SERVER = "https://ntfy.sh";
  const bytes = (s) => new TextEncoder().encode(s);
  const hex = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
  const unb64url = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
  const secretOf = async (key) => hex(await crypto.subtle.digest("SHA-256", bytes(key)));
  const topicOf = async (secret) => `kai${hex(await crypto.subtle.digest("SHA-256", bytes(`kesherai-link-topic:${secret}`))).slice(0, 40)}`;
  const keyOf = async (secret) => crypto.subtle.importKey("raw", await crypto.subtle.digest("SHA-256", bytes(`kesherai-link-key:${secret}`)), "AES-GCM", false, ["decrypt"]);
  async function open(secret, sealed) {
    try {
      const all = unb64url(String(sealed).trim());
      const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: all.slice(0, 12) }, await keyOf(secret), all.slice(12));
      const o = JSON.parse(new TextDecoder().decode(plain));
      if (typeof o.url !== "string" || !/^https:\/\/[\w.-]+(:\d+)?\/?$/.test(o.url)) return undefined;
      return { url: o.url.replace(/\/$/, ""), t: Number(o.t) || 0, name: typeof o.name === "string" ? o.name.slice(0, 60) : undefined };
    } catch {
      return undefined;
    }
  }
  /**
   * The computer's sealed address on the paired hub (Roee 12.12 "hub route"; the hub's GET /api/beacon/<topic>).
   *
   * @param hub - The hub's https origin.
   * @param secret - From secretOf.
   * @param topic - From topicOf.
   */
  async function fromHub(hub, secret, topic) {
    const r = await fetch(`${hub}/api/beacon/${topic}`, { signal: AbortSignal.timeout(8000) }).then((x) => (x.ok ? x.json() : null)).catch(() => null);
    return r && typeof r.sealed === "string" ? open(secret, r.sealed) : undefined;
  }
  /**
   * The computer's newest address for these keys (the phone's own key first, then the shared one), or undefined.
   * The paired hub is asked first; ntfy.sh only when the hub has none (users with no hub, or a computer that could
   * not reach it).
   *
   * @param keys - The keys this phone holds for that computer.
   * @param hub - The paired hub's address (optional; only an https origin is used).
   */
  async function find(keys, hub) {
    const hubBase = typeof hub === "string" && /^https:\/\//.test(hub) ? new URL(hub).origin : "";
    let best;
    for (const key of keys.filter(Boolean)) {
      const secret = await secretOf(key);
      if (hubBase) {
        const link = await fromHub(hubBase, secret, await topicOf(secret));
        if (link) return link;
      }
      const text = await fetch(`${SERVER}/${await topicOf(secret)}/json?poll=1&since=24h`, { signal: AbortSignal.timeout(8000) }).then((r) => (r.ok ? r.text() : "")).catch(() => "");
      for (const line of text.split("\n")) {
        let m;
        try { m = JSON.parse(line); } catch { continue; }
        if (m?.event !== "message" || typeof m.message !== "string") continue;
        const link = await open(secret, m.message);
        if (link && (!best || link.t > best.t)) best = link;
      }
      if (best) return best;
    }
    return best;
  }
  globalThis.KesherBeacon = { find, fromHub, secretOf, topicOf, open };
})();
