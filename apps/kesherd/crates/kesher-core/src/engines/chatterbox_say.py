import json, sys, torch, torchaudio
from chatterbox.mtl_tts import ChatterboxMultilingualTTS
a = json.loads(open(sys.argv[1][1:], encoding="utf-8").read() if sys.argv[1].startswith("@") else sys.argv[1])
device = "cuda" if torch.cuda.is_available() else "cpu"
try:
    model = ChatterboxMultilingualTTS.from_pretrained(device=device)
except torch.cuda.OutOfMemoryError:
    device = "cpu"
    model = ChatterboxMultilingualTTS.from_pretrained(device="cpu")
# A script is spoken part by part (one model load), with a pause after each: a short one between sentences, a longer
# one where a paragraph ends (ElevenLabs Studio's paragraphs).
parts, pauses = a.get("parts") or [a["text"]], a.get("pauses") or [0]
out = []
for i, text in enumerate(parts):
    print("PART", i + 1, len(parts), flush=True)
    wav = model.generate(text, language_id=a["lang"], audio_prompt_path=a["voice"])
    out.append(wav)
    gap = int(model.sr * float(pauses[i] if i < len(pauses) else 0))
    if gap > 0 and i < len(parts) - 1:
        out.append(torch.zeros((wav.shape[0], gap), dtype=wav.dtype))
torchaudio.save(a["out"], torch.cat(out, dim=1), model.sr)
print("DONE", device)
