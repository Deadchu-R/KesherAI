import { isRemote } from "../api";

/**
 * Fingerprint / face confirm for "Allow once" on the phone (WebAuthn platform authenticator: Android BiometricPrompt,
 * iOS Face ID / Touch ID; the device falls back to its own PIN when there is no biometric). It is a check on this phone
 * only: nothing is sent to the computer, and the number match is not used. Only when the phone is connected to a
 * computer (remote) and the switch for that risk level is on.
 */

const KEY_HIGH = "kesher.biometric.high";
const KEY_MEDIUM = "kesher.biometric.medium";
const CRED = "kesher.biometric.cred";

/** The settings switch for a risk level: high is on by default, medium is off. */
export function biometricSetting(level: "high" | "medium"): boolean {
  try {
    const v = localStorage.getItem(level === "high" ? KEY_HIGH : KEY_MEDIUM);
    return v === null ? level === "high" : v === "1";
  } catch {
    return level === "high";
  }
}

/** Saves the settings switch for a risk level. */
export function setBiometricSetting(level: "high" | "medium", on: boolean): void {
  try {
    localStorage.setItem(level === "high" ? KEY_HIGH : KEY_MEDIUM, on ? "1" : "0");
  } catch {
    /* private mode: the default stays */
  }
}

/** Whether this browser can ask the phone to unlock (needs a secure page and a platform authenticator). */
export async function biometricAvailable(): Promise<boolean> {
  try {
    if (!window.isSecureContext || !window.PublicKeyCredential) return false;
    return await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();
  } catch {
    return false;
  }
}

const bytes = (n: number) => crypto.getRandomValues(new Uint8Array(n));
const toB64 = (b: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(b)));
const fromB64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function enroll(): Promise<void> {
  const made = (await navigator.credentials.create({
    publicKey: {
      challenge: bytes(32),
      rp: { name: "KesherAI" },
      user: { id: bytes(16), name: "phone", displayName: "KesherAI phone" },
      pubKeyCredParams: [{ type: "public-key", alg: -7 }, { type: "public-key", alg: -257 }],
      authenticatorSelection: { authenticatorAttachment: "platform", userVerification: "required", residentKey: "discouraged" },
      timeout: 60000,
    },
  })) as PublicKeyCredential | null;
  if (!made) throw new Error("no credential");
  localStorage.setItem(CRED, toB64(made.rawId));
}

/**
 * Asks the phone to unlock before an approval.
 *
 * @param risk - The ask's risk level; only "high" and "medium" can need it.
 * @returns True when the press may go on (unlocked, not needed, or the phone cannot do it); false when the user
 *   cancelled or failed the unlock (the ask stays open).
 */
export async function confirmBiometric(risk: "high" | "medium" | "low"): Promise<boolean> {
  if (!isRemote() || risk === "low" || !biometricSetting(risk)) return true;
  if (!(await biometricAvailable())) return true;
  try {
    if (!localStorage.getItem(CRED)) await enroll();
    const id = localStorage.getItem(CRED);
    if (!id) return false;
    const got = await navigator.credentials.get({
      publicKey: { challenge: bytes(32), allowCredentials: [{ type: "public-key", id: fromB64(id) }], userVerification: "required", timeout: 60000 },
    });
    return !!got;
  } catch {
    return false;
  }
}
