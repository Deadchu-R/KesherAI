import json, os, sys, traceback
from importlib.resources import files
def answer(o):
    print("KESHER " + json.dumps(o, ensure_ascii=False), flush=True)
cfg = json.loads(sys.argv[1])
tts = nikud = None
vocab = set()
def load():
    global tts, nikud, vocab
    import torch
    from huggingface_hub import hf_hub_download
    from phonikud_onnx import Phonikud
    from f5_tts.api import F5TTS
    model, voc = cfg.get("model"), cfg.get("vocab")
    if not model:
        model = hf_hub_download(cfg["repo"], "model.safetensors")
    if not voc:
        voc = hf_hub_download(cfg["repo"], "vocab.txt")
    nk = None
    for repo, name in (("thewh1teagle/phonikud-onnx", "phonikud-1.0.int8.onnx"), ("Phonikud/phonikud-onnx", "phonikud-1.0.int8.onnx"), ("thewh1teagle/phonikud", "phonikud-onnx-1.0.int8.onnx")):
        try:
            nk = hf_hub_download(repo, name)
            break
        except Exception as e:
            print("phonikud:", repo, name, e, flush=True)
    if not nk:
        raise RuntimeError("The nikud model (Phonikud) could not be downloaded.")
    nikud = Phonikud(nk)
    vocab = set(open(voc, encoding="utf-8").read().splitlines())
    device = "cuda" if torch.cuda.is_available() else "cpu"
    try:
        tts = F5TTS(model="F5TTS_v1_Base", ckpt_file=model, vocab_file=voc, device=device)
    except torch.cuda.OutOfMemoryError:
        tts = F5TTS(model="F5TTS_v1_Base", ckpt_file=model, vocab_file=voc, device="cpu")
    print("LOADED", device, flush=True)
if cfg.get("prepare"):
    load()
    answer({"ok": True, "prepared": True})
    sys.exit(0)
for line in sys.stdin:
    try:
        r = json.loads(line)
    except Exception:
        continue
    try:
        if tts is None:
            load()
        text = nikud.add_diacritics(r["text"])
        text = "".join(c for c in text if c in vocab or c.isspace() or c in ".,!?;:-'\"")
        ref = r.get("ref") or str(files("f5_tts").joinpath("infer/examples/basic/basic_ref_en.wav"))
        ref_text = r.get("refText") if r.get("ref") else "Some call me nature, others call me mother nature."
        tts.infer(ref_file=ref, ref_text=ref_text or "", gen_text=text, speed=float(r.get("speed") or 1), file_wave=r["out"], remove_silence=False, show_info=lambda *a: None)
        answer({"id": r["id"], "ok": True})
    except Exception as e:
        traceback.print_exc()
        answer({"id": r.get("id"), "ok": False, "error": str(e)[:300]})
