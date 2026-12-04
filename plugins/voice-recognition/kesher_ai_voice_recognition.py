"""
KesherAI's voice recognition layer for integrations.

Turns a WAV recording into text through the KesherAI server's speech-to-text API
(`POST /api/speech/transcribe`), which runs the local whisper.cpp model or a cloud
recognizer, whichever the server is set to. Nothing is sent anywhere but the server
on this computer.

The server address and its token come from the environment (KESHERAI_URL,
KESHERAI_TOKEN) or from the command line, so no key ever lives in this file.

Usage:
    from kesher_ai_voice_recognition import recognize_speech

    text = recognize_speech("recording.wav", language="he")
"""
import argparse
import json
import os
import sys
from pathlib import Path

import requests

#: The server's address; a KesherAI server listens on this port on this computer.
DEFAULT_BASE_URL = os.environ.get("KESHERAI_URL", "http://127.0.0.1:7420")
#: Where a WAV recording becomes text (see packages/core/src/routes/speech.ts).
TRANSCRIBE_PATH = "/api/speech/transcribe"
#: Where the speech-to-text engine's state is read (ready, needs setup).
STATUS_PATH = "/api/speech/stt"
REQUEST_TIMEOUT_SECONDS = 120


class VoiceRecognitionError(RuntimeError):
    """Raised when KesherAI's voice recognition cannot produce text (no setup, bad WAV, server down)."""


def _headers(token: str) -> dict:
    """The request headers for KesherAI's API: the WAV's content type and the access token as a bearer."""
    headers = {"content-type": "audio/wav"}
    if token:
        headers["authorization"] = f"Bearer {token}"
    return headers


def _token(given: str | None) -> str:
    """The access token to send: an explicit one, or KESHERAI_TOKEN from the environment."""
    return given or os.environ.get("KESHERAI_TOKEN", "")


def recognition_status(base_url: str = DEFAULT_BASE_URL, token: str | None = None) -> dict:
    """
    Ask KesherAI whether voice recognition is ready.

    @param base_url: The server's address (default: KESHERAI_URL or the local port).
    @param token: The access token (default: KESHERAI_TOKEN).
    @returns The engine's state: ready, its model, or that it needs setup.
    """
    try:
        res = requests.get(
            f"{base_url.rstrip('/')}{STATUS_PATH}",
            headers={"authorization": f"Bearer {_token(token)}"} if _token(token) else {},
            timeout=10,
        )
    except requests.RequestException as err:
        raise VoiceRecognitionError(f"Cannot reach KesherAI at {base_url}: {err}") from err
    res.raise_for_status()
    return res.json()


def recognize_speech(
    wav_path: str | Path,
    language: str | None = None,
    app: str | None = None,
    base_url: str = DEFAULT_BASE_URL,
    token: str | None = None,
) -> str:
    """
    Turn a WAV recording into text with KesherAI's voice recognition.

    @param wav_path: The WAV file to transcribe (16 kHz mono works best).
    @param language: Force a language ("he", "en"); None lets the server detect it.
    @param app: The app's language ("he" | "en"), the default of "my languages" when detecting.
    @param base_url: The server's address (default: KESHERAI_URL or the local port).
    @param token: The access token (default: KESHERAI_TOKEN).
    @returns The recognized text.
    @raises VoiceRecognitionError: The file is missing, the server is unreachable, or recognition is not set up.
    """
    path = Path(wav_path)
    if not path.is_file():
        raise VoiceRecognitionError(f"No such recording: {path}")
    params = {}
    if language:
        params["lang"] = language
    if app:
        params["app"] = app
    url = f"{base_url.rstrip('/')}{TRANSCRIBE_PATH}"
    try:
        res = requests.post(
            url,
            params=params or None,
            data=path.read_bytes(),
            headers=_headers(_token(token)),
            timeout=REQUEST_TIMEOUT_SECONDS,
        )
    except requests.RequestException as err:
        raise VoiceRecognitionError(f"Cannot reach KesherAI at {base_url}: {err}") from err
    if res.status_code == 409:
        raise VoiceRecognitionError(
            "Voice recognition needs setup: open KesherAI → Settings → Speech and set up speech to text."
        )
    if res.status_code >= 400:
        try:
            detail = res.json().get("error", res.text)
        except ValueError:
            detail = res.text
        raise VoiceRecognitionError(f"Recognition failed ({res.status_code}): {detail}")
    body = res.json()
    return body.get("text", "") if isinstance(body, dict) else str(body)


def main(argv: list[str] | None = None) -> int:
    """Command line: transcribe one WAV file and print the text (or the error)."""
    p = argparse.ArgumentParser(description="KesherAI voice recognition: a WAV file in, text out.")
    p.add_argument("wav", nargs="?", help="the WAV recording to transcribe")
    p.add_argument("--lang", default=None, help="force a language (he, en); default: detected")
    p.add_argument("--app", default=None, help="the app's language (he, en)")
    p.add_argument("--url", default=DEFAULT_BASE_URL, help="KesherAI's address")
    p.add_argument("--token", default=None, help="access token (or KESHERAI_TOKEN)")
    p.add_argument("--status", action="store_true", help="only print whether recognition is ready")
    args = p.parse_args(argv)
    try:
        if args.status:
            print(json.dumps(recognition_status(args.url, args.token), ensure_ascii=False, indent=2))
        elif args.wav:
            print(recognize_speech(args.wav, args.lang, args.app, args.url, args.token))
        else:
            p.error("give a WAV file, or --status")
    except VoiceRecognitionError as err:
        print(f"error: {err}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
