#!/usr/bin/env python3
"""render-icons: public/js/core/icons.js, the glyphs the scripts draw, from Lucide files,
public/js/core/message-icons.js, the message part's lazy tiles, public/js/library/icons.js, the library page's own set,
public/js/library/chrome-icons.js, its lazy sidebar and bars, and public/js/library/menu-icons.js, its
lazy menus, public/js/library/pane-icons.js, its lazy pane and large view (each apart, so no page carries another's), and
public/js/core/module-glyphs.js, the glyph each module wears.

Use: python3 -I tools/render-icons.py ICONS_DIR   (the owner's Lucide set, one <name>.svg per glyph), then
biome format --write on the files named above.
Each glyph's child elements and their attributes are copied as published; the pages' inline SVG carries the same.
"""
import json
import re
import sys
from pathlib import Path
from xml.etree import ElementTree

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / 'public' / 'js' / 'core' / 'icons.js'
# Glyph name used in the code -> Lucide file.
USED = {
    'presentation': 'presentation',
    'file-text': 'file-text',
    'image': 'image',
    'film': 'film',
    'link': 'link',
    # the kind tile's plain file and sheet (core/tiles.js)
    'file': 'file',
    'table': 'table',
    'check': 'check',
    'plus': 'plus',
    'x': 'x',
    'arrow-up-right': 'arrow-up-right',
    'chevron-up': 'chevron-up',
    'ellipsis': 'ellipsis',
    # core/toast.js: each tone's own glyph.
    'info': 'info',
    'circle-check': 'circle-check',
    'triangle-alert': 'triangle-alert',
    'circle-x': 'circle-x',
    # auth/stepup.js's pill
    'shield-check': 'shield-check',
}
MESSAGE_OUT = ROOT / 'public' / 'js' / 'core' / 'message-icons.js'
# The message part's tiles (core/message.js), whole: it loads apart from icons.js.
MESSAGE_USED = {
    'building-2': 'building-2',
    'circle-check': 'circle-check',
    'circle-x': 'circle-x',
    'clock': 'clock',
    'cloud-off': 'cloud-off',
    'file-text': 'file-text',
    'file-x': 'file-x',
    'hourglass': 'hourglass',
    'log-in': 'log-in',
    'monitor': 'monitor',
    'monitor-x': 'monitor-x',
    'play': 'play',
    'presentation': 'presentation',
    'scan-line': 'scan-line',
    'shield-x': 'shield-x',
    'ticket': 'ticket',
    'ticket-x': 'ticket-x',
    'triangle-alert': 'triangle-alert',
    'users-round': 'users-round',
    'wifi-off': 'wifi-off',
}
FILES_OUT = ROOT / 'public' / 'js' / 'library' / 'icons.js'
# Only glyphs the library page draws that USED does not hold.
FILES_USED = {
    'folder': 'folder',
    'arrow-up': 'arrow-up',
    'arrow-down': 'arrow-down',
    'chevron-right': 'chevron-right',
    'panel-left': 'panel-left',
    'panel-right': 'panel-right',
    'minus': 'minus',
}
CHROME_OUT = ROOT / 'public' / 'js' / 'library' / 'chrome-icons.js'
# What the lazy sidebar, dock and storage bar draw beyond the sets above (first paint carries only the list's).
CHROME_USED = {
    'clock': 'clock',
    'trash-2': 'trash-2',
    'search': 'search',
    'upload': 'upload',
    'folder-plus': 'folder-plus',
    'square-check': 'square-check',
    'folder-input': 'folder-input',
    # the writes' and uploads' toasts (library/writes.js, upload.js)
    'wifi-off': 'wifi-off',
    'undo-2': 'undo-2',
    'redo-2': 'redo-2',
    # the sidebar's way to the member's own page
    'globe': 'globe',
    # that page's picture before it has a name
    'user-round': 'user-round',
    # its link as a code
    'qr-code': 'qr-code',
}
MENU_OUT = ROOT / 'public' / 'js' / 'library' / 'menu-icons.js'
# What the lazy menus draw beyond the sets above.
MENU_USED = {
    'pencil': 'pencil',
    'download': 'download',
    'rotate-ccw': 'rotate-ccw',
    'copy': 'copy',
    'info': 'info',
    'pin': 'pin',
    'maximize': 'maximize-2',
    'mail': 'mail',
    'folder-search': 'folder-search',
    'folder-up': 'folder-up',
    'arrow-up-down': 'arrow-up-down',
    'arrow-left': 'arrow-left',
    'arrow-right': 'arrow-right',
    'share': 'share',
    'square-minus': 'square-minus',
    # the columns menu's glyphs (presentation is in the core set)
    'calendar-clock': 'calendar-clock',
    'calendar-plus': 'calendar-plus',
    'hard-drive': 'hard-drive',
    'shapes': 'shapes',
    'gallery-horizontal-end': 'gallery-horizontal-end',
}


PANE_OUT = ROOT / 'public' / 'js' / 'library' / 'pane-icons.js'
# What the lazy pane and large view draw beyond the sets above.
PANE_USED = {
    'chevron-left': 'chevron-left',
    'play': 'play',
}


MODULE_OUT = ROOT / 'public' / 'js' / 'core' / 'module-glyphs.js'
# The glyph each module, or a module's face, wears (core/module-icons.js).
MODULE_USED = {
    'chess': 'chess-knight',
    'clock': 'clock',
    'stopwatch': 'timer',
    'timer': 'hourglass',
    'scoreboard': 'trophy',
    'poll': 'chart-column',
    'quiz': 'message-circle-question-mark',
    'wheel': 'loader-pinwheel',
    'module': 'shapes',
}


def parts(path):
    root = ElementTree.fromstring(path.read_text())
    out = []
    for child in root:
        tag = re.sub(r'^\{.*\}', '', child.tag)
        attrs = dict(child.attrib)
        out.append(attrs['d'] if tag == 'path' and list(attrs) == ['d'] else [tag, attrs])
    return out


def write(icons, out, const, used):
    lines = ['// Generated by tools/render-icons.py (Lucide, ISC); not edited by hand.',
             '/** @import {IconPart} from "../icon-part.js" */',
             f'export const {const} = /** @satisfies {{Record<string, IconPart[]>}} */ ({{']
    for name, file in used.items():
        body = json.dumps(parts(icons / f'{file}.svg'), separators=(', ', ': '))
        lines.append(f'  {json.dumps(name)}: {body},')
    lines.append('});')
    out.write_text('\n'.join(lines) + '\n')


def main():
    icons = Path(sys.argv[1])
    write(icons, OUT, 'ICONS', USED)
    write(icons, MESSAGE_OUT, 'MESSAGE_ICONS', MESSAGE_USED)
    write(icons, FILES_OUT, 'LIBRARY_ICONS', FILES_USED)
    write(icons, CHROME_OUT, 'CHROME_ICONS', CHROME_USED)
    write(icons, MENU_OUT, 'MENU_ICONS', MENU_USED)
    write(icons, PANE_OUT, 'PANE_ICONS', PANE_USED)
    write(icons, MODULE_OUT, 'MODULE_ICONS', MODULE_USED)


if __name__ == '__main__':
    main()
