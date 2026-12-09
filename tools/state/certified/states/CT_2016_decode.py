# Decode the 2016 CT Statement of Vote text layer: python CT_2016_decode.py <CT2016.pdf> <out.txt> (needs PyMuPDF).
# Its subset fonts carry no ToUnicode map. TimesNewRomanPSMT / -BoldMT keep the standard TrueType glyph order
# (GID = char code - 29); the other three subsets number their glyphs in order of first use, and the maps below were read
# off sheets rendering every glyph of each embedded subset font with its GID. ArialMT has a ToUnicode map.
import pymupdf, sys
SP = ' '
A1070 = {1:'D',2:'e',3:'m',4:'o',5:'c',6:'r',7:'a',8:'t',9:'i',10:SP,11:'P',12:'y',13:'R',14:'p',15:'u',16:'b',17:'l',18:'n',19:'L',
  20:'G',21:'C',22:'d',23:'K',24:'T',25:'J',26:'h',27:'s',28:'W',29:'S',30:'B',31:'k',32:'1',33:'9',34:'5',35:',',36:'3',37:'0',38:'4',39:'6',
  40:'8',41:'2',42:'7',43:SP,44:SP,45:'M',46:'g',47:'f',48:'F',49:'E',50:'v',51:'x',52:'H',53:'j',54:'z',55:'.',56:'w',57:'N',58:'A',59:'O',
  60:'U',61:'V',62:'I',63:'-',64:'*',65:'"',66:'(',67:')',68:'Z',69:"'",70:'Y',71:'Q',72:'q',73:SP,74:SP,75:SP,76:SP,77:'%'}
A1073 = {1:'S',2:'T',3:'A',4:'E',5:SP,6:'O',7:'F',8:'C',9:'N',10:'I',11:'U',12:'H',13:'R',14:'Y',15:'l',16:'e',17:'c',18:'t',19:'i',
  20:'o',21:'n',22:':',23:'1',24:'/',25:'0',26:'8',27:'2',28:'6',29:'-',30:'v',31:'m',32:'b',33:'r',34:'P',35:'s',36:'d',37:'a',38:'u',39:'z',
  40:'y',41:'g',42:'D',43:'f',44:'V',45:'W',46:'4',47:'9',48:'7',49:'5',50:'3',51:',',52:'w',53:'p',54:SP,55:'B',56:SP,57:'G',58:SP,59:'K',
  60:'L',61:SP,62:SP,63:SP,64:'.',65:'%',66:'[',67:']'}
T1075 = {1:'C',2:'o',3:'n',4:'e',5:'c',6:'t',7:'i',8:'u',9:SP,10:'S',11:'r',12:'a',13:'y',14:'f',15:',',16:'E',17:'l',18:'s',19:'D',20:'v'}
def dec(font, ch):
    g = ord(ch)
    if 'TimesNewRomanPS' in font: return chr(g + 29) if 3 <= g <= 97 else ('?' if g else SP)
    if font.endswith('Arial,Bold'): m = A1073
    elif font.endswith('TimesNewRoman,Bold'): m = T1075
    elif font.endswith('+Arial') or font == 'Arial': m = A1070
    else: return ch  # ArialMT: ToUnicode present
    if g not in m: raise SystemExit(f'unmapped glyph {g} in {font}')
    return m[g]


# Pages are printed rotated; every span is mapped into its own reading frame (along = text direction), words split where
# the gap between glyphs is wider than a fifth of the font size, then grouped into lines. Cells (gap > 6pt) joined by " | ".
d = pymupdf.open(sys.argv[1])
out = []
for pn, p in enumerate(d, 1):
    items = []  # (dirkey, Y, X0, X1, text)
    for b in p.get_text('rawdict')['blocks']:
        for l in b.get('lines', []):
            dx, dy = l['dir']
            for s in l['spans']:
                size = s['size']; w = ''; prev = None
                def proj(bb):
                    xs = [bb[0] * dx + bb[1] * dy, bb[2] * dx + bb[1] * dy, bb[0] * dx + bb[3] * dy, bb[2] * dx + bb[3] * dy]
                    return min(xs), max(xs)
                o = s['chars'][0]['origin'] if s['chars'] else (0, 0)
                Y = round(-o[0] * dy + o[1] * dx, 0)
                for c in s['chars']:
                    t = dec(s['font'], c['c'])
                    a0, a1 = proj(c['bbox'])
                    if t == SP:
                        if w: items.append(((round(dx), round(dy)), Y, x0, prev, w)); w = ''
                        continue
                    if w and a0 - prev > size * 0.2:
                        items.append(((round(dx), round(dy)), Y, x0, prev, w)); w = ''
                    if not w: x0 = a0
                    w += t; prev = a1
                if w: items.append(((round(dx), round(dy)), Y, x0, prev, w))
    items.sort(key=lambda r: (r[0], r[1], r[2]))
    lines = []
    for r in items:
        if lines and lines[-1][0] == r[0] and abs(lines[-1][1] - r[1]) <= 2: lines[-1][2].append(r)
        else: lines.append([r[0], r[1], [r]])
    out.append(f'=== page {pn}')
    for k, Y, ws in lines:
        ws.sort(key=lambda r: r[2])
        cells = []
        for (_, _, x0, x1, t) in ws:
            if cells and x0 - cells[-1][2] < 6: cells[-1][1] += ' ' + t; cells[-1][2] = x1
            else: cells.append([x0, t, x1])
        out.append(' | '.join(f'{c[1]}@{int(c[0])}' for c in cells))
open(sys.argv[2], 'w', encoding='utf8').write('\n'.join(out))
print('pages', d.page_count, 'lines', len(out))

