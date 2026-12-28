import { createHash } from "node:crypto";

/** RSA public numbers as big-endian bytes. */
export interface PublicNumbers {
  modulus: Buffer;
  exponent: Buffer;
}

/** Strips leading zero bytes, as the Android TV remote v2 pairing secret does. */
export function trimZeros(bytes: Buffer): Buffer {
  let i = 0;
  while (i < bytes.length - 1 && bytes[i] === 0) i++;
  return bytes.subarray(i);
}

/** The nonce is the last 4 hex characters of the 6-character PIN, as 2 bytes. */
export function pinNonce(pin: string): Buffer {
  if (!/^[0-9a-fA-F]{6}$/.test(pin)) throw new Error("PIN must be 6 hex characters");
  return Buffer.from(pin.slice(2), "hex");
}

/** SHA-256 over client modulus, client exponent, server modulus, server exponent, nonce. */
export function pairingSecret(client: PublicNumbers, server: PublicNumbers, pin: string): Buffer {
  const h = createHash("sha256");
  h.update(trimZeros(client.modulus));
  h.update(trimZeros(client.exponent));
  h.update(trimZeros(server.modulus));
  h.update(trimZeros(server.exponent));
  h.update(pinNonce(pin));
  return h.digest();
}

/** True when the PIN's first byte equals the first byte of the secret (the TV's check). */
export function pinMatchesSecret(secret: Buffer, pin: string): boolean {
  return secret.length === 32 && secret[0] === Buffer.from(pin.slice(0, 2), "hex")[0];
}
