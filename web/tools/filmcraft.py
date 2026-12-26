"""Stage the official, checksum-pinned browser release for Vite / Workers Assets."""

import gzip
import hashlib
import io
from pathlib import Path
import shutil
import tempfile
from urllib.request import urlopen
import zipfile

# 0.19–0.21 cannot encode H.264 in a browser (storytold/filmcraft#4635).
VERSION = '0.18.0'
DIGEST = 'bc894b13f7876e49d3a4406ac6c46f4312fca3a80c83d7f80307eaf6d5b1877a'
name = f'filmcraft-web-{VERSION}'
parent = Path(__file__).resolve().parents[1] / 'public' / 'filmcraft'
target = parent / VERSION
if target.is_dir():
    raise SystemExit(0)

with urlopen(f'https://github.com/storytold/filmcraft/releases/download/v{VERSION}/{name}.zip', timeout=120) as response:
    archive = response.read()
if hashlib.sha256(archive).hexdigest() != DIGEST:
    raise SystemExit('FilmCraft release checksum mismatch')

parent.mkdir(exist_ok=True)
with tempfile.TemporaryDirectory(dir=parent) as tmp, zipfile.ZipFile(io.BytesIO(archive)) as z:
    z.extractall(tmp)
    app = Path(tmp) / name
    # The raw WASM exceeds Workers Assets' 25 MiB per-file limit. Keep it as
    # a gzip payload and decompress explicitly (no server header required).
    wasm = app / 'filmcraft_web_bg.wasm'
    packed = wasm.with_suffix('.bin')
    with wasm.open('rb') as source, packed.open('wb') as output:
        with gzip.GzipFile(filename='', mode='wb', fileobj=output, compresslevel=9, mtime=0) as stream:
            shutil.copyfileobj(source, stream)
    if packed.stat().st_size > 25 * 1024 * 1024:
        raise SystemExit('Compressed FilmCraft exceeds the asset limit')
    wasm.unlink()
    index = app / 'index.html'
    html = index.read_text()
    loader = 'new URL("filmcraft_web_bg.wasm" + v, location.href)'
    if html.count(loader) != 1:
        raise SystemExit('Review the new FilmCraft bootstrap before packaging it')
    index.write_text(html.replace(loader, 'new Response((await fetch("filmcraft_web_bg.bin")).body.pipeThrough(new DecompressionStream("gzip")), {headers:{"Content-Type":"application/wasm"}})'))
    app.rename(target)
