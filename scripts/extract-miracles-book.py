#!/usr/bin/env python3
"""Extract the two-up «Чудеса на дорогах войн» PDF into an admin import pack."""

from __future__ import annotations

import argparse
import json
import re
import subprocess
import tempfile
import unicodedata
from pathlib import Path


RUNNING_HEADERS = {"СОДЕРЖАНИЕ", "ЧУДЕСА НА ДОРОГАХ ВОЙН"}


def split_pages(path: Path) -> list[str]:
    return path.read_text(encoding="utf-8", errors="replace").split("\f")


def extract_two_up_pages(source: Path) -> dict[int, str]:
    with tempfile.TemporaryDirectory(prefix="miracles-book-") as temporary_directory:
        temporary = Path(temporary_directory)
        left = temporary / "left.txt"
        right = temporary / "right.txt"
        page_count_output = subprocess.check_output(
            ["pdfinfo", str(source)], text=True, encoding="utf-8", errors="replace"
        )
        match = re.search(r"^Pages:\s+(\d+)$", page_count_output, re.MULTILINE)
        if not match:
            raise RuntimeError("Не удалось определить количество страниц PDF")
        page_count = int(match.group(1))
        common = ["pdftotext", "-layout", "-f", "2", "-l", str(page_count - 1)]
        subprocess.run(common + ["-x", "0", "-y", "0", "-W", "413", "-H", "1240", str(source), str(left)], check=True)
        subprocess.run(common + ["-x", "413", "-y", "0", "-W", "414", "-H", "1240", str(source), str(right)], check=True)
        left_pages = split_pages(left)
        right_pages = split_pages(right)

    pages = {2 + 2 * index: text for index, text in enumerate(left_pages)}
    pages.update({3 + 2 * index: text for index, text in enumerate(right_pages)})
    return pages


def parse_contents(pages: dict[int, str]) -> list[tuple[str, int]]:
    entries: list[tuple[str, int]] = []
    pending: list[str] = []
    for page_number in range(429, 440):
        for raw_line in pages[page_number].splitlines():
            line = re.sub(r"\s+", " ", raw_line).strip()
            compact = re.sub(r"\s+", "", line)
            upper = line.upper()
            if not line:
                continue
            if compact.isdigit() or upper in RUNNING_HEADERS or (line == upper and not re.search(r"\.{2,}", line)):
                pending = []
                continue
            match = re.match(r"^(.*?)(?:\s*\.\s*){2,}((?:\d\s*){1,3})$", line)
            if not match:
                pending.append(line)
                continue
            title = " ".join(pending + [match.group(1)]).strip(" .")
            page = int(re.sub(r"\s+", "", match.group(2)))
            entries.append((title.removeprefix("New —"), page))
            pending = []
    if len(entries) != 330:
        raise RuntimeError(f"Ожидалось 330 материалов в оглавлении, найдено {len(entries)}")
    return entries


def clean_printed_page(text: str) -> str:
    paragraphs: list[list[str]] = [[]]
    for raw_line in text.splitlines():
        line = unicodedata.normalize("NFC", raw_line).strip()
        upper = line.upper()
        if not line:
            if paragraphs[-1]:
                paragraphs.append([])
            continue
        if re.fullmatch(r"\d+", line) or upper in RUNNING_HEADERS:
            continue
        # Section dividers are not part of the preceding or following story.
        if line == upper and len(line) <= 100 and re.search(r"[А-ЯЁ]", line):
            continue
        paragraphs[-1].append(line)
    joined = []
    for paragraph in paragraphs:
        if not paragraph:
            continue
        value = " ".join(paragraph)
        value = re.sub(r"-\s+(?=[а-яё])", "", value)
        joined.append(re.sub(r"\s+", " ", value).strip())
    return "\n\n".join(joined)


def canonical_with_offsets(text: str) -> tuple[str, list[int]]:
    canonical: list[str] = []
    offsets: list[int] = []
    needs_space = False
    for index, character in enumerate(text):
        value = character.lower().replace("ё", "е")
        if value.isalnum():
            if needs_space and canonical:
                canonical.append(" ")
                offsets.append(index)
            canonical.append(value)
            offsets.append(index)
            needs_space = False
        else:
            needs_space = True
    return "".join(canonical), offsets


def canonical(text: str) -> str:
    return canonical_with_offsets(unicodedata.normalize("NFC", text))[0]


def build_items(pages: dict[int, str], entries: list[tuple[str, int]]) -> list[dict[str, str]]:
    document = "\n\n".join(clean_printed_page(pages[page]) for page in range(3, 429))
    search_document, offsets = canonical_with_offsets(document)
    headings: list[tuple[int, int]] = []
    cursor = 0
    for title, printed_page in entries:
        query = canonical(title)
        position = search_document.find(query, cursor)
        if position < 0:
            raise RuntimeError(f"Не найден заголовок со страницы {printed_page}: {title}")
        start = offsets[position]
        end = offsets[position + len(query) - 1] + 1
        prefix_match = re.match(r"^[^0-9A-Za-zА-Яа-яЁё]+", title)
        prefix = prefix_match.group(0) if prefix_match else ""
        while start > 0 and document[start - 1] in prefix:
            start -= 1
        suffix_match = re.search(r"[^0-9A-Za-zА-Яа-яЁё]+$", title)
        suffix = suffix_match.group(0) if suffix_match else ""
        while end < len(document) and document[end] in suffix:
            end += 1
        while end < len(document) and document[end].isspace():
            end += 1
        headings.append((start, end))
        cursor = position + len(query)

    items: list[dict[str, str]] = []
    skipped_headings: list[str] = []
    for index, ((title, _), (_, heading_end)) in enumerate(zip(entries, headings, strict=True)):
        next_start = headings[index + 1][0] if index + 1 < len(headings) else len(document)
        body = document[heading_end:next_start].strip()
        body = re.sub(r"\n{3,}", "\n\n", body)
        if len(body) < 30:
            skipped_headings.append(title)
            continue
        items.append({"title": title, "body": body})
    if skipped_headings:
        print("Пропущены рубричные заголовки без собственного текста: " + "; ".join(skipped_headings))
    return items


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("source", type=Path)
    parser.add_argument("output", type=Path)
    arguments = parser.parse_args()
    pages = extract_two_up_pages(arguments.source)
    entries = parse_contents(pages)
    items = build_items(pages, entries)
    payload = {"kind": "miracles", "schemaVersion": 1, "items": items}
    arguments.output.parent.mkdir(parents=True, exist_ok=True)
    arguments.output.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    sizes = [len(item["body"]) for item in items]
    print(f"Создано материалов: {len(items)}; текстов: {sum(sizes)} символов; максимум: {max(sizes)}")


if __name__ == "__main__":
    main()
