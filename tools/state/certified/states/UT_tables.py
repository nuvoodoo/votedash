"""Utah canvass PDFs (printed spreadsheets with ruled cells): every ruled table on every page as rows of cell text.
Usage: python -I UT_tables.py <pdf> <out.json>   (needs pdfplumber). Called by UT.js when the cached JSON is missing."""
import sys, json, pdfplumber

pdf, out = sys.argv[1], sys.argv[2]
res = []
with pdfplumber.open(pdf) as d:
    for i, p in enumerate(d.pages):
        for t in p.find_tables():
            rows = [[(c or '').replace('\n', ' ').strip() for c in r] for r in t.extract()]
            res.append({'page': i + 1, 'rows': rows})
with open(out, 'w', encoding='utf8') as f:
    json.dump(res, f, ensure_ascii=False)
