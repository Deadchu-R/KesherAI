import { type PairScope, pairText, parsePeerKey, sasFromDigest, sasInput, serverFromDeepLink, serverLinkText } from "@kesher/shared";
import { getLocale } from "./i18n";

/** What the person approved for a link that carries the server's key (`pk`). */
export interface ApprovedPairing {
  /** The server's Ed25519 public key, base64url, as in the link. */
  peerKey: string;
  scope: PairScope;
}

const DEVICE_KEY = "kesherai-device-key";

/**
 * This device's Ed25519 public key (made once, kept as JWK in localStorage), for the pairing check code.
 *
 * @returns The 32 raw public key bytes, or null when this WebView has no Ed25519.
 */
async function devicePublicKey(): Promise<Uint8Array | null> {
  try {
    const saved = localStorage.getItem(DEVICE_KEY);
    if (saved) {
      const pub = parsePeerKey((JSON.parse(saved) as { x?: string }).x);
      if (pub) return pub;
    }
    const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
    const jwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
    localStorage.setItem(DEVICE_KEY, JSON.stringify(jwk));
    return parsePeerKey(jwk.x);
  } catch {
    return null;
  }
}

/**
 * The 6-digit check code (SAS) for this device and the server's key.
 *
 * @param peer - The server's Ed25519 public key.
 * @returns "123 456", or null when it cannot be made here.
 */
async function pairingCode(peer: Uint8Array): Promise<string | null> {
  const mine = await devicePublicKey();
  if (!mine) return null;
  try {
    return sasFromDigest(new Uint8Array(await crypto.subtle.digest("SHA-256", sasInput(mine, peer))));
  } catch {
    return null;
  }
}

/**
 * A `kesherai://connect?server=…` link opened by another app is never followed by itself: this shows a card with the
 * host and switches the app to that computer only when the person taps "Connect". Plain DOM (it can appear before or
 * outside the React tree); text only through `textContent`; the host wraps inside the box (390 px phone and desktop).
 * The same card exists in the Android launcher (apps/android/www/index.html), where the QR scan is the person's own tap.
 *
 * A link with `pk=` (the server's Ed25519 key) is a pairing (board ServerLinkConfirm): the card also shows the check
 * code made from both keys, and a scope choice, "Chat only" (the default) or "Full access for agents". Connect stays
 * off until the code is shown. A `pk` that is not a valid key refuses the link.
 *
 * @param link - The deep link as the app received it.
 * @param go - Switches to the checked server; called only after the tap, with the approved key and scope for a pairing.
 * @param reject - Called at once on "Cancel" (the caller closes the pairing socket, if it holds one).
 * @returns True when a card was shown, false when the link was refused or is not a server link.
 */
export function confirmServerLink(link: string, go: (server: string, pairing?: ApprovedPairing) => void, reject?: () => void): boolean {
  const r = serverFromDeepLink(link);
  if (!r.ok) return false;
  let pk: string | null = null;
  try {
    pk = new URL(link).searchParams.get("pk");
  } catch {
    return false;
  }
  const peer = pk === null ? null : parsePeerKey(pk);
  if (pk !== null && !peer) return false;
  const he = getLocale() === "he";
  document.getElementById("kesher-server-link")?.remove();
  const veil = document.createElement("div");
  veil.id = "kesher-server-link";
  veil.setAttribute("role", "alertdialog");
  veil.setAttribute("aria-modal", "true");
  veil.dir = he ? "rtl" : "ltr";
  veil.style.cssText = "position:fixed;inset:0;z-index:2147483000;display:flex;align-items:center;justify-content:center;padding:16px;box-sizing:border-box;background:rgba(0,0,0,.6)";
  const box = document.createElement("div");
  box.style.cssText = "box-sizing:border-box;width:100%;max-width:420px;max-height:100%;overflow:auto;padding:20px;border-radius:14px;background:var(--panel,#1b1b1f);color:var(--text,#fff);font:15px/1.5 system-ui,sans-serif;overflow-wrap:anywhere";
  const title = document.createElement("h2");
  title.textContent = serverLinkText("title", he);
  title.style.cssText = "margin:0 0 8px;font-size:18px";
  const body = document.createElement("p");
  body.textContent = serverLinkText("body", he, r.host);
  body.style.cssText = "margin:0 0 16px";
  const row = document.createElement("div");
  row.style.cssText = "display:flex;flex-wrap:wrap;gap:8px;justify-content:flex-end";
  const button = (label: string, onTap: () => void) => {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = label;
    b.style.cssText = "min-height:44px;padding:0 16px;border-radius:10px;border:1px solid currentColor;background:transparent;color:inherit;font:inherit";
    b.onclick = onTap;
    return b;
  };
  const cancel = button(serverLinkText("cancel", he), () => {
    veil.remove();
    reject?.();
  });
  let scope: PairScope = "chat";
  const connect = button(serverLinkText("connect", he), () => {
    veil.remove();
    go(r.server, pk && peer ? { peerKey: pk, scope } : undefined);
  });
  row.append(cancel, connect);
  box.append(title, body);
  if (pk && peer) {
    connect.disabled = true;
    const sasLabel = document.createElement("p");
    sasLabel.textContent = pairText("sas", he);
    sasLabel.style.cssText = "margin:0 0 4px";
    const code = document.createElement("p");
    code.dir = "ltr";
    code.textContent = "…";
    code.style.cssText = "margin:0 0 16px;font:600 28px/1.2 ui-monospace,monospace;letter-spacing:2px;text-align:center";
    void pairingCode(peer).then((sas) => {
      if (sas) {
        code.textContent = sas;
        connect.disabled = false;
      } else {
        code.textContent = pairText("sasFailed", he);
        code.style.font = "inherit";
      }
    });
    const fieldset = document.createElement("fieldset");
    fieldset.style.cssText = "margin:0 0 16px;padding:8px 12px;border:1px solid currentColor;border-radius:10px";
    const legend = document.createElement("legend");
    legend.textContent = pairText("scope", he);
    fieldset.append(legend);
    for (const value of ["chat", "agents"] as const) {
      const label = document.createElement("label");
      label.style.cssText = "display:flex;align-items:center;gap:8px;min-height:44px";
      const radio = document.createElement("input");
      radio.type = "radio";
      radio.name = "kesher-pair-scope";
      radio.value = value;
      radio.checked = value === scope;
      radio.onchange = () => {
        if (radio.checked) scope = value;
      };
      label.append(radio, document.createTextNode(pairText(value, he)));
      fieldset.append(label);
    }
    box.append(sasLabel, code, fieldset);
  }
  box.append(row);
  veil.append(box);
  document.body.append(veil);
  // The safe choice has the focus: an accidental Enter does not switch computers.
  cancel.focus();
  return true;
}
