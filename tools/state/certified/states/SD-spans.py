import sys, json, pymupdf, os
# Text of a PDF as positioned spans (used by SD.js): spans.py out_dir file.pdf [...] -> out_dir/<name>.json
# = [[page, x0, y0, x1, y1, size, bold, text], ...]
out = sys.argv[1]
os.makedirs(out, exist_ok=True)
for f in sys.argv[2:]:
    o = os.path.join(out, os.path.basename(f) + '.json')
    if os.path.exists(o) and os.path.getsize(o) > 0:
        continue
    doc = pymupdf.open(f)
    rows = []
    for p in range(len(doc)):
        for bl in doc[p].get_text('dict')['blocks']:
            for ln in bl.get('lines', []):
                for s in ln['spans']:
                    t = s['text'].strip()
                    if t:
                        x0, y0, x1, y1 = s['bbox']
                        rows.append([p + 1, round(x0, 1), round(y0, 1), round(x1, 1), round(y1, 1), round(s['size'], 1), int(bool(s['flags'] & 16) or 'Bold' in s['font']), t])
    with open(o, 'w', encoding='utf-8') as w:
        json.dump(rows, w)
