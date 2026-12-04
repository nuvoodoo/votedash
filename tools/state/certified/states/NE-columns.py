# Nebraska 2016 primary canvass book: its pages set two contests side by side, and the PDF's text layer gives the headings
# apart from their tables. This writes the book's lines in reading order from the word positions (pdfplumber).
# Per page: every "Total" row anchors a table (its number columns, the county rows below it, the "Candidate" header above
# it with names stacked over up to three lines, cut into one name per number column). Every other word forms heading lines
# and stray county rows. Items left of the page middle are read before items right of it, between items that span the
# middle (full-width headings, centered tables).
# Usage: python NE-columns.py book.pdf out.txt
import sys, re, pdfplumber

NUM = re.compile(r'^[\d,]+$')
isnum = lambda w: bool(NUM.match(w['text']))

def rows_of(words, tol=2.0):
    rows = []
    for w in sorted(words, key=lambda w: (w['top'], w['x0'])):
        if rows and abs(w['top'] - rows[-1][0]['top']) <= tol: rows[-1].append(w)
        else: rows.append([w])
    return [sorted(r, key=lambda w: w['x0']) for r in rows]

def page_items(pg, marks=('Candidate',), recs=None):
    W = pg.width
    words = [dict(w, text=re.sub('[‐-―]', '-', w['text']), id=i) for i, w in enumerate(pg.extract_words())]
    rows = rows_of(words)
    used, tables = set(), []
    # pass 1: tables = a Total row, its number columns, the county rows below it, the "Candidate" word above it
    for ri, r in enumerate(rows):
        for k, t in enumerate(r):
            if t['text'] != 'Total' or t['id'] in used: continue
            nums = []
            for w in r[k + 1:]:
                if not isnum(w): break
                nums.append(w)
            if not nums: continue
            x0, x1 = t['x0'] - 50, nums[-1]['x1'] + 8
            nxt = r[k + 1 + len(nums):]   # the next table to the right on the same row ends this one
            split, hx1 = None, W
            labs = []
            for w in nxt:
                if isnum(w): break
                labs.append(w)
            rest = nxt[len(labs):]
            if labs and labs[0]['text'] != 'Total' and len(rest) == len(nums) and all(isnum(w) for w in rest) and not any(w['text'] == 'Total' and w['x0'] > labs[0]['x0'] - 5 and abs(w['top'] - t['top']) < 400 for w in words):
                # one table whose counties run on in a right half that starts on the Total row (2016 primary, PSC District
                # Five): "Total 21,879 21,925 Harlan 315 275"; its names are printed again over the right half
                split, hx1 = nxt, nxt[0]['x0'] - 1
            elif nxt: x1 = min(x1, nxt[0]['x0'] - 1)
            # a single table whose counties run on in a second column on the same rows (2016 primary, 3rd District):
            # take the whole row when no other table stands to the right
            if not nxt and not any(w['text'] == 'Total' and w['x0'] > x1 and abs(w['top'] - t['top']) < 400 for w in words): x1 = W
            if split: x1 = W
            body, last = ([split] if split else []), t['top']
            for r2 in rows[ri + 1:]:
                ws = [w for w in r2 if w['x0'] >= x0 and w['x1'] <= x1 and w['id'] not in used]
                if not ws:
                    if r2[0]['top'] - last > 22: break
                    continue
                if r2[0]['top'] - last > 22 or not any(isnum(w) for w in ws) or isnum(ws[0]): break
                body.append(ws); last = r2[0]['top']
            cand = [w for w in words if w['text'] in marks and w['id'] not in used and t['top'] - 45 < w['top'] < t['top'] and x0 - 10 <= w['x0'] <= t['x1'] + 10]
            cand = max(cand, key=lambda w: w['top']) if cand else None
            # the marker's own phrase ("Subdistrict 03") is not a name
            mark = set()
            if cand:
                row = sorted([w for w in words if abs(w['top'] - cand['top']) <= 2 and w['x0'] >= cand['x0']], key=lambda w: w['x0'])
                last = cand
                for w in row:
                    if w is cand or w['x0'] - last['x1'] < 7: mark.add(w['id']); last = w
                    else: break
            for w in [t] + nums + [w for b in body for w in b] + ([cand] if cand else []): used.add(w['id'])
            if split:   # the names repeated over the right half
                for w in words:
                    if w['x0'] > hx1 and t['top'] - 45 < w['top'] < t['top'] - 1: used.add(w['id'])
            tables.append({'t': t, 'nums': nums, 'body': body, 'cand': cand, 'mark': mark, 'head': [], 'cols': [(w['x0'] + w['x1']) / 2 for w in nums]})
    # pass 2: names = the words from 13 pt above a table's "Candidate" word down to its Total row, each to the table (and
    # number column) nearest it
    # heading phrases ("Subdistrict Seven", "Nominated without Opposition") are never names
    heads = set()
    for r in rows_of([w for w in words if w['id'] not in used]):
        ph = []
        for w in r:
            if ph and w['x0'] - ph[-1][-1]['x1'] < 7: ph[-1].append(w)
            else: ph.append([w])
        for p in ph:
            if p[0]['text'] in ('Subdistrict', 'District', 'Subdivision', 'Nominated', 'Statutory', 'Republican', 'Democratic', 'Libertarian') and len(p) > 1:
                heads.update(w['id'] for w in p)
    for w in words:
        if w['id'] in used or w['id'] in heads: continue
        x = (w['x0'] + w['x1']) / 2
        best = None
        for T in tables:
            if not T['cand'] or not (T['cand']['top'] - 16 <= w['top'] < T['t']['top'] - 1) or w['id'] in T['mark']: continue
            d = min(abs(c - x) for c in T['cols'])
            if best is None or d < best[0]: best = (d, T)
        if best: best[1]['head'].append(w); used.add(w['id'])
    items = []
    for T in tables:
        t, nums, body, cand = T['t'], T['nums'], T['body'], T['cand']
        # each name phrase (words of one row less than 7 pt apart) goes to the number column nearest its center
        names = [[] for _ in nums]
        for r in rows_of(T['head']):
            ph = []
            for w in r:
                if ph and w['x0'] - ph[-1][-1]['x1'] < 7: ph[-1].append(w)
                else: ph.append([w])
            for p in ph:
                x = (p[0]['x0'] + p[-1]['x1']) / 2
                names[min(range(len(nums)), key=lambda i: abs(T['cols'][i] - x))].extend(p)
        lines = []
        nm = [' '.join(w['text'] for w in sorted(n, key=lambda w: (round(w['top']), w['x0']))) for n in names]
        if cand and recs is not None: recs.append({'nums': [w['text'] for w in nums], 'names': nm})
        if cand: lines += ['Candidate'] + nm
        lines.append(' '.join(w['text'] for w in [t] + nums))
        lines += [' '.join(w['text'] for w in b) for b in body]
        top = min([t['top']] + [w['top'] for w in T['head']] + ([cand['top']] if cand else []))
        items.append({'top': top, 'x0': (cand or t)['x0'], 'x1': nums[-1]['x1'], 'lines': lines})
    # the rest: heading phrases and stray county rows (a table's counties continued in the next column)
    for r in rows_of([w for w in words if w['id'] not in used]):
        segs = []
        for w in r:
            if segs and (w['x0'] - segs[-1][-1]['x1'] < 40 or isnum(w)): segs[-1].append(w)
            else: segs.append([w])
        for s in segs:
            items.append({'head': True, 'top': s[0]['top'], 'x0': s[0]['x0'], 'x1': s[-1]['x1'], 'lines': [' '.join(w['text'] for w in s)]})
    # reading order: headings that span the page's middle are read in place; between them, the items are cut into columns
    # by their left edges (a gap of 60 pt or more starts a new column) and read column by column, top to bottom
    mid = W / 2
    # (alone on its row: a centered name in a three-column page is not a heading)
    full = lambda it: it.get('head') and it['x0'] < mid - 3 and it['x1'] > mid + 3 and it['x1'] - it['x0'] >= 120 and not any(o is not it and abs(o['top'] - it['top']) <= 3 for o in items)
    items.sort(key=lambda it: it['top'])
    out, seg = [], []
    def flush():
        cols = []
        for it in sorted(seg, key=lambda it: it['x0']):
            if cols and it['x0'] - cols[-1][-1]['x0'] < 60: cols[-1].append(it)
            else: cols.append([it])
        for c in cols:
            for it in sorted(c, key=lambda it: it['top']): out.extend(it['lines'])
        seg.clear()
    for it in items:
        if full(it): flush(); out.extend(it['lines'])
        else: seg.append(it)
    flush()
    return out

def main(f, o, mode=None):
    out, recs = [], []
    with pdfplumber.open(f) as pdf:
        for pg in pdf.pages:
            if mode == '--names': page_items(pg, ('Candidate', 'County', 'District', 'Subdistrict', 'Subdivision'), recs)
            else: out += page_items(pg)
    if mode == '--names':
        import json
        open(o, 'w', encoding='utf-8', newline='\n').write(json.dumps(recs))
    else:
        open(o, 'w', encoding='utf-8', newline='\n').write('\n'.join(out) + '\n')

main(*sys.argv[1:4])