import base64
import io
import re
from pathlib import Path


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
