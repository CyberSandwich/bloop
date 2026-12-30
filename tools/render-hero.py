#!/usr/bin/env python3
"""render-hero: the landing hero, public/img/hero-viewer-{750,1100,1600,2000}.HASH.avif and {750,1100,1600}.HASH.webp from
the desktop screenshot, public/img/hero-phone-{600,900}.HASH.{avif,webp} from the phone screenshot.

Use: python3 -I tools/render-hero.py DESKTOP.png PHONE.png [AVIF_Q WEBP_Q]
Both are real screenshots, never headless captures, whose font rendering differs: DESKTOP is the room screen with a
deck open, from Chrome on a Retina Mac in a 1440 by 904 frame, at least 2000 px wide; PHONE is the phone's Approve view,
from an iPhone, or from Chrome on that Mac in a 390 by 711 frame, at least 900 px wide. A width above its source's is
refused, never upscaled.
Needs ImageMagick, avifenc and cwebp. Metadata stripped; the qualities, the widths and why: design.md, Hero stage.
Each hashed image is one `_headers` rule (tools/static-headers.mjs, 100 at most, test/build-prefix.test.ts keeps 20 spare).
HASH is the first 8 hex digits of the file's sha256: /img is cached for days, so a changed picture needs a new name.
Old files of each stem and width are deleted and the references in public/index.html are rewritten; run
`node tools/build-pages-cli.mjs` and the golden update after.
"""
import hashlib
import re
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / 'public' / 'img'
REFERENCES = (ROOT / 'public' / 'index.html',)
# (output stem, AVIF widths, WebP widths)
SETS = (
    ('hero-viewer', (750, 1100, 1600, 2000), (750, 1100, 1600)),
    ('hero-phone', (600, 900), (600, 900)),
)


def publish(encoded, stem, width, ext):
    """Move the encoded file to its hashed name and return (old name pattern, new name)."""
    name = f'{stem}-{width}.{hashlib.sha256(encoded.read_bytes()).hexdigest()[:8]}.{ext}'
    pattern = rf'{stem}-{width}(?:[-.][0-9a-f]{{8}})?\.{ext}'
    for old in OUT.glob(f'{stem}-{width}*.{ext}'):
        if re.fullmatch(pattern, old.name):
            old.unlink()
    (OUT / name).write_bytes(encoded.read_bytes())
    return pattern, name


def main():
    if len(sys.argv) not in (3, 5):
        sys.exit(__doc__.split('\n\n')[1])
    sources = sys.argv[1:3]
    avif_q, webp_q = (sys.argv[3], sys.argv[4]) if len(sys.argv) == 5 else ('49', '60')
    for source, (stem, avif_widths, _) in zip(sources, SETS):
        wide = int(subprocess.run(['magick', 'identify', '-format', '%w', source],
                                  check=True, capture_output=True, text=True).stdout)
        if wide < max(avif_widths):
            sys.exit(f'{source} is {wide} px wide, under the {max(avif_widths)} px {stem} ladder: no upscaling')
    renamed = []
    with tempfile.TemporaryDirectory() as tmp:
        for source, (stem, avif_widths, webp_widths) in zip(sources, SETS):
            for width in avif_widths:
                png = Path(tmp) / f'{stem}-{width}.png'
                subprocess.run(['magick', source, '-filter', 'Lanczos', '-resize', f'{width}x', '-strip', str(png)], check=True)
                avif = Path(tmp) / f'{stem}-{width}.avif'
                subprocess.run(['avifenc', '-q', avif_q, '-s', '4', '--ignore-exif', '--ignore-xmp', '--ignore-icc',
                                str(png), str(avif)], check=True)
                renamed.append(publish(avif, stem, width, 'avif'))
                if width in webp_widths:
                    webp = Path(tmp) / f'{stem}-{width}.webp'
                    subprocess.run(['cwebp', '-q', webp_q, '-m', '6', '-metadata', 'none', str(png), '-o', str(webp)], check=True)
                    renamed.append(publish(webp, stem, width, 'webp'))
    for path in REFERENCES:
        text = path.read_text()
        for pattern, name in renamed:
            text = re.sub(pattern, name, text)
        path.write_text(text)
    for _, name in renamed:
        print(name)


if __name__ == '__main__':
    main()
