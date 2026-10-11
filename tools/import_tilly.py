"""Import only Tilly's public artwork into this project; never install a pet package.

Requires Pillow. Run with: python tools/import_tilly.py
The gallery delivery URL is discovered in memory, never saved or printed.
"""

from __future__ import annotations

import hashlib
import io
import json
import sys
import warnings
from argparse import ArgumentParser
from html.parser import HTMLParser
from pathlib import Path
from urllib.error import URLError
from urllib.parse import parse_qs, unquote, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

from PIL import Image


PAGE = "https://codexpets.app/pets/xigbclutchix-tilly"
ART_HOST = "firebasestorage.googleapis.com"
ART_PATH = "/v0/b/codexpets.firebasestorage.app/o/pets/xigbclutchix-tilly-8a8bb413/spritesheet.webp"
MAX_PAGE_BYTES = 2 * 1024 * 1024
MAX_ART_BYTES = 12 * 1024 * 1024
MAX_PIXELS = 12_000_000
COLUMNS = 8
ROWS = (
    ("idle", "Idle", 6),
    ("run-right", "Run right", 8),
    ("run-left", "Run left", 8),
    ("wave", "Wave", 4),
    ("jump", "Jump", 5),
    ("failed", "Failed", 8),
    ("waiting", "Waiting", 6),
    ("run", "Run", 6),
    ("review", "Review", 6),
)


def validate_url(url: str, artwork: bool) -> None:
    parsed = urlsplit(url)
    if (
        parsed.scheme != "https"
        or parsed.username is not None
        or parsed.password is not None
        or parsed.port not in (None, 443)
        or parsed.fragment
    ):
        raise ValueError("Only the expected public HTTPS source is allowed.")
    if artwork:
        if parsed.hostname != ART_HOST or unquote(parsed.path) != ART_PATH:
            raise ValueError("Artwork host or object path was not the expected Tilly sheet.")
        query = parse_qs(parsed.query, keep_blank_values=True)
        if query.get("alt") != ["media"] or set(query) - {"alt", "token"}:
            raise ValueError("Unexpected artwork query parameters.")
    elif (
        parsed.hostname not in ("codexpets.app", "www.codexpets.app")
        or parsed.path != "/pets/xigbclutchix-tilly"
        or parsed.query
    ):
        raise ValueError("Only Tilly's public gallery page is allowed.")


class CheckedRedirects(HTTPRedirectHandler):
    def __init__(self, artwork: bool) -> None:
        super().__init__()
        self.artwork = artwork

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        validate_url(newurl, self.artwork)
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def fetch(url: str, limit: int, artwork: bool) -> bytes:
    validate_url(url, artwork)
    request = Request(url, headers={"User-Agent": "CodePet-artwork-import/1.0"})
    with build_opener(CheckedRedirects(artwork)).open(request, timeout=30) as response:
        validate_url(response.geturl(), artwork)
        expected_type = "image/webp" if artwork else "text/html"
        if response.headers.get_content_type() != expected_type:
            raise ValueError("The source returned an unexpected content type.")
        length = response.headers.get("Content-Length")
        if length and int(length) > limit:
            raise ValueError("The source exceeds the download size limit.")
        data = response.read(limit + 1)
        if len(data) > limit:
            raise ValueError("The source exceeds the download size limit.")
        return data


class ArtworkLink(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.url: str | None = None

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag != "a":
            return
        href = dict(attrs).get("href")
        if not href or not unquote(urlsplit(href).path).endswith("/spritesheet.webp"):
            return
        validate_url(href, artwork=True)
        if self.url is not None and self.url != href:
            raise ValueError("Multiple different artwork sources were found.")
        self.url = href


def inspect(data: bytes) -> dict:
    Image.MAX_IMAGE_PIXELS = MAX_PIXELS
    with warnings.catch_warnings():
        warnings.simplefilter("error", Image.DecompressionBombWarning)
        with Image.open(io.BytesIO(data)) as candidate:
            if candidate.format != "WEBP" or getattr(candidate, "n_frames", 1) != 1:
                raise ValueError("Expected a single validated WebP sprite atlas.")
            width, height = candidate.size
            if width * height > MAX_PIXELS or width % COLUMNS or height % len(ROWS):
                raise ValueError("Unexpected image dimensions or sprite grid.")
            if "A" not in candidate.getbands():
                raise ValueError("The original artwork must have its own alpha channel.")
            candidate.verify()
        with Image.open(io.BytesIO(data)) as candidate:
            candidate.load()
            image = candidate.convert("RGBA")
    cell_width, cell_height = width // COLUMNS, height // len(ROWS)
    if cell_width * 13 != cell_height * 12:
        raise ValueError("The authored cells must have the stage's 240:260 aspect ratio.")
    alpha = image.getchannel("A")
    if alpha.getextrema() != (0, 255):
        raise ValueError("The artwork does not contain both clear and opaque pixels.")
    row_metadata = []
    for row, (clip_id, label, expected_count) in enumerate(ROWS):
        occupied = []
        bounds = []
        for column in range(COLUMNS):
            cell = alpha.crop((
                column * cell_width, row * cell_height,
                (column + 1) * cell_width, (row + 1) * cell_height,
            ))
            bounds.append(cell.getbbox())
            if bounds[-1] is not None:
                occupied.append(column)
        if occupied != list(range(expected_count)):
            raise ValueError(f"Unexpected occupied cells in row {row}: {occupied}.")
        row_metadata.append({
            "id": clip_id, "label": label, "row": row,
            "frameCount": len(occupied), "alphaBounds": bounds[:expected_count],
        })
    histogram = alpha.histogram()
    return {
        "width": width, "height": height,
        "columns": COLUMNS, "rows": len(ROWS),
        "frameWidth": cell_width, "frameHeight": cell_height,
        "rowClips": row_metadata,
        "alpha": {
            "min": 0, "max": 255,
            "transparentPixels": histogram[0], "opaquePixels": histogram[255],
            "translucentPixels": sum(histogram[1:255]),
        },
    }


def main() -> None:
    arguments = ArgumentParser(description=__doc__)
    arguments.add_argument("--verify", action="store_true", help="Validate the local alpha, grid and recorded hash without network access.")
    options = arguments.parse_args()
    root = Path(__file__).resolve().parents[1]
    if not (root / "src" / "renderer").is_dir():
        raise ValueError("Run this importer only from the CodePet project.")
    output = root / "src" / "renderer" / "assets" / "tilly"
    if options.verify:
        artwork = (output / "spritesheet.webp").read_bytes()
        if len(artwork) > MAX_ART_BYTES:
            raise ValueError("The local artwork exceeds the size limit.")
        grid = inspect(artwork)
        metadata = json.loads((output / "attribution.json").read_text(encoding="utf-8"))
        if hashlib.sha256(artwork).hexdigest() != metadata["sha256"]:
            raise ValueError("The local artwork does not match its recorded source hash.")
        if json.dumps(grid, sort_keys=True) != json.dumps(metadata["grid"], sort_keys=True):
            raise ValueError("The decoded grid or alpha does not match its recorded metadata.")
        print(f"Verified original Tilly: {grid['width']}x{grid['height']}; RGBA; {grid['columns']}x{grid['rows']} grid.")
        print("Verified row counts: " + ", ".join(str(row["frameCount"]) for row in grid["rowClips"]))
        print("Alpha: " + json.dumps(grid["alpha"]))
        print("SHA-256: " + metadata["sha256"])
        return
    parser = ArtworkLink()
    parser.feed(fetch(PAGE, MAX_PAGE_BYTES, artwork=False).decode("utf-8"))
    if parser.url is None:
        raise ValueError("The gallery page no longer links to Tilly's sprite atlas.")
    artwork = fetch(parser.url, MAX_ART_BYTES, artwork=True)
    grid = inspect(artwork)
    metadata = {
        "id": "xigbclutchix-tilly",
        "displayName": "Tilly",
        "creator": "xIGBClutchIx",
        "creatorProfile": "https://github.com/xIGBClutchIx",
        "publicPage": PAGE,
        "asset": "spritesheet.webp",
        "sha256": hashlib.sha256(artwork).hexdigest(),
        "bytes": len(artwork),
        "provenance": "Original public gallery WebP, imported byte-for-byte with its authored alpha; no background removal or fur modification.",
        "usage": "Imported at the user's request for personal use with creator attribution.",
        "license": {
            "status": "redistribution-unconfirmed",
            "note": "The public gallery did not establish an artwork redistribution license. This artwork is not covered by CodePet's MIT code license.",
        },
        "grid": grid,
    }
    output.mkdir(parents=True, exist_ok=True)
    (output / "spritesheet.webp").write_bytes(artwork)
    (output / "attribution.json").write_text(json.dumps(metadata, indent=2) + "\n", encoding="utf-8")
    print(f"Imported Tilly: {grid['width']}x{grid['height']}, {grid['columns']}x{grid['rows']} cells, alpha {grid['alpha']['min']}..{grid['alpha']['max']}.")
    print("Verified row counts: " + ", ".join(str(row["frameCount"]) for row in grid["rowClips"]))
    print("SHA-256: " + metadata["sha256"])


if __name__ == "__main__":
    try:
        main()
    except (OSError, URLError, ValueError, Image.DecompressionBombWarning) as error:
        # Network exceptions can contain the ephemeral delivery URL: don't print it.
        if isinstance(error, URLError):
            sys.exit("Artwork import failed: the public source could not be fetched.")
        sys.exit(f"Artwork import failed: {error}")
