import { test } from "node:test";
import assert from "node:assert/strict";
import { isTextModelId, textModelsOnly } from "./text-models.js";

test("isTextModelId: chat and code models pass", () => {
  for (const id of [
    "gemini/models/gemini-2.5-flash",
    "gemini/gemini-2.5-flash-lite",
    "gemini/gemini-3-flash-preview",
    "mistral/devstral-small-latest",
    "nvidia-nim/qwen/qwen3-coder",
    "openrouter/qwen/qwen3-coder:free",
    "cloudflare-ai/@cf/qwen/qwen2.5-coder-32b-instruct",
    "opencode-go/mimo-v2.6-flash",
    "ghostcli/claude-opus-4-6",
    "zai/glm-4.7-flash",
    "openrouter/meta/llama-3.2-11b-vision-instruct:free",
  ]) assert.equal(isTextModelId(id), true, id);
});

test("isTextModelId: speech, audio, live, picture, video, embedding and other non-text models are refused", () => {
  for (const id of [
    "gemini/models/gemini-2.5-flash-preview-tts",
    "gemini/gemini-2.5-pro-preview-tts",
    "gemini/models/gemini-2.5-flash-native-audio-preview-09-2025",
    "gemini/models/gemini-live-2.5-flash-preview",
    "gemini/gemini-2.5-flash-image",
    "gemini/gemini-2.0-flash-preview-image-generation",
    "gemini/imagen-4.0-generate-001",
    "gemini/veo-3.0-generate-001",
    "gemini/gemini-embedding-001",
    "gemini/text-embedding-004",
    "gemini/aqa",
    "mistral/mistral-embed",
    "mistral/mistral-ocr-latest",
    "mistral/mistral-moderation-latest",
    "nvidia-nim/nvidia/nv-embedqa-e5-v5",
    "nvidia-nim/nvidia/llama-3.2-nv-rerankqa-1b-v2",
    "nvidia-nim/meta/llama-guard-4-12b",
    "openrouter/openai/gpt-4o-mini-tts",
    "openrouter/openai/gpt-4o-transcribe",
    "openrouter/openai/gpt-realtime",
    "cloudflare-ai/@cf/openai/whisper-large-v3-turbo",
    "cloudflare-ai/@cf/myshell-ai/melotts",
    "cloudflare-ai/@cf/black-forest-labs/flux-1-schnell",
    "",
  ]) assert.equal(isTextModelId(id), false, id);
});

test("textModelsOnly keeps the order of the text models", () => {
  assert.deepEqual(textModelsOnly(["gemini/models/gemini-2.5-flash-preview-tts", "gemini/models/gemini-2.5-flash", "gemini/gemini-embedding-001", "gemini/gemini-2.5-flash-lite"]), ["gemini/models/gemini-2.5-flash", "gemini/gemini-2.5-flash-lite"]);
});

test("isTextModelId: base (not instruction-tuned) models are refused, instruct ones pass", () => {
  for (const id of ["nvidia-nim/bigcode/starcoder2-15b", "nvidia-nim/meta/llama-3.1-8b-base", "huggingface/google/gemma-2-9b-pt"]) assert.equal(isTextModelId(id), false, id);
  for (const id of ["nvidia-nim/meta/llama-3.1-8b-instruct", "ghostcli/gpt-5", "mistral/codestral-latest", "openrouter/google/gemma-3-27b-it:free", "foo/database-chat"]) assert.equal(isTextModelId(id), true, id);
});
