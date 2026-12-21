/**
 * The rules for the providers the PC lends the phone (packages/shared/src/phone-providers.ts), bundled into
 * www/vendor/providers.js by scripts/vendor.mjs. A classic script: it sets `kesherProviders` on the page, so local.html
 * merges, migrates and reads the stored lists exactly as the tests check.
 */
import { mergeProviders, migrateLegacyProviders, parseStoredProviders, parseStoredSnapshot, unconfirmedPcProviders } from "../../packages/shared/src/phone-providers.ts";

(globalThis as unknown as { kesherProviders: unknown }).kesherProviders = { mergeProviders, migrateLegacyProviders, parseStoredProviders, parseStoredSnapshot, unconfirmedPcProviders };
