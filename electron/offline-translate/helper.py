import argparse
import json
import sys
import unicodedata
from contextlib import redirect_stdout
from pathlib import Path

protocol_stdout = None

from offline_translate import Translator
from desktop_models import download_speech_model, recognize_image, speech_languages, synthesize_speech


OFFLINE_LANGUAGE_NAMES = [
    ("en", "انگلیسی"), ("fa", "فارسی"), ("ar", "عربی"), ("tr", "ترکی"),
    ("fr", "فرانسوی"), ("de", "آلمانی"), ("es", "اسپانیایی"), ("ru", "روسی"),
    ("zh", "چینی"), ("ja", "ژاپنی"), ("ko", "کره‌ای"), ("it", "ایتالیایی"),
    ("pt", "پرتغالی"), ("hi", "هندی"), ("ur", "اردو"), ("ku", "کردی"),
    ("az", "آذربایجانی"), ("nl", "هلندی"), ("pl", "لهستانی"),
]


def clean_unicode(value):
    if isinstance(value, str):
        return "".join(character for character in value if not 0xD800 <= ord(character) <= 0xDFFF)
    if isinstance(value, list):
        return [clean_unicode(item) for item in value]
    if isinstance(value, dict):
        return {clean_unicode(key): clean_unicode(item) for key, item in value.items()}
    return value


def normalize_persian_unicode(text):
    return unicodedata.normalize("NFKC", text).translate(str.maketrans({"ي": "ی", "ى": "ی", "ك": "ک", "ـ": ""}))


def emit(payload):
    output = protocol_stdout or sys.stdout
    output.write(json.dumps(clean_unicode(payload), ensure_ascii=False) + "\n")
    output.flush()


def main():
    global protocol_stdout
    sys.stdout.reconfigure(encoding="utf-8")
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
                raise ValueError("درخواست ترجمه معتبر نیست.")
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
                        "supported": code != "ku",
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
                    raise ValueError("متن برای ترجمه معتبر نیست.")
                text = clean_unicode(text)
                if not isinstance(target, str) or not target.strip():
                    raise ValueError("زبان مقصد برای ترجمه معتبر نیست.")
                if source is not None and not isinstance(source, str):
                    raise ValueError("زبان مبدا برای ترجمه معتبر نیست.")
                text = normalize_persian_unicode(text).strip()
                target = target.strip()
                source = source.strip().lower() if source else "auto"
                source_code = None if source in ("", "auto") else source
                try:
                    result = translator.translate(text, target=target, source=source_code)
                except Exception as error:
                    if source_code != "fa" or "Unable to cast Python instance" not in str(error):
                        raise
                    result = translator.translate(text, target=target)
                emit({"id": request_id, "result": {"text": result.text, "source": result.source, "target": result.target}})
            elif method == "ocr":
                with redirect_stdout(sys.stderr):
                    result = recognize_image(params.get("imageDataUrl"), params.get("pageWidth"), params.get("pageHeight"), args.models)
                emit({"id": request_id, "result": result})
            elif method == "speech-languages":
                with redirect_stdout(sys.stderr):
                    result = speech_languages(args.models)
                emit({"id": request_id, "result": result})
            elif method == "speech-download":
                language_code = params.get("language")

                def report_speech_progress(language, done, total):
                    emit({"event": "progress", "category": "speech", "id": request_id, "language": language, "downloaded": done, "total": total})

                with redirect_stdout(sys.stderr):
                    result = download_speech_model(language_code, args.models, progress=report_speech_progress)
                emit({"id": request_id, "result": result})
            elif method == "speech-synthesize":
                with redirect_stdout(sys.stderr):
                    result = synthesize_speech(params.get("text"), params.get("language"), params.get("speed", 1.0), args.models)
                emit({"id": request_id, "result": result})
            else:
                emit({"id": request_id, "error": {"message": "درخواست موتور آفلاین پشتیبانی نمی‌شود."}})
        except Exception as error:
            emit({"id": request.get("id") if isinstance(request, dict) else None, "error": {"message": str(error)}})


if __name__ == "__main__":
    main()
