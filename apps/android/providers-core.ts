/**
 * The rules for the providers the PC lends the phone (packages/shared/src/phone-providers.ts), bundled into
 * www/vendor/providers.js by scripts/vendor.mjs. A classic script: it sets `kesherProviders` on the page, so local.html
 * merges, migrates and reads the stored lists exactly as the tests check.
 */
import { adoptPcProviders, askWithCurrentKey, followKeyRedirect, keyRefusedText, mergeProviders, migrateLegacyProviders, ownToStore, parseStoredProviders, parseStoredSnapshot, sameKeyService, unconfirmedPcProviders } from "../../packages/shared/src/phone-providers.ts";

(globalThis as unknown as { kesherProviders: unknown }).kesherProviders = { adoptPcProviders, askWithCurrentKey, followKeyRedirect, keyRefusedText, mergeProviders, migrateLegacyProviders, ownToStore, parseStoredProviders, parseStoredSnapshot, sameKeyService, unconfirmedPcProviders };
