import base64
import io
import json
import re
import urllib.parse
from pathlib import PurePosixPath
import urllib.request
import unicodedata
import wave
from pathlib import Path

import numpy as np

PIPER_MANIFEST_URL = "https://huggingface.co/rhasspy/piper-voices/raw/main/voices.json"
PIPER_FILES_URL = "https://huggingface.co/rhasspy/piper-voices/resolve/main/"
TINY_ASSETS = {
    "tiny-ava-v2.onnx": "https://huggingface.co/mehdi-hf/tiny-ava/resolve/main/onnx/tiny-ava-v2.onnx?download=true",
    "g2p_encoder.onnx": "https://raw.githubusercontent.com/mallahyari/tiny-ava/main/demo/assets/g2p/g2p_encoder.onnx",
    "g2p_decoder.onnx": "https://raw.githubusercontent.com/mallahyari/tiny-ava/main/demo/assets/g2p/g2p_decoder.onnx",
    "lexicon_en.tsv": "https://raw.githubusercontent.com/mallahyari/tiny-ava/main/demo/assets/lexicon_en.tsv",
}

_SYMBOLS = [
    " ", " ", " ", " ", " ", ",", ".", "?", "!", ";", ":", '"', "'", "(", ")", "—", "…",
    "p", "b", "t", "d", "k", "ɡ", "f", "v", "θ", "ð", "s", "z", "ʃ", "ʒ", "h", "m", "n", "ŋ", "l", "ɹ", "j", "w", "tʃ", "dʒ", "ɾ", "ʔ", "q", "x", "r",
    "ə", "ɐ", "ɚ", "ᵻ", "ɪ", "i", "iː", "ɛ", "æ", "ʌ", "ɑː", "ɔ", "ɔː", "ʊ", "uː", "ɜː", "eɪ", "aɪ", "ɔɪ", "oʊ", "aʊ", "iə", "oː", "ɑːɹ", "ɔːɹ", "oːɹ", "ɪɹ", "ɛɹ", "ʊɹ", "aɪɚ", "aɪə", "əl", "n̩", "a", "e", "o", "u", "ɑ",
]
_SYMBOL_IDS = {symbol: index for index, symbol in enumerate(_SYMBOLS)}
_PHONE_SET = set(_SYMBOLS[17:])
_VOWELS = set(_SYMBOLS[46:])
_REPR1_TO_IPA = {
    "a": "a", "A": "ɑ", "e": "e", "o": "o", "i": "i", "u": "u", "p": "p", "b": "b", "t": "t", "d": "d", "k": "k", "g": "ɡ", "q": "q", "?": "ʔ", "f": "f", "v": "v", "s": "s", "z": "z", "S": "ʃ", "Z": "ʒ", ";": "ʒ", "x": "x", "h": "h", "C": "tʃ", "j": "dʒ", "m": "m", "n": "n", "l": "l", "r": "r", "y": "j",
}
_CHAR_MAP = str.maketrans({"ي": "ی", "ى": "ی", "ك": "ک", "ة": "ه", "ۀ": "ه", "أ": "ا", "إ": "ا", "ٱ": "ا", "ـ": "", "،": ",", "؟": "?", "؛": ";", "«": '"', "»": '"', "‘": "'", "’": "'", "“": '"', "”": '"', "–": "—", "―": "—"})


def _download(url, destination, progress=None, language="", total_hint=0):
    destination = Path(destination)
    destination.parent.mkdir(parents=True, exist_ok=True)
    if destination.exists() and destination.stat().st_size:
        return destination.stat().st_size
    temporary = destination.with_suffix(destination.suffix + ".part")
    request = urllib.request.Request(url, headers={"User-Agent": "MorioBook/1.0"})
    try:
        with urllib.request.urlopen(request, timeout=45) as response, temporary.open("wb") as output:
            total = int(response.headers.get("Content-Length", "0")) or total_hint
            downloaded = 0
            while True:
                chunk = response.read(1024 * 1024)
                if not chunk:
                    break
                output.write(chunk)
                downloaded += len(chunk)
                if progress:
                    progress(language, downloaded, total)
        temporary.replace(destination)
        return destination.stat().st_size
    except Exception:
        temporary.unlink(missing_ok=True)
        raise


def _manifest(models_root, force=False):
    cache = Path(models_root) / "piper" / "voices.json"
    if not force and cache.exists():
        try:
            return json.loads(cache.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            pass
    cache.parent.mkdir(parents=True, exist_ok=True)
    try:
        _download(PIPER_MANIFEST_URL, cache)
    except Exception:
        if cache.exists():
            return json.loads(cache.read_text(encoding="utf-8"))
        raise RuntimeError("فهرست مدل‌های Piper در دسترس نیست؛ اتصال اینترنت را بررسی کنید.")
    return json.loads(cache.read_text(encoding="utf-8"))


def _safe_manifest_path(value):
    if not isinstance(value, str) or not value or chr(92) in value:
        return False
    path = PurePosixPath(value)
    return not path.is_absolute() and all(part not in ("", ".", "..") for part in path.parts)


def _model_catalog(models_root):
    manifest = _manifest(models_root)
    chosen = {}
    for key, voice in manifest.items():
        if not isinstance(key, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,100}", key) or voice.get("quality") != "medium":
            continue
        language = voice.get("language") or {}
        family = str(language.get("family") or language.get("code", "").split("_")[0]).lower()
        if not family:
            continue
        model_files = voice.get("files") or {}
        model_entry = next(((name, meta) for name, meta in model_files.items() if name.endswith(".onnx")), None)
        config_entry = next((name for name in model_files if name.endswith(".onnx.json")), None)
        if not model_entry or not config_entry:
            continue
        model_path, model_meta = model_entry
        if not _safe_manifest_path(model_path) or not _safe_manifest_path(config_entry):
            continue
        record = {
            "code": family,
            "modelKey": key,
            "label": "{} · {}".format(language.get("name_native") or language.get("name_english") or family, language.get("code", "")),
            "modelPath": model_path,
            "configPath": config_entry,
            "modelSize": int(model_meta.get("size_bytes") or 0),
            "configSize": int((model_files.get(config_entry) or {}).get("size_bytes") or 0),
        }
        previous = chosen.get(family)
        if previous is None or (language.get("code", "").lower().startswith(family + "_")):
            chosen[family] = record
    return chosen


def speech_languages(models_root):
    root = Path(models_root)
    try:
        piper = _model_catalog(root)
    except Exception:
        piper = {}
    output = []
    tiny_root = root / "tiny-ava"
    tiny_ready = all((tiny_root / name).is_file() for name in TINY_ASSETS)
    if "fa" not in piper:
        output.append({"code": "fa", "label": "فارسی · پریسا", "modelKey": "tiny-ava-v2", "installed": tiny_ready, "downloadSize": 48_000_000, "engine": "tiny-ava"})
    for code, voice in sorted(piper.items(), key=lambda item: item[1]["label"].casefold()):
        voice_root = root / "piper" / voice["modelKey"]
        installed = (voice_root / Path(voice["modelPath"]).name).is_file() and (voice_root / Path(voice["configPath"]).name).is_file()
        output.append({"code": code, "label": voice["label"], "modelKey": voice["modelKey"], "installed": installed, "downloadSize": voice["modelSize"] + voice["configSize"], "engine": "piper"})
    return output


def download_speech_model(language, models_root, progress=None):
    if not isinstance(language, str) or not re.fullmatch(r"[a-z]{2,3}", language):
        raise ValueError("کد زبان گفتار معتبر نیست.")
    root = Path(models_root)
    try:
        voice = _model_catalog(root).get(language)
    except Exception:
        if language != "fa":
            raise
        voice = None
    if not voice and language == "fa":
        target = root / "tiny-ava"
        total = sum(_download(url, target / name, progress=progress, language=language) for name, url in TINY_ASSETS.items())
        (target / "ATTRIBUTION.txt").write_text("Powered by tiny-ava (Mehdi Allahyari / OncillaAI) — https://huggingface.co/mehdi-hf/tiny-ava — model weights CC BY 4.0.\n", encoding="utf-8")
        return {"installed": True, "language": language, "downloadSize": total}
    if not voice:
        raise ValueError("برای این زبان مدل Piper با کیفیت medium موجود نیست.")
    voice_root = root / "piper" / voice["modelKey"]
    manifest = _manifest(root)
    total = 0
    for relative in (voice["modelPath"], voice["configPath"]):
        url = PIPER_FILES_URL + urllib.parse.quote(relative, safe="/")
        meta = (manifest.get(voice["modelKey"], {}).get("files") or {}).get(relative) or {}
        total += _download(url, voice_root / Path(relative).name, progress=progress, language=language, total_hint=int(meta.get("size_bytes") or 0))
    card_path = next((name for name in (manifest.get(voice["modelKey"], {}).get("files") or {}) if name.endswith("/MODEL_CARD")), None)
    if card_path:
        try:
            _download(PIPER_FILES_URL + urllib.parse.quote(card_path, safe="/"), voice_root / "MODEL_CARD")
        except Exception:
            pass
    return {"installed": True, "language": language, "modelKey": voice["modelKey"], "downloadSize": total}


def _field(value, *names, default=None):
    for name in names:
        if isinstance(value, dict) and name in value:
            return value[name]
        if hasattr(value, name):
            return getattr(value, name)
    return default


def recognize_image(data_url, page_width, page_height, model_dir):
    import os
    from PIL import Image

    if not isinstance(data_url, str) or not data_url.startswith(("data:image/png;base64,", "data:image/jpeg;base64,")):
        raise ValueError("تصویر OCR معتبر نیست.")
    encoded = data_url.split(",", 1)[1]
    if len(encoded) > 26_700_000:
        raise ValueError("اندازهٔ تصویر OCR بیش از حد بزرگ است.")
    image_bytes = base64.b64decode(encoded, validate=True)
    image = Image.open(io.BytesIO(image_bytes))
    if image.width * image.height > 40_000_000:
        raise ValueError("ابعاد تصویر OCR بیش از حد بزرگ است.")
    image = image.convert("RGB")
    image_buffer = io.BytesIO()
    image.save(image_buffer, format="PNG")

    os.environ["LITEPARSE_MODEL_DIR"] = str(Path(model_dir) / "liteparse")
    from liteparse import LiteParse, models

    models.pull("ocria-nano")
    parser = LiteParse(ocr_backend="ocria-nano", output_format="json", extract_blocks=True, quiet=True)
    try:
        result = parser.parse(image_buffer.getvalue())
    finally:
        close = getattr(parser, "close", None)
        if callable(close):
            close()

    pages = _field(result, "pages", default=[])
    parsed_page = pages[0] if pages else None
    if parsed_page is None:
        return {"text": "", "items": []}
    width = float(_field(parsed_page, "width", default=image.width) or image.width)
    height = float(_field(parsed_page, "height", default=image.height) or image.height)
    scale_x = float(page_width) / max(width, 1)
    scale_y = float(page_height) / max(height, 1)
    lines = []
    for item in _field(parsed_page, "text_items", "textItems", default=[]) or []:
        text = re.sub(r"\s+", " ", str(_field(item, "text", default=""))).strip()
        x = float(_field(item, "x", default=0) or 0) * scale_x
        y = float(_field(item, "y", default=0) or 0) * scale_y
        item_width = float(_field(item, "width", default=0) or 0) * scale_x
        item_height = float(_field(item, "height", default=0) or 0) * scale_y
        if not text or item_width <= 0 or item_height <= 0:
            continue
        detected_font_size = float(_field(item, "font_size", "fontSize", default=item_height) or item_height) * scale_y
        lines.append({
            "text": text,
            "left": x,
            "top": y,
            "width": item_width,
            "height": item_height,
            "fontSize": max(5.0, min(detected_font_size * 0.8, item_height)),
        })

    layout_blocks = _field(parsed_page, "blocks", default=[]) or []
    groups = []
    used = set()
    for block in layout_blocks:
        if _field(block, "kind", default="") in ("figure", "rule"):
            continue
        indexes = _field(block, "text_item_indices", "textItemIndices", default=[])
        if not isinstance(indexes, (list, tuple)):
            continue
        group = [index for index in indexes if isinstance(index, int) and 0 <= index < len(lines) and index not in used]
        if group:
            used.update(group)
            groups.append(group)
    groups.extend([[index] for index, line in enumerate(lines) if line["text"] and index not in used])

    items = []
    for indexes in groups:
        rtl = sum(bool(re.search(r"[\u0600-\u06ff]", lines[index]["text"])) for index in indexes) * 2 >= len(indexes)
        ordered = sorted(indexes, key=lambda index: (lines[index]["top"], -lines[index]["left"] if rtl else lines[index]["left"]))
        combined = ""
        for index in ordered:
            text = lines[index]["text"]
            if not combined:
                combined = text
            elif re.search(r"[A-Za-z]-$", combined) and re.match(r"^[a-z]", text):
                combined = combined[:-1] + text
            else:
                combined += " " + text
        selected = [lines[index] for index in ordered]
        left = min(line["left"] for line in selected)
        top = min(line["top"] for line in selected)
        right = max(line["left"] + line["width"] for line in selected)
        bottom = max(line["top"] + line["height"] for line in selected)
        parts = [{"text": line["text"], "rect": {"left": line["left"], "top": line["top"], "width": line["width"], "height": line["height"]}, "fontSize": line["fontSize"]} for line in selected]
        items.append({"text": combined, "left": left, "top": top, "width": right - left, "height": bottom - top, "fontSize": max(5.0, min(part["fontSize"] for part in parts)), "parts": parts})
    return {"text": "\n\n".join(item["text"] for item in items), "items": items}



class TinyAva:
    def __init__(self, model_root):
        import onnxruntime as ort
        root = Path(model_root)
        self.encoder = ort.InferenceSession(str(root / "g2p_encoder.onnx"), providers=["CPUExecutionProvider"])
        self.decoder = ort.InferenceSession(str(root / "g2p_decoder.onnx"), providers=["CPUExecutionProvider"])
        self.tts = ort.InferenceSession(str(root / "tiny-ava-v2.onnx"), providers=["CPUExecutionProvider"])
        self.lexicon = {}
        for line in (root / "lexicon_en.tsv").read_text(encoding="utf-8").splitlines():
            if "\t" in line:
                key, value = line.split("\t", 1)
                self.lexicon[key.lower()] = value.strip()

    def _g2p(self, text):
        encoded = np.fromiter((byte + 3 for byte in text.encode("utf-8")), dtype=np.int64)
        input_ids = np.concatenate((encoded, np.array([1], dtype=np.int64)))[None, :]
        attention = np.ones_like(input_ids, dtype=np.int64)
        encoder_output = self.encoder.run(None, {"input_ids": input_ids, "attention_mask": attention})[0]
        decoder_ids = [0]
        for _ in range(256):
            tokens = np.asarray([decoder_ids], dtype=np.int64)
            logits = self.decoder.run(None, {"decoder_input_ids": tokens, "encoder_hidden_states": encoder_output, "encoder_attention_mask": attention})[0]
            next_id = int(np.argmax(logits[0, -1, :]))
            if next_id == 1:
                break
            decoder_ids.append(next_id)
        return bytes(value - 3 for value in decoder_ids[1:] if 3 <= value <= 258).decode("utf-8", errors="ignore").strip()

    def _fa_phones(self, text):
        letter_phones = {
            "ا": "ɑː", "آ": "ɑː", "ب": "b", "پ": "p", "ت": "t", "ث": "s",
            "ج": "dʒ", "چ": "tʃ", "ح": "h", "خ": "x", "د": "d", "ذ": "z",
            "ر": "ɹ", "ز": "z", "ژ": "ʒ", "س": "s", "ش": "ʃ", "ص": "s",
            "ض": "z", "ط": "t", "ظ": "z", "ع": "ʔ", "غ": "ɡ", "ف": "f",
            "ق": "q", "ک": "k", "گ": "ɡ", "ل": "l", "م": "m", "ن": "n",
            "و": "uː", "ه": "h", "ی": "iː", "ء": "ʔ",
        }
        result = []
        for raw_word in re.findall(r"[\u0600-\u06ff]+", text):
            phones = []
            for character in raw_word:
                phone = letter_phones.get(character)
                if not phone:
                    continue
                if phones and phones[-1][0] not in _VOWELS and phone not in _VOWELS:
                    phones.append(["ə", 0])
                phones.append([phone, 0])
            for phone in reversed(phones):
                if phone[0] in _VOWELS:
                    phone[1] = 1
                    break
            if phones:
                result.append(phones)
        return result

    def _english_fallback(self, word):
        substitutions = (("tion", "ʃ ə n"), ("ch", "tʃ"), ("sh", "ʃ"), ("th", "θ"), ("ph", "f"), ("ng", "ŋ"), ("ee", "iː"), ("ea", "iː"), ("oo", "uː"), ("ou", "aʊ"), ("ow", "aʊ"), ("ai", "eɪ"), ("ay", "eɪ"), ("ck", "k"))
        letters = {"a": "æ", "b": "b", "c": "k", "d": "d", "e": "ɛ", "f": "f", "g": "ɡ", "h": "h", "i": "ɪ", "j": "dʒ", "k": "k", "l": "l", "m": "m", "n": "n", "o": "ɑː", "p": "p", "q": "k", "r": "ɹ", "s": "s", "t": "t", "u": "ʌ", "v": "v", "w": "w", "x": "k s", "y": "j", "z": "z"}
        output = []
        index = 0
        while index < len(word):
            remaining = word[index:]
            pair = next(((source, target) for source, target in substitutions if remaining.startswith(source)), None)
            if pair:
                output.extend(pair[1].split())
                index += len(pair[0])
                continue
            output.extend(letters.get(word[index], "").split())
            index += 1
        return [[phone, 0] for phone in output if phone in _PHONE_SET]

    def synthesize(self, text, speed):
        normalized = re.sub(r"\s+", " ", text.translate(_CHAR_MAP)).strip()
        normalized = re.sub(r"[\u064b-\u064d\u0652-\u065f\u0670]", "", normalized)
        tokens = re.findall(r"[\u0600-\u06ff]+|[A-Za-z]+(?:'[A-Za-z]+)?|[^\w\s]", normalized, flags=re.UNICODE)
        words = []
        index = 0
        while index < len(tokens):
            token = tokens[index]
            if re.fullmatch(r"[\u0600-\u06ff]+", token):
                persian_span = [token]
                index += 1
                while index < len(tokens) and re.fullmatch(r"[\u0600-\u06ff]+", tokens[index]):
                    persian_span.append(tokens[index])
                    index += 1
                words.extend(self._fa_phones(" ".join(persian_span)))
                continue
            if re.fullmatch(r"[A-Za-z]+(?:'[A-Za-z]+)?", token):
                ipa = self.lexicon.get(token.lower(), "")
                if ipa:
                    phone_seq = []
                    for unit in ipa.split():
                        stress = 1 if unit.startswith("ˈ") else 2 if unit.startswith("ˌ") else 0
                        unit = unit.lstrip("ˈˌ")
                        if unit in _PHONE_SET:
                            phone_seq.append([unit, stress])
                    if phone_seq:
                        words.append(phone_seq)
                else:
                    fallback = self._english_fallback(token.lower())
                    if fallback:
                        words.append(fallback)
            elif token in _SYMBOL_IDS and token.strip():
                words.append([[token, 0]])
            index += 1
        if not words:
            raise ValueError("متن قابل خواندن در ورودی گفتار نیست.")
        ids = [_SYMBOL_IDS[" "]]
        stress_ids = [0]
        for word in words:
            if any(symbol in _PHONE_SET for symbol, _ in word):
                if ids[-1] != _SYMBOL_IDS[" "]:
                    ids.append(_SYMBOL_IDS[" "])
                    stress_ids.append(0)
                for symbol, stress in word:
                    ids.append(_SYMBOL_IDS.get(symbol, _SYMBOL_IDS[" "]))
                    stress_ids.append(stress)
            else:
                symbol, stress = word[0]
                ids.append(_SYMBOL_IDS[symbol])
                stress_ids.append(stress)
        ids.append(_SYMBOL_IDS[" "])
        stress_ids.append(0)
        outputs = self.tts.run(None, {
            "tokens": np.asarray([ids], dtype=np.int64),
            "stress": np.asarray([stress_ids], dtype=np.int64),
            "voice": np.asarray([0], dtype=np.int64),
            "speed": np.asarray([speed], dtype=np.float32),
            "pitch_shift": np.asarray([0.0], dtype=np.float32),
            "pitch_range": np.asarray([1.05], dtype=np.float32),
        })
        samples = np.clip(outputs[0].reshape(-1), -0.99, 0.99)
        pcm = (samples * 32767).astype(np.int16)
        stream = io.BytesIO()
        with wave.open(stream, "wb") as output:
            output.setnchannels(1)
            output.setsampwidth(2)
            output.setframerate(24000)
            output.writeframes(pcm.tobytes())
        return stream.getvalue()


_tiny_ava = None


def synthesize_speech(text, language, speed, models_root):
    if not isinstance(text, str):
        raise ValueError("متن گفتار باید بین ۱ تا ۱۲۰۰۰ نویسه باشد.")
    text = "".join(character for character in text if not 0xD800 <= ord(character) <= 0xDFFF)
    text = unicodedata.normalize("NFKC", text).translate(_CHAR_MAP)
    if not text.strip() or len(text) > 12000:
        raise ValueError("متن گفتار باید بین ۱ تا ۱۲۰۰۰ نویسه باشد.")
    if not isinstance(language, str) or not re.fullmatch(r"[a-z]{2,3}", language):
        raise ValueError("زبان گفتار معتبر نیست.")
    speed = float(speed)
    if not 0.5 <= speed <= 2.0:
        raise ValueError("سرعت گفتار باید بین ۰٫۵ تا ۲ باشد.")
    root = Path(models_root)
    try:
        voice = _model_catalog(root).get(language)
    except Exception:
        if language != "fa":
            raise
        voice = None
    if voice:
        from piper_tts import PiperVoice, SynthesisConfig
        voice_root = root / "piper" / voice["modelKey"]
        model_path = voice_root / Path(voice["modelPath"]).name
        config_path = voice_root / Path(voice["configPath"]).name
        if not model_path.is_file() or not config_path.is_file():
            raise ValueError("ابتدا مدل گفتار این زبان را از تنظیمات دانلود کنید.")
        piper_voice = PiperVoice.load(str(model_path))
        stream = io.BytesIO()
        with wave.open(stream, "wb") as wav_output:
            piper_voice.synthesize_wav(text, wav_output, syn_config=SynthesisConfig(length_scale=1.0 / speed, sentence_silence=0.12))
        audio = stream.getvalue()
    elif language == "fa":
        model_root = root / "tiny-ava"
        if not all((model_root / name).is_file() for name in TINY_ASSETS):
            raise ValueError("ابتدا مدل گفتار فارسی را از تنظیمات دانلود کنید.")
        global _tiny_ava
        if _tiny_ava is None:
            _tiny_ava = TinyAva(model_root)
        audio = _tiny_ava.synthesize(text, speed)
    else:
        raise ValueError("برای این زبان مدل Piper با کیفیت medium موجود نیست.")
    if len(audio) > 64_000_000:
        raise ValueError("خروجی گفتار بیش از حد طولانی است؛ متن را به بخش‌های کوتاه‌تر تقسیم کنید.")
    return {"audioBase64": base64.b64encode(audio).decode("ascii"), "mimeType": "audio/wav"}
