"""Delaware CFRS third-party-advertiser reports: reads the itemized receipts on Schedule A by word position.

The CFRS contributions export has no third-party advertiser receipts; they exist only on the report PDFs' Schedule A
(Date Received, Contributor Name, Contributor Mailing Address, Aggregate Amount, Amount Received). Usage:
python -I DE_scha.py list.txt outdir -> outdir/{pdf name}.json = {"rows":[{date,name,addr,agg,amt}], "small", "total"}
(cents; small = total of contributions not exceeding $100; total = the printed total of itemized receipts)."""
import json, os, re, sys
import pymupdf

DATE = re.compile(r'^\d{1,2}/\d{1,2}/\d{4}$')
MONEY = re.compile(r'^\(?\$?-?[\d,]+\.\d\d\)?$')


def cents(w):
    v = round(float(re.sub(r'[^\d.]', '', w)) * 100)
    return -v if '(' in w or '-' in w else v


def lines(ws, tol=3):
    out = []
    for w in sorted(ws, key=lambda w: (w[1] + w[3]) / 2):
        y = (w[1] + w[3]) / 2
        if out and abs(out[-1][0] - y) <= tol:
            out[-1][1].append(w)
        else:
            out.append([y, [w]])
    return [(y, sorted(l, key=lambda w: w[0])) for y, l in out]


def read(pdf):
    doc = pymupdf.open(pdf)
    rows, small, total, started = [], None, None, False
    for page in doc:
        txt = page.get_text()
        if not started:
            if 'SCHEDULE A - TOTAL RECEIPTS' not in txt or 'Date Received' not in txt:
                continue
            started = True
        ws = page.get_text('words')
        hd = [w for w in ws if w[4] == 'Contributor']
        ag = next((w for w in ws if w[4] == 'Aggregate'), None)
        rc = next((w for w in ws if w[4] == 'Received' and w[0] < 150), None)
        if len(hd) >= 2 and ag and rc:
            nx, ax, gx, agx = hd[0][0] - 60, hd[1][0] - 40, ag[0] - 15, ag[0]
            y0 = rc[3]
        elif started == 'cols':
            # a continuation page repeats the title block but not the column headings: rows start below the title block
            y0 = max([w[3] for w in ws if w[4] in ('FROM', 'TO', 'ACCOUNT', 'REPORTING', 'SCHEDULE') and w[1] < 160] or [0])
        else:
            return {'bad': 'schedule A header not found'}
        started = 'cols'
        ag = (0, agx)
        cur = None
        done = False
        for y, l in lines([w for w in ws if w[1] > y0 - 1]):
            t = ' '.join(w[4] for w in l)
            if t.startswith('TOTAL ITEMIZED RECEIPTS'):
                m = [w for w in l if MONEY.match(w[4])]
                total = cents(m[-1][4]) if m else None
                done = True
                continue
            if t.startswith('TOTAL OF CONTRIBUTIONS NOT EXCEEDING'):
                m = [w for w in l if MONEY.match(w[4])]
                small = cents(m[-1][4]) if m else None
                continue
            if done:
                continue
            if y > 500 and (t.startswith('Current') or t.startswith('Campaign Finance')):
                break
            date = next((w for w in l if DATE.match(w[4]) and w[0] < nx), None)
            if date:
                cur = {'date': date[4], 'name': [], 'addr': [], 'agg': None, 'amt': None}
                rows.append(cur)
            if cur is None:
                continue
            for w in l:
                if w is date:
                    continue
                if w[0] >= gx and MONEY.match(w[4]):
                    if w[0] > agx + 70:
                        cur['amt'] = cents(w[4])
                    else:
                        cur['agg'] = cents(w[4])
                elif w[0] < ax:
                    cur['name'].append(w[4])
                elif w[0] < gx:
                    cur['addr'].append(w[4])
        if done:
            break
    return {'rows': [{'date': r['date'], 'name': ' '.join(r['name']), 'addr': ' '.join(r['addr']), 'agg': r['agg'], 'amt': r['amt']} for r in rows], 'small': small, 'total': total}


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
