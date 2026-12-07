/**
 * Public keys that verify the signed manifest of "update in parts" (core-<ver>.zip, ui-<ver>.zip).
 * Raw 32-byte Ed25519 public keys, base64. The matching private key is the GitHub secret PARTS_SIGNING_KEY
 * (never in git). The updater accepts a manifest signed by any key in this list, so a key can be rotated by
 * adding the new one first and removing the old one in a later release.
 */
export const PARTS_PUBLIC_KEYS: readonly string[] = ["NnwW8iYesMvb7czTzjIItdi+FFfMfjWRPDMBVZ0K6hQ="];
