import base64
import io
import json
import re
import urllib.parse
import urllib.request
import unicodedata
import wave
from pathlib import Path, PurePosixPath

PIPER_MANIFEST_URL = "https://huggingface.co/rhasspy/piper-voices/raw/main/voices.json"
PIPER_FILES_URL = "https://huggingface.co/rhasspy/piper-voices/resolve/main/"


def _download(url, destination, progress=None):
    destination = Path(destination)
    destination.parent.mkdir(parents=True, exist_ok=True)
    if destination.is_file() and destination.stat().st_size:
        return destination
    temporary = destination.with_suffix(destination.suffix + ".part")
    request = urllib.request.Request(url, headers={"User-Agent": "MorioBook/1.0"})
    try:
        with urllib.request.urlopen(request, timeout=60) as response, temporary.open("wb") as output:
            total = int(response.headers.get("Content-Length") or 0)
            downloaded = 0
            while chunk := response.read(1024 * 1024):
                output.write(chunk)
                downloaded += len(chunk)
                if progress:
                    progress(downloaded, total)
        temporary.replace(destination)
        return destination
    except Exception:
        temporary.unlink(missing_ok=True)
        raise


def _catalog(models_root):
    root = Path(models_root) / "piper"
    manifest_path = root / "voices.json"
    if not manifest_path.exists():
        _download(PIPER_MANIFEST_URL, manifest_path)
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    voices = {}
    for voice_id, voice in manifest.items():
        if not isinstance(voice_id, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,100}", voice_id) or not isinstance(voice, dict):
            continue
        language = voice.get("language") or {}
        code = str(language.get("family") or language.get("code", "").split("_")[0]).lower()
        locale = str(language.get("code") or code)
        files = voice.get("files") or {}
        model = next((file for file in files if isinstance(file, str) and file.endswith(".onnx")), None)
        config = next((file for file in files if isinstance(file, str) and file.endswith(".onnx.json")), None)
        if not re.fullmatch(r"[a-z]{2,3}", code) or not model or not config:
            continue
        if any(chr(92) in file or PurePosixPath(file).is_absolute() or ".." in PurePosixPath(file).parts for file in (model, config)):
            continue
        voices[voice_id] = {
            "id": voice_id,
            "code": code,
            "locale": locale,
            "languageName": str(language.get("name_english") or PIPER_LANGUAGE_NAMES.get(code, code.upper())),
            "name": str(voice.get("name") or voice_id),
            "quality": str(voice.get("quality") or "unknown"),
            "model": model,
            "config": config,
        }
    return voices


PIPER_LANGUAGE_NAMES = {
    "ar": "Arabic", "ca": "Catalan", "cs": "Czech", "da": "Danish", "de": "German",
    "el": "Greek", "en": "English", "es": "Spanish", "fa": "Persian", "fi": "Finnish", "fr": "French",
    "hu": "Hungarian", "is": "Icelandic", "it": "Italian", "ka": "Georgian", "kk": "Kazakh",
    "ne": "Nepali", "nl": "Dutch", "no": "Norwegian", "pl": "Polish", "pt": "Portuguese",
    "ro": "Romanian", "ru": "Russian", "sk": "Slovak", "sr": "Serbian", "sv": "Swedish",
    "sw": "Swahili", "tr": "Turkish", "uk": "Ukrainian", "vi": "Vietnamese", "zh": "Chinese",
}


def _voice_installed(voice, models_root):
    root = Path(models_root) / "piper" / voice["id"]
    return (root / Path(voice["model"]).name).is_file() and (root / Path(voice["config"]).name).is_file()


def list_piper_voices(models_root):
    voices = []
    for voice in sorted(_catalog(models_root).values(), key=lambda item: (item["code"], item["id"])):
        voices.append({**{key: value for key, value in voice.items() if key not in ("model", "config")}, "installed": _voice_installed(voice, models_root)})
    return voices


def _resolve_voice(models_root, language, voice_id=None):
    catalog = _catalog(models_root)
    if voice_id is not None:
        if not isinstance(voice_id, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,100}", voice_id):
            raise ValueError("Invalid voice selection.")
        voice = catalog.get(voice_id)
        if not voice or voice["code"] != language:
            raise ValueError("Selected voice does not match the requested language.")
        return voice
    available = [voice for voice in catalog.values() if voice["code"] == language]
    quality_rank = {"x_low": 0, "low": 1, "medium": 2, "high": 3}
    available.sort(key=lambda voice: (
        language == "fa" and "ganji" not in f"{voice['id']} {voice['name']}".lower(),
        -quality_rank.get(voice["quality"].strip().lower(), 0),
        not _voice_installed(voice, models_root),
        voice["id"],
    ))
    if not available:
        raise ValueError("No voice is available for this language.")
    return available[0]


def download_piper_voice(voice_id, models_root, progress=None):
    if not isinstance(voice_id, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,100}", voice_id):
        raise ValueError("Invalid voice selection.")
    voice = _catalog(models_root).get(voice_id)
    if not voice:
        raise ValueError("No voice is available for this selection.")
    root = Path(models_root) / "piper" / voice["id"]
    _download(PIPER_FILES_URL + urllib.parse.quote(voice["model"], safe="/"), root / Path(voice["model"]).name, progress)
    _download(PIPER_FILES_URL + urllib.parse.quote(voice["config"], safe="/"), root / Path(voice["config"]).name, progress)


def synthesize_speech(text, language, speed, models_root, voice_id=None):
    if not isinstance(text, str):
        raise ValueError("Speech text must be 1–12000 characters.")
    text = "".join(character for character in text if not 0xD800 <= ord(character) <= 0xDFFF)
    text = unicodedata.normalize("NFKC", text)
    if not text.strip() or len(text) > 12000:
        raise ValueError("Speech text must be 1–12000 characters.")
    if not isinstance(language, str) or not re.fullmatch(r"[a-z]{2,3}", language):
        raise ValueError("Invalid speech language.")
    speed = float(speed)
    if not 0.5 <= speed <= 2:
        raise ValueError("Speech rate must be between 0.5 and 2.")
    voice = _resolve_voice(models_root, language, voice_id)
    root = Path(models_root) / "piper" / voice["id"]
    model_path = _download(PIPER_FILES_URL + urllib.parse.quote(voice["model"], safe="/"), root / Path(voice["model"]).name)
    _download(PIPER_FILES_URL + urllib.parse.quote(voice["config"], safe="/"), root / Path(voice["config"]).name)
    from piper_tts import PiperVoice, SynthesisConfig
    output = io.BytesIO()
    voice_engine = PiperVoice.load(str(model_path))
    with wave.open(output, "wb") as wav_output:
        voice_engine.synthesize_wav(text, wav_output, syn_config=SynthesisConfig(length_scale=1.0 / speed, sentence_silence=0.12))
    audio = output.getvalue()
    if len(audio) > 64_000_000:
        raise ValueError("Speech output is too long; use shorter text.")
    return {"audioBase64": base64.b64encode(audio).decode("ascii"), "mimeType": "audio/wav"}
