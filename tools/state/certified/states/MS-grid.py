"""Read a Mississippi SOS "Statewide Election Management System" Official Recapitulation PDF (county columns x
candidate rows, contest headings in bold) into JSON on stdout:
[{ page, counties: [...], rows: [{ office, name, party, cells: [...] }] }]
cells are the printed strings per county column ('' when blank, 'X' when the county is outside the district); a cell
printed across two lines (a long TOTAL wraps its last digit) is joined. Used by MS.js; needs PyMuPDF.
"""
import sys, json, re, pymupdf


def spans(page):
    out = []
    m = page.rotation_matrix  # pages stored rotated (2016 Republican primary) are read as they are displayed
    rm = pymupdf.Matrix(m.a, m.b, m.c, m.d, 0, 0)
    for b in page.get_text('dict')['blocks']:
        for l in b.get('lines', []):
            if page.rotation:
                d = pymupdf.Point(l['dir']) * rm
                l = dict(l, dir=(d.x, d.y))
            for s in l['spans']:
                t = s['text'].strip()
                if t:
                    x0, y0, x1, y1 = pymupdf.Rect(s['bbox']) * m if page.rotation else s['bbox']
                    out.append(dict(t=t, x0=x0, y0=y0, x1=x1, y1=y1, bold=bool(s['flags'] & 16) or 'Bold' in s['font'], rot=abs(l['dir'][1]) > 0.1, ital=bool(s['flags'] & 2)))
    return out


NUM = re.compile(r'^(X|\d[\d,]*)$')


def page_grid(page):
    S = spans(page)
    hdr = [s for s in S if s['t'].startswith('Names') or 'Names of Counties' in s['t']]
    if not hdr:
        return None
    edge = min(s['x0'] for s in hdr) - 1
    top = max(s['y1'] for s in hdr)
    body = [s for s in S if s['bold'] and s['x1'] <= edge + 2 and s['y0'] > top]
    # the body starts at the first bold heading or the first printed figure, whichever is higher (a page can begin with
    # the rows of a contest whose heading closed the page before)
    first = min([s['y0'] for s in body] + [s['y0'] for s in S if s['x0'] >= edge and s['y0'] > top and NUM.match(s['t'])] + [1e9])
    # county names: everything right of the label edge between the "Names of Counties" header and the first heading
    cs = [s for s in S if s['x0'] >= edge - 2 and top - 2 <= s['y0'] and s['y1'] <= first + 1 and not NUM.match(s['t'])]
    cols = []
    for s in sorted(cs, key=lambda s: (s['x0'] + s['x1']) / 2):
        c = (s['x0'] + s['x1']) / 2
        if cols and abs(cols[-1]['c'] - c) < 8:
            cols[-1]['t'].append(s); continue
        cols.append(dict(c=c, t=[s]))
    names = [' '.join(x['t'] for x in sorted(c['t'], key=lambda s: (s['y0'], s['x0']))) for c in cols]
    centers = [c['c'] for c in cols]
    if not cols:
        return None
    width = (centers[-1] - centers[0]) / max(1, len(centers) - 1) if len(centers) > 1 else 40
    # label-area lines below the header
    lab = sorted([s for s in S if s['x1'] <= edge + 2 and s['y0'] >= first - 1], key=lambda s: (round(s['y0'], 0), s['x0']))
    vals = [s for s in S if s['x0'] > edge and s['y0'] >= first - 1 and NUM.match(s['t'])]
    footer = min([s['y0'] for s in S if s['t'].startswith('Statewide Election') or s['t'].startswith('Page')] + [1e9])
    lab = [s for s in lab if s['y0'] < footer - 1]
    vals = [s for s in vals if s['y0'] < footer - 1]
    # a value printed directly under another in the same cell (right edges aligned, touching) is that cell wrapping
    for v in vals:
        v['wrap'] = any(w is not v and abs(w['x1'] - v['x1']) < 1.5 and abs(w['y1'] - v['y0']) < 1.0 for w in vals)
    # candidate rows start at every label y that has values on the same baseline
    vy = sorted(set(round(v['y0'], 0) for v in vals if not v['wrap']))
    starts = []
    for y in vy:
        if not starts or y - starts[-1] > 3:
            if any(abs(l['y0'] - y) < 3 and not l['bold'] for l in lab):
                starts.append(y)
    rows, office, pending = [], None, []
    heads = sorted([l for l in lab if l['bold']], key=lambda s: s['y0'])
    for i, y in enumerate(starts):
        ny = starts[i + 1] if i + 1 < len(starts) else footer
        # heading = bold lines above this row and below the previous row
        py = starts[i - 1] if i else first - 5
        hb = [h for h in heads if py < h['y0'] < y - 1]
        if hb:
            # a heading block is the bold lines that follow one another
            office = ' '.join(h['t'] for h in hb)
        line = [l for l in lab if not l['bold'] and y - 3 < l['y0'] and l['y0'] < ny - 1]
        # heading lines of the next contest are bold, so not in `line`
        # name lines stop where a bold heading begins
        nh = [h['y0'] for h in heads if h['y0'] > y]
        lim = min(nh + [ny])
        # the party is printed right-aligned in the second half of the label column, sometimes over two lines
        left = min([l['x0'] for l in lab] + [edge])
        pb = sorted([l for l in line if l['x0'] > left + 0.5 * (edge - left) and l['y0'] < lim - 1], key=lambda s: s['y0'])
        party = ' '.join(l['t'] for l in pb)
        namebits = [l for l in line if l not in pb]
        name = ' '.join(l['t'] for l in sorted(namebits, key=lambda s: (s['y0'], s['x0'])) if l['y0'] < lim - 1)
        cells = [''] * len(centers)
        mine = sorted([v for v in vals if y - 3 < v['y0'] < min(lim, ny) - 1], key=lambda s: (s['y0'], s['x0']))
        for v in mine:
            k = min(range(len(centers)), key=lambda j: abs(centers[j] - (v['x1'] - width * 0.3)))
            cells[k] = (cells[k] + v['t']) if v['y0'] > y + 3 else (v['t'] if not cells[k] else cells[k] + v['t'])
        rows.append(dict(office=office, name=name, party=party, cells=cells))
    # a heading printed after the last row heads the rows at the top of the next page down
    last = starts[-1] if starts else -1
    tail = ' '.join(h['t'] for h in heads if h['y0'] > last + 3) or None
    return dict(counties=names, rows=rows, tail=tail)


def page_xls(page, nohdr=False):
    """A spreadsheet printed to PDF (2019 party primary results): the top line repeats the print title and the county
    names; candidate rows have numbers right-aligned under the county names; contest headings are bold lines without
    numbers. Rows before the first heading on a page continue the previous page's contest (office None)."""
    S = [s for s in spans(page) if not re.search(r'\.xlsx|^Page \d+ of \d+$', s['t'])]
    if not S:
        return None
    y0 = min(s['y0'] for s in S)
    top = sorted([s for s in S if abs(s['y0'] - y0) < 3 or s['rot']], key=lambda s: s['x0'])
    title, heads = top[0], top[1:]
    cols = [dict(t=h['t'], x1=h['x1'], x0=h['x0']) for h in heads]
    edge = min(h['x0'] for h in heads) - 2
    body = [s for s in S if s['y0'] > y0 + 3 and not s['rot']]
    if nohdr:
        # the county names are printed slanted and clipped (2016 Republican primary): columns are the right edges the
        # figures are aligned to; MS.js names them from the county order of the sheet
        body = [s for s in S if not s['rot'] and not re.search(r'xlsx|^Page \d', s['t']) and s['y0'] > y0 + 3]
        xs = sorted(s['x1'] for s in body if NUM.match(s['t'].replace(' ', '')) and s['x0'] > 150)
        cl = []
        for x in xs:  # one column's figures are not all aligned alike (Carroll), so chain right edges within 30pt
            if cl and x - cl[-1][-1] < 30: cl[-1].append(x)
            else: cl.append([x])
        if not cl:
            return None
        cols = [dict(t=str(i), x1=(min(c) + max(c)) / 2, x0=min(c) - 30) for i, c in enumerate(cl)]
        edge = min(c['x0'] for c in cols) - 2
    lines = []
    for s in sorted(body, key=lambda s: (s['y0'], s['x0'])):
        if lines and abs(lines[-1][0]['y0'] - s['y0']) < 3:
            lines[-1].append(s)
        else:
            lines.append([s])
    rows, office, pend = [], None, []
    for ln in lines:
        lab = [s for s in ln if s['x1'] <= edge + 1]
        val = [s for s in ln if s['x0'] > edge - 30 and NUM.match(s['t'].replace(' ', ''))]
        name = ' '.join(s['t'] for s in lab if s not in val)
        cells = [''] * len(cols)
        for v in val:
            k = min(range(len(cols)), key=lambda j: abs(cols[j]['x1'] - v['x1']))
            cells[k] = v['t'].replace(' ', '')
        if any(s['bold'] for s in lab):
            pend.append(name)
            if val:  # a figure printed on a heading line: handed to MS.js, which places it on the contest's next row
                office = ' '.join(pend); pend = []
                rows.append(dict(office=office, name=None, hv=True, party='', cells=cells))
            continue
        if not name:
            continue
        if pend:
            office = ' '.join(pend); pend = []
        rows.append(dict(office=office, name=name, party='', cells=cells))
    if pend:  # a heading closing the page heads the rows at the top of the next page down
        rows.append(dict(office=' '.join(pend), name=None, hv=True, party='', cells=[''] * len(cols)))
    return dict(counties=[c['t'] for c in cols], title=title['t'], rows=rows)


def doc_ctab(doc):
    """County rows x candidate columns ("Counties / Candidates" tables of the 2016 Democratic primary; a table runs on
    over the next page). Candidate names are the italic line under "Candidates"; figures are right-aligned, so a figure
    belongs to the last candidate column starting left of its right edge. Returns
    [{ page, cands: [...], rows: [[county, [cells]]] }] (the Totals row included)."""
    tables, cur = [], None
    for i, page in enumerate(doc):
        S = [s for s in spans(page)]
        lines = []
        for s in sorted(S, key=lambda s: (s['y0'], s['x0'])):
            if lines and abs(lines[-1][0]['y0'] - s['y0']) < 3:
                lines[-1].append(s)
            else:
                lines.append([s])
        for ln in lines:
            ital = [s for s in ln if s.get('ital')]
            if ital:
                cur = dict(page=i + 1, cands=sorted([dict(t=s['t'], x0=s['x0']) for s in ital], key=lambda c: c['x0']), rows=[]); tables.append(cur)
            ln = [s for s in ln if not s.get('ital')]
            if not ln or cur is None or ln[0]['t'] in ('Counties', 'Candidates') or not re.match(r'^[A-Za-z]', ln[0]['t']):
                continue
            name = ' '.join(s['t'] for s in ln if not NUM.match(s['t']))
            cells = [''] * len(cur['cands'])
            for v in [s for s in ln if NUM.match(s['t'])]:
                ks = [j for j, c in enumerate(cur['cands']) if c['x0'] < v['x1'] - 2]
                cells[ks[-1] if ks else 0] = v['t']
            cur['rows'].append([name, cells])
    for t in tables:
        t['cands'] = [c['t'] for c in t['cands']]
    return tables


doc = pymupdf.open(sys.argv[1])
mode = sys.argv[2] if len(sys.argv) > 2 else 'grid'
out = []
for i, p in enumerate(doc):
    if mode == 'ctab':
        out = doc_ctab(doc); break
    g = page_xls(p) if mode == 'xls' else page_xls(p, True) if mode == 'xlsnohdr' else page_grid(p)
    if g:
        g['page'] = i + 1
        out.append(g)
sys.stdout.write(json.dumps(out))

