import argparse
import json
import re
import sys
import unicodedata
from contextlib import redirect_stdout
from pathlib import Path

from offline_translate import Translator
from desktop_models import download_piper_voice, list_piper_voices, synthesize_speech

protocol_stdout = None

OFFLINE_LANGUAGE_NAMES = [
    ("en", "English"), ("fa", "Persian"), ("ar", "Arabic"), ("tr", "Turkish"),
    ("fr", "French"), ("de", "German"), ("es", "Spanish"), ("ru", "Russian"),
    ("zh", "Chinese"), ("ja", "Japanese"), ("ko", "Korean"), ("it", "Italian"),
    ("pt", "Portuguese"), ("hi", "Hindi"), ("ur", "Urdu"), ("ku", "Kurdish"),
    ("az", "Azerbaijani"), ("nl", "Dutch"), ("pl", "Polish"),
]
UNSUPPORTED_OFFLINE = {"ku", "az"}

# The on-device models are trained on single sentences and stop decoding after ~72 tokens,
# so long input must be split into short segments before translation.
MAX_SEGMENT_WORDS = 28
SENTENCE_SPLIT = re.compile(r"(?<=[.!?؟…。！？])\s+")
CLAUSE_SPLIT = re.compile(r"(?<=[،؛;,:])\s+")
ARABIC_TO_PERSIAN = str.maketrans({"ي": "ی", "ى": "ی", "ك": "ک", "ة": "ه", "ـ": ""})
ARABIC_DIACRITICS = re.compile(r"[\u064B-\u065F\u0670]")


def clean_unicode(value):
    if isinstance(value, str):
        return "".join(character for character in value if not 0xD800 <= ord(character) <= 0xDFFF)
    if isinstance(value, list):
        return [clean_unicode(item) for item in value]
    if isinstance(value, dict):
        return {clean_unicode(key): clean_unicode(item) for key, item in value.items()}
    return value


def normalize_text(text, persian):
    text = unicodedata.normalize("NFKC", text)
    if persian:
        text = ARABIC_DIACRITICS.sub("", text.translate(ARABIC_TO_PERSIAN))
    return text


def split_long(piece):
    words = piece.split()
    if len(words) <= MAX_SEGMENT_WORDS:
        return [piece]
    return [" ".join(words[i:i + MAX_SEGMENT_WORDS]) for i in range(0, len(words), MAX_SEGMENT_WORDS)]


def segment_paragraph(paragraph):
    segments = []
    for sentence in SENTENCE_SPLIT.split(paragraph):
        sentence = sentence.strip()
        if not sentence:
            continue
        if len(sentence.split()) <= MAX_SEGMENT_WORDS:
            segments.append(sentence)
            continue
        buffer = ""
        for clause in CLAUSE_SPLIT.split(sentence):
            candidate = f"{buffer} {clause}".strip()
            if buffer and len(candidate.split()) > MAX_SEGMENT_WORDS:
                segments.extend(split_long(buffer))
                buffer = clause
            else:
                buffer = candidate
        if buffer:
            segments.extend(split_long(buffer))
    return segments


def paragraphs_of(text):
    """PDF text keeps hard line wraps; join them so each paragraph is translated as prose."""
    blocks = re.split(r"\n\s*\n", text.replace("\r\n", "\n"))
    return [re.sub(r"\s+", " ", block).strip() for block in blocks if block.strip()]


def translate_text(translator, text, source, target):
    if source is None:
        source = translator.detect(text)
    text = normalize_text(text, source == "fa")
    if source == target:
        return text, source
    translated_paragraphs = []
    for paragraph in paragraphs_of(text):
        parts = [translator.translate(segment, target=target, source=source).text.strip()
                 for segment in segment_paragraph(paragraph)]
        translated_paragraphs.append(" ".join(part for part in parts if part))
    return "\n\n".join(translated_paragraphs), source


def emit(payload):
    output = protocol_stdout or sys.stdout
    output.write(json.dumps(clean_unicode(payload), ensure_ascii=False) + "\n")
    output.flush()


def main():
    global protocol_stdout
    sys.stdin.reconfigure(encoding="utf-8", errors="strict")
    sys.stdout.reconfigure(encoding="utf-8", errors="strict")
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")
    protocol_stdout = sys.stdout
    parser = argparse.ArgumentParser()
    parser.add_argument("--models", required=True)
    args = parser.parse_args()
    translator = Translator(str(Path(args.models).expanduser()))

    for raw_line in sys.stdin:
        request = {}
        try:
            request = json.loads(raw_line)
            if not isinstance(request, dict):
                raise ValueError("Invalid request.")
            request_id = request.get("id")
            method = request.get("method")
            params = request.get("params") or {}

            if method == "languages":
                try:
                    installed = set(translator.installed_languages())
                except Exception:
                    installed = set()
                languages = [
                    {
                        "code": code,
                        "name": name,
                        "installed": code == "en" or code in installed,
                        "downloadSize": 0 if code == "en" else 50_000_000,
                        "supported": code not in UNSUPPORTED_OFFLINE,
                        "builtin": code == "en",
                    }
                    for code, name in OFFLINE_LANGUAGE_NAMES
                ]
                emit({"id": request_id, "result": languages})
            elif method == "download":
                language_code = params.get("language")

                def report_progress(done, total):
                    emit({"event": "progress", "id": request_id, "language": language_code, "downloaded": done, "total": total})

                translator.download(language_code, progress=report_progress)
                emit({"id": request_id, "result": {"installed": True, "language": language_code}})
            elif method == "translate":
                text = params.get("text")
                target = params.get("targetLang")
                source = params.get("sourceLang")
                if not isinstance(text, str) or not text.strip():
                    raise ValueError("Text to translate is empty.")
                if not isinstance(target, str) or not target.strip():
                    raise ValueError("Invalid target language.")
                if source is not None and not isinstance(source, str):
                    raise ValueError("Invalid source language.")
                target = target.strip()
                source = (source or "auto").strip().lower()
                source_code = None if source in ("", "auto") else source
                translated, detected = translate_text(translator, clean_unicode(text).strip(), source_code, target)
                emit({"id": request_id, "result": {"text": translated, "source": detected, "target": target}})
            elif method == "piper-voices":
                emit({"id": request_id, "result": list_piper_voices(args.models)})
            elif method == "piper-download":
                voice_id = params.get("voiceId")

                def report_piper_progress(done, total):
                    emit({"event": "progress", "id": request_id, "language": f"piper:{voice_id}", "downloaded": done, "total": total})

                with redirect_stdout(sys.stderr):
                    download_piper_voice(voice_id, args.models, report_piper_progress)
                emit({"id": request_id, "result": {"installed": True, "voiceId": voice_id}})
            elif method == "speech-synthesize":
                with redirect_stdout(sys.stderr):
                    result = synthesize_speech(
                        params.get("text"),
                        params.get("language"),
                        params.get("speed", 1.0),
                        args.models,
                        params.get("voiceId"),
                    )
                emit({"id": request_id, "result": result})
            else:
                emit({"id": request_id, "error": {"message": "Unsupported offline engine request."}})
        except Exception as error:
            emit({"id": request.get("id") if isinstance(request, dict) else None, "error": {"message": str(error)}})


if __name__ == "__main__":
    main()
