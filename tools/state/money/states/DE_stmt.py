"""Delaware CFRS filed reports: reads each report's STATEMENT OF ACCOUNT BALANCE by word position.

pdftotext -layout breaks the statement's amount column out of line order (a value printed on its label's row can come
out a line early or late, and a row the form leaves blank shifts every later amount), so each amount is matched to the
label whose row it sits on (the box labelled 1., A.-J., 4., 5., 6., 7.). Usage: python -I DE_stmt.py list.txt outdir
(list.txt = one PDF path per line); writes outdir/{pdf name}.json = {"begin","A".."J","end","i5","i6","i7"} in cents, null
where the form printed no amount on that row, "N/A" read as 0."""
import json, os, re, sys
import pymupdf

AMT = re.compile(r'^\(?-?\$?\(?(-?[\d,]+\.\d\d)\)?$')


def cents(w):
    m = AMT.match(w)
    if not m:
        return None
    v = round(float(m.group(1).replace(',', '')) * 100)
    return -v if ('(' in w or w.startswith('-') or w.startswith('$-')) and v > 0 else v


def read(pdf):
    doc = pymupdf.open(pdf)
    for pi in range(min(4, len(doc))):
        page = doc[pi]
        if 'STATEMENT OF ACCOUNT BALANCE' not in page.get_text():
            continue
        ws = page.get_text('words')
        top = next(w for w in ws if w[4] == 'BEGINNING')
        lab = {}
        for i, w in enumerate(ws):
            t = w[4]
            if re.fullmatch(r'[A-J]\.', t) and w[0] < 90 and w[1] >= top[1] - 4:
                lab[t[0]] = (w[1] + w[3]) / 2
            elif re.fullmatch(r'[1-7]\.', t) and w[0] < 70 and w[1] >= top[1] - 4:
                nxt = next((x for x in ws if abs(x[1] - w[1]) < 3 and x[0] > w[0] and x[0] < w[0] + 40), None)
                if nxt and nxt[4] in ('BEGINNING', 'ENDING', 'VALUE') and t[0] in '14567':
                    lab.setdefault({'1': 'begin', '4': 'end', '5': 'i5', '6': 'i6', '7': 'i7'}[t[0]], (w[1] + w[3]) / 2)
        keys = ['begin'] + list('ABCDEFGHIJ') + ['end', 'i5', 'i6', 'i7']
        out = {k: None for k in keys}
        got = {}
        for w in ws:
            if w[0] < 440:
                continue
            v = 0 if w[4] == 'N/A' else cents(w[4])
            if v is None:
                continue
            y = (w[1] + w[3]) / 2
            k = min(lab, key=lambda k: abs(lab[k] - y)) if lab else None
            if k is None or abs(lab[k] - y) > 9:
                return {'bad': 'amount not on a labelled row'}
            if k in got:
                return {'bad': 'two amounts on one row'}
            got[k] = v
        out.update(got)
        return out
    return {'bad': 'no statement of account balance page'}


if __name__ == '__main__':
    lst, outdir = sys.argv[1], sys.argv[2]
    os.makedirs(outdir, exist_ok=True)
    for pdf in open(lst, encoding='utf8').read().split('\n'):
        pdf = pdf.strip()
        if not pdf:
            continue
        try:
            r = read(pdf)
        except Exception as e:
            r = {'bad': 'unreadable: ' + str(e)[:80]}
        with open(os.path.join(outdir, os.path.basename(pdf) + '.json'), 'w') as f:
            json.dump(r, f)
