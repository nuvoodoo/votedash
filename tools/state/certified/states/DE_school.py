# Reads Delaware Department of Elections school-election results PDFs (text layer) by word position and prints JSON:
#   { file: { head: [first lines of page 1], groups: [ { page, title, voteFor, cands: [name], totals: [votes per cand],
#     tvc, over, under, ct, rows: [[label, [votes per cand]]] } ] } }
# Used by DE.js (school board elections and school referenda). PDFs whose text layer is empty (scans) yield no groups.
import sys, json, re, os
import pymupdf as fitz

NUM = re.compile(r'^\(?[\d,]+\)?$')
STOP = {'total', 'votes', 'cast', 'contest', '*overvotes', '**undervotes', 'overvotes', 'undervotes', 'polling', 'locations', 'location'}
JUNK = re.compile(r'Official Results|School Board Election|School District Referendum|Referendum|State of Delaware|Department of Elections|County Office|Page \d+ of|^https?://|Phone:|Dover DE|Wilmington DE|Georgetown DE|Carvel|Governors Ave|Enterprise Pl|N Race St|PO Box|^Ste \d+|^STE \d+|State Election Commissioner|^\*|^\d{4} [A-Za-z ]*(School Board|Referend)|^[A-Z][a-z]+ \d{1,2}, \d{4}$|^In witness|^be executed|^Anthony|^State Election|^Director|^Deputy|certificate', re.I)

def lines_of(page):
    words = page.get_text('words')
    words.sort(key=lambda w: ((w[1] + w[3]) / 2, w[0]))
    lines = []
    for w in words:
        yc = (w[1] + w[3]) / 2
        if lines and abs(lines[-1]['y'] - yc) <= 5.0:
            lines[-1]['w'].append(w)
        else:
            lines.append({'y': yc, 'w': [w]})
    for l in lines:
        l['w'].sort(key=lambda w: w[0])
        l['t'] = ' '.join(w[4] for w in l['w'])
    return lines

def numbers(l):
    out = []
    for w in reversed(l['w']):
        if NUM.match(w[4]):
            out.append(((w[0] + w[2]) / 2, int(w[4].replace(',', '').strip('()'))))
        else:
            break
    return list(reversed(out))

def label(l, n):
    k = len(l['w']) - len(n)
    return ' '.join(w[4] for w in l['w'][:k])

def xc(w):
    return (w[0] + w[2]) / 2

def parse(path):
    doc = fitz.open(path)
    out = {'head': [], 'groups': []}
    for pi, page in enumerate(doc):
        L = lines_of(page)
        if pi == 0:
            out['head'] = [l['t'] for l in L[:30]]
        out.setdefault('lines', []).extend(l['t'] for l in L)
        i = 0
        anchor = 0
        while i < len(L):
            m = re.match(r'^VOTE FOR (\d+)', L[i]['t'], re.I)
            if not m:
                i += 1
                continue
            vf = int(m.group(1))
            j = i + 1
            while j < len(L) and not re.match(r'^Totals?\b', L[j]['t'], re.I) and not re.match(r'^VOTE FOR', L[j]['t'], re.I):
                j += 1
            if j >= len(L) or not re.match(r'^Totals?\b', L[j]['t'], re.I):
                i += 1
                continue
            tot = numbers(L[j])
            ncol = len(tot)
            cx = [c[0] for c in tot]
            k = i + 1
            while k < j and len(numbers(L[k])) < ncol:
                k += 1
            head = L[i + 1:k]
            hw = [w for hl in head for w in hl['w']]
            over = any(w[4].lower().strip('*') == 'overvotes' for w in hw)
            ends = sorted({min(range(ncol), key=lambda c: abs(cx[c] - xc(w))) for w in hw if w[4].lower() == 'contest'})
            if len(ends) < 2:
                ends = [ncol - 1]
            # title lines: between anchor and the VOTE FOR line, after the last "Official Results"
            pre = L[anchor:i]
            for q in range(len(pre) - 1, -1, -1):
                if re.search(r'Official Results', pre[q]['t'], re.I):
                    pre = pre[q + 1:]
                    break
            tl = [x for x in pre if not JUNK.search(x['t'])]
            # candidate columns of every group, and the header text stacks (cells of words, joined down the lines)
            allcc = []
            s0 = 0
            for e in ends:
                nc = e - s0 + 1 - (4 if over else 2)
                allcc += list(range(s0, s0 + max(nc, 0)))
                s0 = e + 1
            stacks = []
            for hl in head:
                cells = []
                for w in hl['w']:
                    if w[4].lower() in STOP:
                        continue
                    if cells and w[0] - cells[-1][-1][2] < 7:
                        cells[-1].append(w)
                    else:
                        cells.append([w])
                for cell in cells:
                    cxm = (cell[0][0] + cell[-1][2]) / 2
                    near = [s for s in stacks if abs(s['x'] - cxm) < 30]
                    if near:
                        s = min(near, key=lambda s: abs(s['x'] - cxm))
                        s['t'].append(' '.join(w[4] for w in cell))
                        s['x'] = (s['x'] + cxm) / 2
                    else:
                        stacks.append({'x': cxm, 't': [' '.join(w[4] for w in cell)]})
            stacks.sort(key=lambda s: s['x'])
            if len(stacks) == len(allcc):
                byname = {c: ' '.join(s['t']) for c, s in zip(allcc, stacks)}
            else:
                byname = None
            start = 0
            for gi, e in enumerate(ends):
                ncand = e - start + 1 - (4 if over else 2)
                if ncand < 1:
                    start = e + 1
                    continue
                cc = list(range(start, start + ncand))
                if byname is not None:
                    cands = [byname[c] for c in cc]
                else:
                    names = {c: [] for c in cc}
                    for hl in head:
                        for w in hl['w']:
                            if w[4].lower() in STOP:
                                continue
                            best = min(cc, key=lambda c: abs(cx[c] - xc(w)))
                            names[best].append((round(hl['y'] / 3), w[0], w[4]))
                    cands = [' '.join(t[2] for t in sorted(names[c])) + ' ?' for c in cc]
                # group title: words of the title lines nearest this group's columns
                if len(ends) > 1:
                    gx = [(cx[start] + cx[e]) / 2 for start, e in zip([0] + [x + 1 for x in ends[:-1]], ends)]
                    tw = []
                    for x in tl:
                        ws = [w for w in x['w'] if min(range(len(ends)), key=lambda g: abs(gx[g] - xc(w))) == gi]
                        if ws:
                            tw.append(' '.join(w[4] for w in ws))
                    title = ' | '.join(tw)
                else:
                    title = ' | '.join(x['t'] for x in tl)
                rows = []
                for r in range(k, j):
                    n = numbers(L[r])
                    if len(n) >= ncol:
                        n = n[-ncol:]
                        rows.append([label(L[r], n), [v for _, v in n][start:start + ncand]])
                tv = [c[1] for c in tot]
                out['groups'].append({'page': pi + 1, 'title': title, 'voteFor': vf, 'cands': cands, 'totals': tv[start:start + ncand],
                                      'tvc': tv[start + ncand], 'over': tv[start + ncand + 1] if over else None, 'under': tv[start + ncand + 2] if over else None,
                                      'ct': tv[e], 'rows': rows})
                start = e + 1
            anchor = j + 1
            i = j + 1
    return out

DATE = re.compile(r'^[A-Z][a-z]+ \d{1,2},? \d{4}$')
TITLE = re.compile(r'district|at-?large|term|expires|member|nominating|seat|section|question|authori', re.I)
TOTALROW = re.compile(r'^(grand )?totals?$', re.I)
LABELS = {'building', 'machine', 'polling', 'place', 'location', 'locations', 'precinct', 'school', 'absentee', 'votes', 'vote', 'count'}

def parse_table(path):
    """Tables with one polling place per row and a Total / Grand Total row (2016-2021 layouts)."""
    doc = fitz.open(path)
    out = {'head': [], 'groups': []}
    ANCH = []
    for pi, page in enumerate(doc):
        L = lines_of(page)
        if pi == 0:
            out['head'] = [l['t'] for l in L[:30]]
        out.setdefault('lines', []).extend(l['t'] for l in L)
        ANCH.extend((L, q) for q, x in enumerate(L) if re.match(r'^(Machine|Building)\b', x['t']))
        for j, lj in enumerate(L):
            tot = numbers(lj)
            lab = label(lj, tot) if tot else ''
            if not tot or not TOTALROW.match(lab.strip()):
                continue
            ncol = len(tot)
            # data rows above
            r = j - 1
            rows = []
            while r >= 0:
                n = numbers(L[r])
                if len(n) >= ncol and label(L[r], n[-ncol:]).strip():
                    n = n[-ncol:]
                    rows.insert(0, [label(L[r], n), [v for _, v in n]])
                    r -= 1
                else:
                    break
            if not rows:
                continue
            if any(re.match(r'^Total for All', x[0], re.I) for x in rows):
                rows = [x for x in rows if re.match(r'^(Total for All|Absentee)', x[0], re.I)]
            first = r + 1
            # header: lines above the first data row, back to the previous table / page top
            h = first - 1
            head = []
            while h >= 0 and not re.search(r'Official Results|Election\b.*\d{4}$|^State of Delaware|Department of Elections|County Office|Referendum', L[h]['t'], re.I) and len(numbers(L[h])) < max(2, ncol - 1) and (first - h) <= 8:
                head.insert(0, L[h]); h -= 1
            cx = [c[0] for c in tot]
            tl = [x for x in head if TITLE.search(x['t'])]
            nl = [x for x in head if x not in tl]
            # title cells and name stacks
            def cells_of(lines, skip=()):
                res = []
                for hl in lines:
                    cs = []
                    for w in hl['w']:
                        if cs and w[0] - cs[-1][-1][2] < 6 and not (w[4].lower() in ('total', 'overvotes', '*overvotes', 'undervotes', '**undervotes', 'contest') and cs[-1][-1][4].lower() != 'contest'):
                            cs[-1].append(w)
                        else:
                            cs.append([w])
                    for c in cs:
                        ws = [w for w in c if w[4].lower() not in skip]
                        if ws:
                            res.append((hl['y'], (ws[0][0] + ws[-1][2]) / 2, ' '.join(w[4] for w in ws)))
                return res
            stacks = []
            for y, x, t in cells_of(nl, LABELS):
                if DATE.match(t):
                    continue
                near = [s for s in stacks if abs(s['x'] - x) < 30]
                if near:
                    s = min(near, key=lambda s: abs(s['x'] - x)); s['t'].append(t); s['x'] = (s['x'] + x) / 2
                else:
                    stacks.append({'x': x, 't': [t]})
            stacks.sort(key=lambda s: s['x'])
            names = [' '.join(s['t']) for s in stacks]
            if len(names) != ncol:
                for AL, q in reversed(ANCH):
                    done = False
                    for back in (1, 0):
                        st2 = []
                        for y, x, t in cells_of(AL[max(0, q - back):q + 1], LABELS):
                            near = [s for s in st2 if abs(s['x'] - x) < 30]
                            if near:
                                s = min(near, key=lambda s: abs(s['x'] - x)); s['t'].append(t); s['x'] = (s['x'] + x) / 2
                            else:
                                st2.append({'x': x, 't': [t]})
                        st2.sort(key=lambda s: s['x'])
                        if len(st2) == ncol:
                            names = [' '.join(s['t']) for s in st2]
                            done = True
                            break
                    if done:
                        break
            # drop a turnout column
            cols = list(range(ncol))
            if len(names) != ncol:
                nm = names + ['?'] * (ncol - len(names))
                names = nm[:ncol]
            turn = [i for i, nme in enumerate(names) if re.match(r'^(voters|total voters|turnout|ballots)', nme, re.I)]
            extra = {}
            for i, nme in enumerate(names):
                k = 'tvc' if re.match(r'^(total( cast| votes( cast)?)?|for 1 cast)$', nme, re.I) else 'ct' if re.match(r'^contest total$', nme, re.I) else 'over' if re.match(r'^\*+overvotes$|^overvotes$', nme, re.I) else 'under' if re.match(r'^\*+undervotes$|^undervotes$', nme, re.I) else None
                if k:
                    extra[k] = tot[i][1]
            cand_cols = [i for i in cols if i not in turn and not re.match(r'^(total( cast| votes( cast)?)?|for 1 cast|contest total|\*+overvotes|overvotes|\*+undervotes|undervotes)$', names[i], re.I)]
            tcells = cells_of(tl)
            # group titles
            groups = []
            tc = [c for c in tcells if re.search(r'district|at-?large|nominating|member|seat', c[2], re.I) and not re.match(r'^term', c[2], re.I)]
            if len(tc) > 1 and len({round(c[1] / 20) for c in tc}) > 1:
                # one group per title column: assign candidate columns to the nearest title column
                anchors = sorted({round(c[1]) for c in tc})
                gcols = {a: [] for a in anchors}
                for i in cand_cols:
                    gcols[min(anchors, key=lambda a: abs(a - cx[i]))].append(i)
                for a in anchors:
                    t = ' '.join(c[2] for c in sorted(tcells, key=lambda c: (round(c[0] / 4), c[1])) if abs(c[1] - a) < 80 or min(anchors, key=lambda aa: abs(aa - c[1])) == a)
                    groups.append((t, gcols[a]))
            else:
                groups.append((' '.join(c[2] for c in sorted(tcells, key=lambda c: (round(c[0] / 4), c[1]))), cand_cols))
            for t, gc in groups:
                if not gc:
                    continue
                out['groups'].append({'page': pi + 1, 'title': t, 'voteFor': None, 'cands': [names[i] for i in gc], 'totals': [tot[i][1] for i in gc],
                                      'tvc': extra.get('tvc'), 'over': extra.get('over'), 'under': extra.get('under'), 'ct': extra.get('ct'), 'rows': [[a, [b[i] for i in gc]] for a, b in rows], 'kind': 'table', 'turnout': [tot[i][1] for i in turn]})
    return out

def parse_kent(path):
    """Kent County combined board results 2016-2018: one section per district, a row per candidate, polling-place columns then VOTE COUNT."""
    doc = fitz.open(path)
    out = {'head': [], 'groups': [], 'lines': []}
    sec = None
    for pi, page in enumerate(doc):
        L = lines_of(page)
        if pi == 0:
            out['head'] = [l['t'] for l in L[:30]]
        out['lines'].extend(l['t'] for l in L)
        for l in L:
            n = numbers(l)
            t = re.sub(r'\s+', ' ', l['t']).strip()
            if not n and re.search(r'AT[- ]?LARGE', t, re.I) and re.search(r'TERM', t, re.I):
                m = re.match(r'^(.*?)\s+(AT[- ]?LARGE.*)$', t, re.I)
                sec = {'district': m.group(1).title(), 'seat': m.group(2).title(), 'cands': [], 'totals': [], 'sums': [], 'cols': None}
                out['groups'].append({'page': pi + 1, 'title': m.group(2).title(), 'district': sec['district'], 'voteFor': None, 'cands': sec['cands'], 'totals': sec['totals'], 'sums': sec['sums'], 'tvc': None, 'over': None, 'under': None, 'ct': None, 'rows': [], 'kind': 'kent'})
                continue
            if sec is None:
                continue
            if re.match(r'^ABSENTEE', t) and not n:
                continue
            if n and len(n) >= 3:
                lab = label(l, n).strip()
                if not lab:
                    continue
                sec['cands'].append(lab)
                sec['totals'].append(n[-1][1])
                sec['sums'].append(sum(v for _, v in n[:-1]))
    out['groups'] = [g for g in out['groups'] if g['cands']]
    return out

if __name__ == '__main__':
    res = {}
    for f in sys.argv[1:]:
        r = parse(f)
        if not r['groups']:
            r = parse_table(f)
        if not r['groups'] and re.search(r'KENT COUNTY SCHOOL BOARD ELECTION', ' '.join(r['head']), re.I):
            r = parse_kent(f)
        res[os.path.basename(f)] = r
    sys.stdout.buffer.write(json.dumps(res).encode('utf-8'))
