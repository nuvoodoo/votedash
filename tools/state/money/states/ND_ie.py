"""Read North Dakota CFRS Independent Expenditure Statement PDFs: usage: ND_ie.py out.json a.pdf b.pdf ...; writes one JSON object {barcode: [rows]}.
Each row: {date, recipient (name and address as printed), target (the Support/Oppose cell), amount, deleted}.
A row struck through in the filing (an amended report's deleted line) has deleted = true."""
import sys, json, re
import pymupdf as fz

def amount(s):
    m = re.search(r'\$([\d,]+\.\d\d)', s or '')
    return round(float(m.group(1).replace(',', '')) * 100) if m else None

def read(path):
    out = []
    for p in fz.open(path):
        strikes = [d['rect'] for d in p.get_drawings() if d['rect'].height < 1.5 and d['rect'].width > 5 and d.get('fill') is not None and d.get('color') is None]
        for t in p.find_tables().tables:
            data = t.extract()
            if not data or not data[0] or (data[0][0] or '').strip() != 'Date':
                continue
            for r, tr in zip(data[1:], t.rows[1:]):
                if not r or not re.match(r'\d\d/\d\d/\d{4}$', (r[0] or '').strip()):
                    continue
                cell = fz.Rect(tr.cells[0])
                deleted = any(s.y0 >= cell.y0 and s.y0 <= cell.y1 and s.x0 < cell.x1 and s.x1 > cell.x0 for s in strikes)
                out.append({'date': r[0].strip(), 'recipient': ' '.join((r[1] or '').split('\n')).strip(), 'lines': [x.strip() for x in (r[1] or '').split('\n')],
                            'target': ' '.join((r[2] or '').split('\n')).strip(), 'amount': amount(r[3]), 'deleted': deleted})
    return out

if __name__ == '__main__':
    res = {}
    for f in sys.argv[2:]:
        res[re.sub(r'\.pdf$', '', f.replace('\\', '/').split('/')[-1])] = read(f)
    open(sys.argv[1], 'w', encoding='utf8').write(json.dumps(res))
