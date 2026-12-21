# Kokoro Hebrew runtime

Settings → Speech offers Kokoro Hebrew for non-commercial use. A user must select the voice explicitly after the
runtime is provisioned on the computer that hosts KesherAI.

Provision the following files in the KesherAI data directory.

```text
engines/kokoro-hebrew/
  venv/                  Python environment with phonikud-onnx and the renderer's dependencies
  phonikud.int8.onnx      Phonikud ONNX model
  renderer.py             Local adapter for the upstream Kokoro Hebrew inference implementation
  saspeech/               Local avris/kokoro-hebrew-saspeech model and associated assets
```

The adapter must implement `load(model_id, weights_dir)`. KesherAI passes `avris/kokoro-hebrew-saspeech` and the
absolute directory of the local assets. Return a callable that accepts one Phonikud-vowelized Hebrew segment and
returns a complete RIFF/WAVE file as bytes. KesherAI loads the adapter once per utterance and sends each completed
WAV to the listener. Runtime provisioning and the upstream adapter are pending.

On a connected phone, reload Settings → Speech after provisioning, select Kokoro Hebrew, and tap **Try the Hebrew
voice**. Check that “שלום, ככה נשמע הקול העברי שלי.” plays through the phone. Read a longer Hebrew message and tap
stop during playback to check cancellation.
