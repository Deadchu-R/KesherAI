/**
 * The phone's built-in model rules (packages/shared/src/phone-model.ts), bundled into www/vendor/phone-model.js by
 * scripts/vendor.mjs. A classic script: it sets `kesherPhoneModel` on the page, so local.html decides when the phone
 * model answers, builds its prompts and sums up the measuring screen exactly like the hub's Tasks chat does.
 */
import { basicDigest, basicTidy, BENCH_PROMPTS, benchSummary, notificationDigestPrompt, parseDigestNotes, parseIncomingNotes, parsePhoneModelUse, phoneAddTaskAnswer, phoneAddTaskCommand, phoneBoardAnswer, phoneBoardCommand, phoneChatCommand, phoneModelState, phonePrompt, phoneUseCommand, PHONE_MODEL_USE_KEY, readDigest, readTranslation, readVoiceNote, shouldUsePhoneModel, translateDirection, translatePrompt, TRANSLATE_CHARS, VOICE_NOTE_CHARS, voiceNotePrompt } from "../../packages/shared/src/phone-model.ts";

(globalThis as unknown as { kesherPhoneModel: unknown }).kesherPhoneModel = { basicDigest, basicTidy, BENCH_PROMPTS, benchSummary, notificationDigestPrompt, parseDigestNotes, parseIncomingNotes, parsePhoneModelUse, phoneAddTaskAnswer, phoneAddTaskCommand, phoneBoardAnswer, phoneBoardCommand, phoneChatCommand, phoneModelState, phonePrompt, phoneUseCommand, PHONE_MODEL_USE_KEY, readDigest, readTranslation, readVoiceNote, shouldUsePhoneModel, translateDirection, translatePrompt, TRANSLATE_CHARS, VOICE_NOTE_CHARS, voiceNotePrompt };
