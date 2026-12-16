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
    for key, voice in manifest.items():
        if not isinstance(key, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,100}", key) or not isinstance(voice, dict):
            continue
        language = voice.get("language") or {}
        code = str(language.get("family") or language.get("code", "").split("_")[0]).lower()
        files = voice.get("files") or {}
        model = next((file for file in files if file.endswith(".onnx")), None)
        config = next((file for file in files if file.endswith(".onnx.json")), None)
        if voice.get("quality") != "medium" or not code or code == "fa" or not model or not config:
            continue
        if any(not isinstance(file, str) or chr(92) in file or PurePosixPath(file).is_absolute() or ".." in PurePosixPath(file).parts for file in (model, config)):
            continue
        if code not in voices:
            voices[code] = {"key": key, "model": model, "config": config}
    return voices


PIPER_LANGUAGE_NAMES = {
    "ar": "عربی", "ca": "کاتالان", "cs": "چکی", "da": "دانمارکی", "de": "آلمانی",
    "el": "یونانی", "en": "انگلیسی", "es": "اسپانیایی", "fi": "فنلاندی", "fr": "فرانسوی",
    "hu": "مجاری", "is": "ایسلندی", "it": "ایتالیایی", "ka": "گرجی", "kk": "قزاقی",
    "ne": "نپالی", "nl": "هلندی", "no": "نروژی", "pl": "لهستانی", "pt": "پرتغالی",
    "ro": "رومانیایی", "ru": "روسی", "sk": "اسلواکی", "sr": "صربی", "sv": "سوئدی",
    "sw": "سواحیلی", "tr": "ترکی", "uk": "اوکراینی", "vi": "ویتنامی", "zh": "چینی",
}


def list_piper_languages(models_root):
    installed_root = Path(models_root) / "piper"
    languages = []
    for code, voice in sorted(_catalog(models_root).items()):
        model_path = installed_root / voice["key"] / Path(voice["model"]).name
        config_path = installed_root / voice["key"] / Path(voice["config"]).name
        languages.append({
            "code": code,
            "name": PIPER_LANGUAGE_NAMES.get(code, code.upper()),
            "installed": model_path.is_file() and config_path.is_file(),
        })
    return languages


def download_piper_language(language, models_root, progress=None):
    if not isinstance(language, str) or not re.fullmatch(r"[a-z]{2,3}", language):
        raise ValueError("زبان انتخاب‌شده برای Piper معتبر نیست.")
    voice = _catalog(models_root).get(language)
    if not voice:
        raise ValueError("برای این زبان مدل Piper با کیفیت متوسط موجود نیست.")
    root = Path(models_root) / "piper" / voice["key"]
    _download(PIPER_FILES_URL + urllib.parse.quote(voice["model"], safe="/"), root / Path(voice["model"]).name, progress)
    _download(PIPER_FILES_URL + urllib.parse.quote(voice["config"], safe="/"), root / Path(voice["config"]).name, progress)


def synthesize_speech(text, language, speed, models_root):
    if not isinstance(text, str):
        raise ValueError("متن گفتار باید بین ۱ تا ۱۲۰۰۰ نویسه باشد.")
    text = "".join(character for character in text if not 0xD800 <= ord(character) <= 0xDFFF)
    text = unicodedata.normalize("NFKC", text)
    if not text.strip() or len(text) > 12000:
        raise ValueError("متن گفتار باید بین ۱ تا ۱۲۰۰۰ نویسه باشد.")
    if not isinstance(language, str) or not re.fullmatch(r"[a-z]{2,3}", language):
        raise ValueError("زبان گفتار معتبر نیست.")
    speed = float(speed)
    if not 0.5 <= speed <= 2:
        raise ValueError("سرعت گفتار باید بین ۰٫۵ تا ۲ باشد.")
    voice = _catalog(models_root).get(language)
    if not voice:
        raise ValueError("برای این زبان مدل Piper با کیفیت متوسط موجود نیست.")
    root = Path(models_root) / "piper" / voice["key"]
    model_path = _download(PIPER_FILES_URL + urllib.parse.quote(voice["model"], safe="/"), root / Path(voice["model"]).name)
    _download(PIPER_FILES_URL + urllib.parse.quote(voice["config"], safe="/"), root / Path(voice["config"]).name)
    from piper_tts import PiperVoice, SynthesisConfig
    output = io.BytesIO()
    voice_engine = PiperVoice.load(str(model_path))
    with wave.open(output, "wb") as wav_output:
        voice_engine.synthesize_wav(text, wav_output, syn_config=SynthesisConfig(length_scale=1.0 / speed, sentence_silence=0.12))
    audio = output.getvalue()
    if len(audio) > 64_000_000:
        raise ValueError("خروجی گفتار بیش از حد طولانی است؛ متن را کوتاه‌تر کنید.")
    return {"audioBase64": base64.b64encode(audio).decode("ascii"), "mimeType": "audio/wav"}
