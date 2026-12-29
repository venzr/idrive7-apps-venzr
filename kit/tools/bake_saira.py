#!/usr/bin/env python3
"""Bake Saira (SIL OFL 1.1, https://github.com/Omnibus-Type/Saira) into apps/venzr_performance/saira.js, the glyph
atlases that app draws with (font.js there) in place of the kit's. Same format as bake_fonts.py's.

  num    numbers: slanted, equal-width digits      bold   titles, buttons, values: slanted
  label  small text: upright

Needs Pillow, fonttools and brotli. FONTDIR: the folder with saira-latin-wdth-normal.woff2 and
saira-latin-wdth-italic.woff2 (npm package @fontsource-variable/saira, files/); DEJAVU: DejaVuSans-Bold.ttf, for the
few signs Saira lacks (arrows, ticks, the box line).
"""
import json, os, sys, tempfile
from fontTools.ttLib import TTFont
from fontTools.varLib import instancer
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import bake_fonts as B
from PIL import ImageFont

FONTDIR = os.environ['FONTDIR']
DEJAVU = os.environ.get('DEJAVU', '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf')
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'apps', 'venzr_performance', 'saira.js')
TEXT, BIG = B.TEXT, '0123456789.,:-+%/ E'
SIGNS = 'μ│→←↑↓✓✕'
FAMILIES = {
    # family: (style, wdth, wght, equal-width digits, [(size, charset)])
    'label': ('normal', 84, 470, False, [(20, TEXT), (30, TEXT), (44, TEXT)]),
    'bold': ('italic', 84, 660, False, [(24, TEXT), (34, TEXT), (52, TEXT), (76, TEXT)]),
    'num': ('italic', 80, 640, True, [(48, TEXT), (78, BIG), (116, BIG), (176, BIG)]),
}


def instance(style, wdth, wght, tabular, tmp):
    f = instancer.instantiateVariableFont(TTFont(os.path.join(FONTDIR, 'saira-latin-wdth-%s.woff2' % style)), {'wdth': wdth, 'wght': wght})
    if tabular:
        gsub = f['GSUB'].table
        swap = {}
        for r in gsub.FeatureList.FeatureRecord:
            if r.FeatureTag == 'tnum':
                for i in r.Feature.LookupListIndex:
                    for st in gsub.LookupList.Lookup[i].SubTable:
                        swap.update(getattr(getattr(st, 'ExtSubTable', st), 'mapping', {}))
        for t in f['cmap'].tables:
            for c in range(48, 58):
                if t.cmap.get(c) in swap:
                    t.cmap[c] = swap[t.cmap[c]]
    f.flavor = None
    p = os.path.join(tmp, '%s-%s-%s.ttf' % (style, wdth, wght))
    f.save(p)
    return p


def main():
    out = {}
    with tempfile.TemporaryDirectory() as tmp:
        for fam, (style, wdth, wght, tab, sizes) in FAMILIES.items():
            path = instance(style, wdth, wght, tab, tmp)
            real = B.load
            out[fam] = []
            for size, chars in sizes:
                main_f, sign_f = ImageFont.truetype(path, size), ImageFont.truetype(DEJAVU, round(size * 0.8))

                class Both:                       # bake()'s font: the signs from DejaVu, everything else Saira
                    def getmetrics(self): return main_f.getmetrics()
                    def pick(self, ch): return sign_f if ch in SIGNS else main_f
                    def getbbox(self, ch, anchor): return self.pick(ch).getbbox(ch, anchor=anchor)
                    def getlength(self, ch): return self.pick(ch).getlength(ch)
                both = Both()
                B.load = lambda *a: both
                draw = B.ImageDraw.Draw

                class Pen:
                    def __init__(self, im): self.d = draw(im)
                    def text(self, xy, ch, font, fill, anchor): self.d.text(xy, ch, font=both.pick(ch), fill=fill, anchor=anchor)
                B.ImageDraw.Draw = Pen
                try:
                    s = B.bake(None, None, size, chars)
                finally:
                    B.ImageDraw.Draw = draw
                    B.load = real
                out[fam].append(s)
                print(fam, size, 'rows', s['atlasH'])
    with open(OUT, 'w', encoding='utf-8', newline='\n') as f:
        f.write("'use strict';\n// Made by kit/tools/bake_saira.py from Saira, (c) 2020 The Saira Project Authors, SIL Open Font License 1.1 (see NOTICE).\nmodule.exports = "
                + json.dumps(out, separators=(',', ':')) + ';\n')
    print(os.path.getsize(OUT) // 1024, 'KiB,', sum(s['atlasH'] for v in out.values() for s in v), 'atlas rows')


main()
