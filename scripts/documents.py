"""Single use MIME worker. Only the local operator specifies the export root."""
import asyncio
import difflib
import hashlib
import io
import json
import os
import sys
from email import policy
from email.parser import BytesParser
from itertools import islice
from pathlib import Path
from zipfile import ZipFile

MAX_TEXT = 60000
MAX_BYTES = 12 * 1024**2
IMAGES = {"png", "jpg", "jpeg", "tif", "tiff"}


async def recognize(image, language):
    if sys.platform != "win32":
        raise RuntimeError("Windows OCR unavailable")
    from winrt.windows.globalization import Language
    from winrt.windows.graphics.imaging import BitmapDecoder
    from winrt.windows.media.ocr import OcrEngine
    from winrt.windows.storage.streams import DataWriter, InMemoryRandomAccessStream

    engine = OcrEngine.try_create_from_language(Language(language))
    if not engine:
        raise RuntimeError("OCR language unavailable")
    image.thumbnail((3000, 3000))
    png = io.BytesIO()
    image.convert("RGB").save(png, format="PNG")
    stream = InMemoryRandomAccessStream()
    writer = DataWriter(stream)
    writer.write_bytes(png.getvalue())
    await writer.store_async()
    writer.detach_stream()
    stream.seek(0)
    decoder = await BitmapDecoder.create_async(stream)
    bitmap = await decoder.get_software_bitmap_async()
    result = await engine.recognize_async(bitmap)
    return "\n".join(line.text for line in result.lines)


def pages(data, ext, options, row):
    ocr = options["ocr"]
    if ext in IMAGES:
        from PIL import Image
        if ocr == "off":
            raise ValueError("OCR disabled")
        with Image.open(io.BytesIO(data), formats=["PNG", "JPEG", "TIFF"]) as image:
            for index in range(min(10, image.n_frames)):
                image.seek(index)
                if image.width * image.height > 16000000:
                    raise ValueError("Image too large")
                row["ocrUsed"] = True
                yield asyncio.run(recognize(image.copy(), options["language"]))
            if image.n_frames > 10:
                row["truncated"] = True
    elif ext == "pdf":
        import pypdfium2 as pdf
        with pdf.PdfDocument(data) as doc:
            for index in range(min(len(doc), 40)):
                page = doc[index]
                text = "" if ocr == "always" else page.get_textpage().get_text_bounded()
                if not text.strip() and ocr != "off":
                    if index >= 10:
                        row["truncated"] = True
                        break
                    scale = min(2.5, 2800 / max(page.get_size()))
                    bitmap = page.render(scale=scale)
                    row["ocrUsed"] = True
                    text = asyncio.run(recognize(bitmap.to_pil(), options["language"]))
                yield text
                page.close()
            if len(doc) > 40:
                row["truncated"] = True
    else:
        with ZipFile(io.BytesIO(data)) as archive:
            if len(archive.filelist) > 1500 or sum(item.file_size for item in archive.filelist) > 24000000:
                raise ValueError("Archive too large")
            if ext == "docx":
                from defusedxml.ElementTree import fromstring
                body = fromstring(archive.read("word/document.xml"), forbid_dtd=True)
                for para in body.findall(".//{*}p"):
                    yield "".join(node.text or "" for node in para.findall(".//{*}t"))
                return
        from openpyxl import load_workbook
        book = load_workbook(io.BytesIO(data), read_only=True, keep_links=False)
        try:
            remaining = 10000
            for sheet in book.worksheets:
                yield "[" + sheet.title + "]"
                sheet.reset_dimensions()
                for cells in sheet.iter_rows(values_only=True):
                    remaining -= len(cells) + 1
                    if remaining < 0:
                        row["truncated"] = True
                        return
                    yield "\t".join("" if value is None else str(value) for value in cells)
        finally:
            book.close()


def save(data, row, options):
    for rule in options["rules"]:
        if row["extension"] in rule["extensions"] and rule.get("nameContains", "").casefold() in row["name"].casefold():
            break
    else:
        row["skipped"] = "No matching rule"
        return
    root = Path(options["destination"])
    root.mkdir(mode=0o700, parents=True, exist_ok=True)
    root = root.resolve(strict=True)
    directory = root / ("category-" + rule["category"])
    directory.mkdir(mode=0o700, exist_ok=True)
    if directory.resolve(strict=True) != directory or directory.is_symlink() or directory.is_junction():
        raise ValueError("Unsafe directory")
    target = directory / (row["sha256"] + "." + row["extension"])
    try:
        with target.open("xb") as handle:
            handle.write(data)
    except FileExistsError:
        if target.is_symlink() or not target.is_file() or target.stat().st_size != len(data):
            raise ValueError("Unsafe target")
        with target.open("rb") as handle:
            if handle.read(len(data) + 1) != data:
                raise ValueError("Content conflict")
        row["alreadySaved"] = True
    row["path"] = str(target)


def process(options):
    rows, seen = [], {}
    action = options["action"]
    for index, source in enumerate(options["messages"]):
        message = BytesParser(policy=policy.default).parsebytes(source["rawSource"].encode("latin1"))
        for part in message.walk():
            name = part.get_filename()
            if not name or part.is_multipart() or source.get("filename", name) != name:
                continue
            if len(rows) >= 20:
                return {"documents": rows, "error": "Attachment limit exceeded"}
            ext = name.rpartition(".")[2].lower()
            row = {"source": index, "name": name[:255], "extension": ext[:8]}
            rows.append(row)
            if ext not in IMAGES | {"docx", "xlsx", "pdf"} or len(name) > 255:
                row["skipped"] = "Unsupported filename or extension"
                continue
            try:
                data = part.get_payload(decode=True)
                if not data or len(data) > MAX_BYTES or part.defects:
                    row["error"] = "Invalid or oversized attachment"
                    continue
                digest = hashlib.sha256(data).hexdigest()
                row["sha256"] = digest
                if action == "save":
                    save(data, row, options)
                    continue
                key = digest, ext
                if key in seen:
                    row["duplicateOf"] = seen[key]
                    continue
                text = ""
                for chunk in pages(data, ext, options, row):
                    text += chunk + "\n"
                    if len(text) > MAX_TEXT:
                        row["truncated"] = True
                        break
                text = text[:MAX_TEXT].strip()
                if not text:
                    row["error"] = "No text extracted"
                    continue
                seen[key] = len(rows) - 1
                if action == "search":
                    import re
                    matches = re.finditer(re.escape(options["query"]), text, re.IGNORECASE)
                    row["hits"] = [text[max(0, m.start()-80):m.end()+80] for m in islice(matches, 10)]
                    row["moreHits"] = next(matches, None) is not None
                else:
                    row["text"] = text
            except Exception:
                row["error"] = ("OCR failed. Check Windows OCR and language pack." if row.get("ocrUsed")
                                else "Cannot process document. Check format, limits, dependencies and permissions.")
    result = {"documents": rows}
    if action == "compare":
        contents = [row.pop("text", None) for row in rows]
        if len(rows) == 2 and rows[0]["source"] != rows[1]["source"] and contents[0] and rows[1].get("duplicateOf") == 0:
            contents[1] = contents[0]
        if len(rows) != 2 or rows[0]["source"] == rows[1]["source"] or not all(contents) or any(r.get("truncated") for r in rows):
            result["error"] = "Select one complete readable document per source."
        else:
            old, new = contents
            diff = "\n".join(difflib.unified_diff(old.splitlines(), new.splitlines(), "old", "new", lineterm=""))
            result.update(sameText=old == new, diff=diff[:MAX_TEXT], diffTruncated=len(diff) > MAX_TEXT)
    return result


if __name__ == "__main__":
    os.umask(0o077)
    options = json.load(sys.stdin.buffer)
    sys.stdout.buffer.write(json.dumps(process(options), ensure_ascii=False).encode("utf8"))
